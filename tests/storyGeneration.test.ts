import { describe, expect, it } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { checkStory } from '../src/services/modelValidation';
import { ownSentencesStory } from '../src/services/ownerStory';
import { retellForObject, titleFor } from '../src/services/retelling';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';

const oldCamera = SAMPLE_OBJECTS[0];

describe('Story Truthfulness', () => {
  it('never introduces unsupported names or locations during synthesis or model validation', async () => {
    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'Where did we go together?', timestamp: '2026-12-22T01:00:00Z' },
      {
        id: 'm2',
        sender: 'person',
        text: 'My sister handed you to me before I moved to Boston.',
        timestamp: '2026-12-22T01:01:00Z',
      },
    ];

    const record = extractConfirmedMemoryRecord(messages);
    expect(record.confirmedPeople.map((p) => p.value)).toEqual(['My sister']);
    expect(record.confirmedLocations.map((l) => l.value)).toEqual(['Boston']);

    // People and places come from the owner's messages, whatever the model lists.
    const checked = checkStory(
      {
        title: 'The Old Camera & Boston',
        body: 'My sister handed me this old camera before I moved to Boston.',
        people: ['My sister', 'Uncle Marco'],
        places: ['Boston', 'Paris'],
      },
      { messages, objectName: oldCamera.name }
    );

    expect(checked).toMatchObject({ value: { people: ['My sister'], places: ['Boston'] } });
  });

  it('reads a correction, and keeps both of the owner\u2019s sentences in a simulated story', async () => {
    const simulator = new ContextualSimulatedEngine(0);
    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'How did I come to be yours?', timestamp: '2026-12-22T01:00:00Z' },
      {
        id: 'm2',
        sender: 'person',
        text: 'My dad bought you in Portland.',
        timestamp: '2026-12-22T01:01:00Z',
      },
      { id: 'm3', sender: 'object', text: 'Portland! Tell me more.', timestamp: '2026-12-22T01:01:30Z' },
      {
        id: 'm4',
        sender: 'person',
        text: 'Actually it was my uncle, not my dad. Sorry, Seattle not Portland.',
        timestamp: '2026-12-22T01:02:00Z',
      },
    ];

    const record = extractConfirmedMemoryRecord(messages);
    expect(record.confirmedPeople.map((p) => p.value.toLowerCase())).toContain('my uncle');
    expect(record.confirmedPeople.map((p) => p.value.toLowerCase())).not.toContain('my dad');
    expect(record.confirmedLocations.map((l) => l.value.toLowerCase())).toContain('seattle');
    expect(record.confirmedLocations.map((l) => l.value.toLowerCase())).not.toContain('portland');

    const { data: story } = await simulator.synthesizeStory({
      object: oldCamera,
      messages,
    });
    // The owner settled these sentences on "Before we write". Nothing decides for them here.
    expect(story.body).toBe(
      'My dad bought this old camera in Portland. Actually it was my uncle, not my dad. Sorry, Seattle not Portland.'
    );
    expect(story.title).toBe('The Old Camera');
    expect(story.people).toEqual([]);
    expect(story.places).toEqual([]);
  });

  it('does not treat ambiguous or uncertain details as confirmed facts', () => {
    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'Where did we first meet?', timestamp: '2026-12-22T01:00:00Z' },
      {
        id: 'm2',
        sender: 'person',
        text: 'I think it was maybe Paris around 1998, but I am not sure.',
        timestamp: '2026-12-22T01:01:00Z',
      },
    ];

    const record = extractConfirmedMemoryRecord(messages);
    expect(record.confirmedLocations).toHaveLength(0);
    expect(record.confirmedDates).toHaveLength(0);
    expect(record.uncertainDetails.length).toBeGreaterThan(0);
    expect(record.uncertainDetails.every((u) => u.confidence === 'uncertain')).toBe(true);
  });

  it('preserves manual user edits and refuses silent AI overwrite unless explicitly allowed', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'Where did we go?', timestamp: '2026-12-22T01:00:00Z' },
      { id: 'm2', sender: 'person', text: 'We went to Maine.', timestamp: '2026-12-22T01:01:00Z' },
    ];

    const manuallyEditedStory: KeepsakeStory = {
      id: 'story-1',
      objectId: oldCamera.id,
      objectName: oldCamera.name,
      imageUrl: oldCamera.imageUrl,
      title: 'My Hand-Edited Title',
      introduction: 'My custom intro.',
      body: 'My carefully edited personal story text.',
      people: [],
      places: ['Maine'],
      createdAt: '2026-12-22T01:02:00Z',
      updatedAt: '2026-12-22T01:03:00Z',
      conversation: messages,
      engineMode: 'contextual-simulation',
      hasManualEdits: true,
    };

    // Without explicit overwrite flag, manual edits MUST be preserved
    const preserved = await engine.synthesizeStory({
      object: oldCamera,
      messages,
      existingStory: manuallyEditedStory,
      allowOverwriteManualEdits: false,
    });
    expect(preserved.data.title).toBe('My Hand-Edited Title');
    expect(preserved.data.body).toBe('My carefully edited personal story text.');

    // When user explicitly approves overwrite, a fresh draft is generated
    const rebuilt = await engine.synthesizeStory({
      object: oldCamera,
      messages,
      existingStory: manuallyEditedStory,
      allowOverwriteManualEdits: true,
    });
    expect(rebuilt.data.title).toBe('The Old Camera');
    expect(rebuilt.data.body).toBe('We went to Maine.');
    expect(rebuilt.data.places).toEqual(['Maine']);
  });

  it('preserves meaning during perspective transformation without corrupting quotes or generic "you"', () => {
    const quoted = retellForObject(
      'My dad gave you to me and said, "You should keep your own memories."',
      'Old Camera'
    );
    expect(quoted).toContain('gave this old camera to me');
    expect(quoted).toContain('"You should keep your own memories."');

    const genericYou = retellForObject(
      "You never know what stays in a drawer when you're young, you know?",
      'Old Camera'
    );
    expect(genericYou).toContain('You never know');
    expect(genericYou).toContain("when you're young");
    expect(genericYou).toContain('you know');
    expect(genericYou.toLowerCase()).not.toContain('this old camera never know');
  });

  describe('tells the owner\u2019s words about the object instead of to it', () => {
    const tell = (text: string, name = 'Leather Jacket') => retellForObject(text, name);

    it.each([
      [
        'My uncle Ray gave you to me when I was nineteen. You were far too big. I rolled the sleeves up twice.',
        'My uncle Ray gave this leather jacket to me when I was nineteen. It was far too big. I rolled the sleeves up twice.',
      ],
      [
        'Aunt June never liked you. I wore you every day anyway.',
        'Aunt June never liked this leather jacket. I wore it every day anyway.',
      ],
      ['i found you in Reno. you were torn', 'I found this leather jacket in Reno. It was torn.'],
      ['Your collar tore when I dropped you.', "This leather jacket's collar tore when I dropped it."],
      ['My grandmother wrote you to me.', 'My grandmother wrote this leather jacket to me.'],
      ['You still hang by my front door.', 'This leather jacket still hangs by my front door.'],
      // "It" would be the rain, or the car.
      ['I bought you in Reno and it rained.', 'I bought this leather jacket in Reno and it rained.'],
      ['I wore you to prom. The car broke down. I left you there.', 'I wore this leather jacket to prom. The car broke down. I left this leather jacket there.'],
    ])('%s', (said, told) => {
      expect(tell(said)).toBe(told);
    });

    it('uses the plural, and does not repeat whose object it is', () => {
      expect(tell('I wore you to school. You were muddy.', 'Hiking Boots')).toBe('I wore these hiking boots to school. They were muddy.');
      expect(tell('He wore you to work.', "Grandfather's Wristwatch")).toBe('He wore this wristwatch to work.');
    });

    it.each([
      ['Old Camera', 'The Old Camera'],
      ['My old camera', 'My old camera'],
      ['my Nikon', 'My Nikon'],
      ['The Blue Guitar', 'The Blue Guitar'],
      ["Mom's ring", "Mom's ring"],
      ["grandpa's watch", "Grandpa's watch"],
    ])('makes a title of "%s" that reads well', (name, title) => {
      expect(titleFor(name)).toBe(title);
    });

    it('keeps capitals the owner typed in a name', () => {
      expect(tell('I took you to Big Sur.', 'My old Nikon')).toBe('I took this old Nikon to Big Sur.');
      expect(ownSentencesStory('My old camera', []).introduction).toBe('My old camera.');
      expect(ownSentencesStory('Paris Scarf', []).introduction).toBe('A Paris scarf.');
    });

    it.each([
      'It made you feel safe.',
      'Songs like that stay with you.',
      'He said you should never throw things away.',
      'You sit in traffic for hours.',
      'Mom gave you a name.',
      'You never know what you will keep.',
      'I dropped you and you rolled away.',
      'It was... nice.',
    ])('leaves the sentence exactly as it was said: %s', (said) => {
      expect(tell(said)).toBe(said);
    });
  });

  describe('a simulated story is the owner\u2019s sentences', () => {
    const simulate = async (...answers: string[]) => {
      const messages = answers.map((text, i) => ({ id: `u${i}`, sender: 'person' as const, text, timestamp: '' }));
      const { data } = await new ContextualSimulatedEngine(0).synthesizeStory({
        object: { ...oldCamera, name: 'Camera' },
        messages,
      });
      return data;
    };

    it('keeps an answer that is partly unsure', async () => {
      const story = await simulate("Mom gave it to me. I'm not sure when.");
      expect(story.body).toBe("Mom gave it to me. I'm not sure when.");
    });

    it('keeps a correction readable, and lists neither place', async () => {
      const story = await simulate('I bought it in Portland. Actually, Seattle not Portland.');
      expect(story.body).toBe('I bought it in Portland. Actually, Seattle not Portland.');
      expect(story.places).toEqual([]);
    });

    it('does not put a place on the card that the owner denied', async () => {
      const story = await simulate('I never went to Paris. I took it to Boston.');
      expect(story.title).toBe('The Camera');
      expect(story.body).toBe('I never went to Paris. I took it to Boston.');
      expect(story.places).toEqual(['Boston']);
    });

    it('lists no place that the next sentence puts in doubt', async () => {
      const story = await simulate("Mom bought it in Boston. I'm not sure, though.");
      expect(story.body).toBe("Mom bought it in Boston. I'm not sure, though.");
      expect(story.places).toEqual([]);
    });

    it('lists people only where the owner named them plainly', async () => {
      const story = await simulate('My uncle Ray gave it to me.', 'My aunt June never liked it.', 'I think my sister wore it once.');
      expect(story.people).toEqual(['My uncle Ray']);
      const corrected = await simulate('My dad bought it.', 'Actually it was my uncle Ray.');
      expect(corrected.people).toEqual(['My uncle Ray']);
    });

    it('keeps an answer that is nothing but "I don\u2019t know"', async () => {
      expect((await simulate("I don't remember.", 'It sits by the door.')).body).toBe("I don't remember. It sits by the door.");
    });

    it('starts a new paragraph once the answers get longer', async () => {
      const long = `We drove to Maine ${'and then a little further '.repeat(6)}that summer.`;
      expect((await simulate('Mom bought it.', long, 'It rained.')).body).toBe(`Mom bought it.\n\n${long}\n\nIt rained.`);
    });
  });
});