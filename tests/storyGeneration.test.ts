import { describe, expect, it } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  ContextualSimulatedEngine,
  transformStatementPreservingMeaning,
} from '../src/services/contextualSimulator';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { validateStorySynthesisOutput } from '../src/services/modelValidation';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';

const oldCamera = SAMPLE_OBJECTS[0];

describe('Story Truthfulness & Two-Stage Generation', () => {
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

    // Even if a remote LLM tries to hallucinate "Uncle Marco" or "Paris" in people/places arrays,
    // validateStorySynthesisOutput filters them strictly against Stage A confirmed facts.
    const validated = validateStorySynthesisOutput(
      {
        title: 'The Old Camera & Boston',
        introduction: 'An old camera passed from sister to sibling.',
        body: 'My sister handed me this old camera before I moved to Boston.',
        people: ['My sister', 'Uncle Marco'],
        places: ['Boston', 'Paris'],
      },
      record
    );

    expect(validated).not.toBeNull();
    expect(validated?.people).toEqual(['My sister']);
    expect(validated?.places).toEqual(['Boston']);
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
});
