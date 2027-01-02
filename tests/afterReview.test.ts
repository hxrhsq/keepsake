import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  chooseForSentence,
  listReviewSentences,
  reviewedUpTo,
  settledCopyOf,
  wordsForReply,
  writeReviewedStory,
} from '../src/services/beforeWeWrite';
import type { ConversationMessage, KeepsakeObject, KeepsakeStory, OwnerChoice } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const object: KeepsakeObject = { ...SAMPLE_OBJECTS[0], userDescription: undefined };
const person = (id: string, text: string): ConversationMessage => ({ id, sender: 'person', text, timestamp: '' });
const spoken = (id: string, text: string): ConversationMessage => ({ id, sender: 'object', text, timestamp: '' });

/** An engine with AI on that records what it sends. */
function recordingEngine() {
  const sent: string[] = [];
  const engine = new ResilientStoryEngine({
    apiBaseUrl: 'https://api.example.test',
    simulatorDelayMs: 0,
    disclosedService: GEMINI,
    fetchImpl: vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response(JSON.stringify({ reply: 'Thank you. What else?', title: 'Camera', body: 'We met in Leeds.' }));
    }) as unknown as typeof fetch,
  });
  const reply = (messages: ConversationMessage[], choices: OwnerChoice[], reviewedCount: number) => {
    const words = wordsForReply({ messages }, choices, reviewedCount);
    return engine.generateNextReply({ object, messages: words.messages, unsentIds: words.unsentIds });
  };
  return { engine, sent, reply };
}

describe('A wording that was taken back', () => {
  it('is never sent again: edit, answer, undo, answer, save, reopen, answer', async () => {
    const { engine, sent, reply } = recordingEngine();
    const first = [spoken('o1', 'Where did we meet?'), person('u1', 'We met in Leeds.')];
    const [{ statement }] = listReviewSentences({ messages: first }, []);

    // The owner rewords it, and the object asks about the new wording.
    const edited = chooseForSentence({ messages: first }, [], statement, 'edit', 'We met in Zanzibar.');
    const second = [...first, person('u2', 'It was raining.')];
    await reply(second, edited, first.length);
    expect(sent.at(-1)).toContain('Zanzibar');
    const third = [...second, spoken('o2', 'Zanzibar in the rain. Who was there?')];

    // They take it back on "Before we write", and answer.
    const undone = chooseForSentence({ messages: third }, edited, statement, 'keep');
    sent.length = 0;
    const fourth = [...third, person('u3', 'My sister was there.')];
    await reply(fourth, undone, third.length);
    const fifth = [...fourth, spoken('o3', 'Your sister. What did she say?')];

    // They write the story, and save it.
    const story = await writeReviewedStory(engine, { object, messages: fifth, choices: undone, previousStory: null });
    const saved = JSON.parse(JSON.stringify({ ...story.data, id: 's1', createdAt: '', updatedAt: '' })) as KeepsakeStory;

    // After a reload only the saved card is left.
    const sixth = [...saved.conversation, person('u4', 'She laughed.')];
    await reply(sixth, saved.ownerChoices ?? [], saved.conversation.length);

    expect(sent).toHaveLength(3);
    for (const body of sent) expect(body).not.toContain('Zanzibar');
    expect(sent.at(-1)).toContain('We met in Leeds.');
    expect(sent.at(-1)).toContain('She laughed.');
  });

  it('keeps every earlier turn of the object here, also when nothing was ever changed', () => {
    const messages = [spoken('o1', 'Where did we meet?'), person('u1', 'We met in Leeds.'), spoken('o2', 'Who was there?'), person('u2', 'My sister.')];
    expect([...wordsForReply({ messages }, [], 3).unsentIds]).toEqual(['o1', 'o2']);
    // Before the first review there is nothing to keep back.
    expect([...wordsForReply({ messages }, [], 0).unsentIds]).toEqual([]);
  });
});

describe('A card that came back from an older backend', () => {
  it('still counts as reviewed, so the object’s old turns are not sent', async () => {
    const { engine, sent, reply } = recordingEngine();
    const messages = [spoken('o1', 'Where did we meet?'), person('u1', 'We met in Leeds.'), spoken('o2', 'Zanzibar in the rain?')];
    // The owner reworded the sentence and took that back, so nothing looks changed.
    const [{ statement }] = listReviewSentences({ messages }, []);
    const undone = chooseForSentence({ messages }, [], statement, 'keep');
    const story = await writeReviewedStory(engine, { object, messages, choices: undone, previousStory: null });
    const copy = settledCopyOf({ ...story.data, id: 's1', createdAt: '', updatedAt: '' } as KeepsakeStory);
    // The older backend drops what it does not know.
    const restored = { ...copy, ownerChoices: undefined, ownerStatements: undefined };
    sent.length = 0;
    await reply([...restored.conversation, person('u2', 'It rained.')], [], reviewedUpTo(undefined, restored));
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('Zanzibar');
    expect(sent[0]).toContain('We met in Leeds.');
  });

  it('copes with a card without a conversation', () => {
    expect(reviewedUpTo(4, null)).toBe(4);
    expect(reviewedUpTo(undefined, {} as KeepsakeStory)).toBe(0);
  });
});

describe('A short answer that is left out by default', () => {
  it('is treated the same before and after the card is reopened', async () => {
    const { engine } = recordingEngine();
    const messages = [spoken('o1', 'Is it blue?'), person('u1', 'Yes.'), spoken('o2', 'Who gave me to you?'), person('u2', 'My sister gave you to me in Leeds.')];
    const story = await writeReviewedStory(engine, { object, messages, choices: [], previousStory: null });
    const saved = story.data.ownerChoices ?? [];
    expect(saved).toEqual([expect.objectContaining({ original: 'Yes.', action: 'leave-out' })]);
    const later = [...messages, person('u3', 'She still asks about it.')];
    const heard = wordsForReply({ messages: later }, saved, messages.length).messages;
    expect(heard.some((m) => m.text === 'Yes.')).toBe(false);
  });
});
