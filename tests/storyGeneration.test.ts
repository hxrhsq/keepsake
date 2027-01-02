import { describe, expect, it } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  ContextualSimulatedEngine,
  transformStatementPreservingMeaning,
} from '../src/services/contextualSimulator';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { checkStory } from '../src/services/modelValidation';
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

  it('gives user corrections priority over earlier statements', async () => {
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
    expect(story.body.toLowerCase()).toContain('my uncle');
    expect(story.body.toLowerCase()).toContain('seattle');
    expect(story.body.toLowerCase()).not.toContain('my dad');
    expect(story.body.toLowerCase()).not.toContain('portland');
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
    expect(rebuilt.data.title).toBe('The Old Camera & Maine');
  });

  it('preserves meaning during perspective transformation without corrupting quotes or generic "you"', () => {
    const state = { mentionedObjectAlready: false };

    const quoted = transformStatementPreservingMeaning(
      'My dad gave you to me and said, "You should keep your own memories."',
      'Old Camera',
      state
    );
    expect(quoted).toContain('gave this old camera to me');
    expect(quoted).toContain('"You should keep your own memories."');

    const genericYou = transformStatementPreservingMeaning(
      "You never know what stays in a drawer when you're young, you know?",
      'Old Camera',
      state
    );
    expect(genericYou).toContain('You never know');
    expect(genericYou).toContain("when you're young");
    expect(genericYou).toContain('you know');
    expect(genericYou.toLowerCase()).not.toContain('this old camera never know');
  });

  describe('tells the owner\u2019s words about the object instead of to it', () => {
    const tell = (text: string, name = 'Leather Jacket') =>
      transformStatementPreservingMeaning(text, name, { mentionedObjectAlready: false });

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
});
