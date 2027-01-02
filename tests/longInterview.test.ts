import { describe, expect, it, vi } from 'vitest';
import { createLambdaHandler } from '../backend/src/handler';
import type { ModelClient, ModelTextInput } from '../backend/src/storyModelAdapter';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine, splitForReply } from '../src/services/aiEngine';
import {
  chooseForSentence,
  listReviewSentences,
  wordsForReply,
  writeReviewedStory,
  type OwnerWords,
} from '../src/services/beforeWeWrite';
import type { ConversationMessage, KeepsakeObject, OwnerChoice } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const camera = SAMPLE_OBJECTS[0];
const say = (id: string, sender: 'object' | 'person', text: string): ConversationMessage => ({
  id,
  sender,
  text,
  timestamp: '',
});

/** The real engine and handler, with a stubbed model that answers from a function. */
function appWith(answer: (input: ModelTextInput) => unknown) {
  const sent: Array<{ path: string; body: string }> = [];
  const inputs: ModelTextInput[] = [];
  const client: ModelClient = {
    converse: async (input) => {
      inputs.push(input);
      return JSON.stringify(answer(input));
    },
  };
  const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
  const engine = new ResilientStoryEngine({
    disclosedService: GEMINI,
    apiBaseUrl: 'https://api.example.test',
    simulatorDelayMs: 0,
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      sent.push({ path, body: String(init?.body) });
      const res = await handler({
        requestContext: { http: { method: 'POST', path } },
        body: init?.body as string,
      });
      return new Response(res.body, { status: res.statusCode });
    }) as unknown as typeof fetch,
  });
  return { engine, sent, inputs };
}

describe('The interview after the owner has settled their sentences', () => {
  const NOTE = 'It smelled of lavender. It hung in the hall.';
  const conversation = [
    say('o1', 'object', 'Where did I come from?'),
    say('u1', 'person', 'My sister gave you to me in Dublin. She stole you from a marigold shop.'),
    say('o2', 'object', 'A marigold shop. What happened there?'),
    say('u2', 'person', 'We walked by the canal.'),
    say('o3', 'object', 'The canal, then. Who else was there?'),
  ];
  const words: OwnerWords = { messages: conversation, note: NOTE };
  const pick = (choices: OwnerChoice[], part: string, action: OwnerChoice['action'], edited?: string) => {
    const sentence = listReviewSentences(words, choices).find((s) => s.statement.text.includes(part));
    if (!sentence) throw new Error(part);
    return chooseForSentence(words, choices, sentence.statement, action, edited);
  };
  let choices = pick([], 'marigold', 'leave-out');
  choices = pick(choices, 'lavender', 'leave-out');
  choices = pick(choices, 'canal', 'edit', 'We walked by the river.');
  const later = [...conversation, say('u3', 'person', 'Only the two of us.')];
  const LEFT_OUT = /marigold|lavender|canal/i;

  it('has the settled sentences and the new answer, and not the turns that repeat the rest', () => {
    const reply = wordsForReply({ messages: later, note: NOTE }, choices, conversation.length);
    const owner = reply.messages.filter((m) => m.sender === 'person').map((m) => m.text);
    expect(owner).toEqual([
      'My sister gave you to me in Dublin.',
      'We walked by the river.',
      'Only the two of us.',
    ]);
    expect(reply.note).toBe('It hung in the hall.');
    expect([...reply.unsentIds]).toEqual(['o1', 'o2', 'o3']);
  });

  it('keeps what the object says after the review', () => {
    const more = [...later, say('o4', 'object', 'And after that?'), say('u4', 'person', 'Nothing.')];
    const reply = wordsForReply({ messages: more, note: NOTE }, choices, conversation.length);
    expect(reply.unsentIds.has('o4')).toBe(false);
  });

  it('keeps what the owner said as it is while every sentence is kept', () => {
    const kept = pick([], 'marigold', 'keep');
    expect(wordsForReply({ messages: later, note: NOTE }, kept, 5)).toEqual({
      messages: later,
      note: NOTE,
      unsentIds: new Set(['o1', 'o2', 'o3']),
    });
  });

  it('sends no left-out word on any route, before or after the story', async () => {
    const { engine, sent } = appWith((input) =>
      input.system[0].text.includes('You arrange')
        ? { title: 'Old Camera', body: 'My sister gave it to me in Dublin. We walked by the river.' }
        : { reply: 'Thank you for telling me. What else comes to mind?', photo_detail_ids: [] }
    );
    // As for an object of their own, whose subtitle is the note.
    const object: KeepsakeObject = { ...camera, subtitle: NOTE, userDescription: NOTE };
    const story = await writeReviewedStory(engine, {
      object,
      messages: conversation,
      choices,
      previousStory: null,
    });
    const reply = wordsForReply({ messages: later, note: NOTE }, choices, conversation.length);
    const answer = await engine.generateNextReply({
      object: { ...object, userDescription: reply.note },
      messages: reply.messages,
      unsentIds: reply.unsentIds,
    });
    await writeReviewedStory(engine, {
      object,
      messages: later,
      choices,
      previousStory: { ...story.data, id: 's', createdAt: '', updatedAt: '' },
    });
    expect(answer.activeMode).toBe('live-llm');
    expect(sent.map((s) => s.path)).toEqual(['/story/synthesize', '/reply', '/story/synthesize']);
    for (const { path, body } of sent) expect(body, path).not.toMatch(LEFT_OUT);
    expect(sent[1].body).toContain('by the river');
    // The saved transcript stays complete.
    expect(JSON.stringify(story.data.conversation)).toMatch(/marigold/);
  });
});

describe('A long interview', () => {
  const answers = (count: number, text = (i: number) => `Answer number ${i} about the harbor.`) =>
    Array.from({ length: count }, (_, i) => [
      say(`o${i}`, 'object', 'What happened next?'),
      say(`u${i}`, 'person', i === 0 ? 'Margaret gave you to me in Dublin.' : text(i)),
    ]).flat();

  it.each([21, 40, 150])('still gets AI replies after %i answers', async (count) => {
    const { engine, inputs, sent } = appWith(() => ({
      // Named in the first answer only, which the model no longer sees.
      reply: 'Margaret gave you the camera in Dublin. What was she like?',
    }));
    const result = await engine.generateNextReply({ object: camera, messages: answers(count) });
    expect(result.activeMode).toBe('live-llm');
    expect(result.data.reply).toContain('Margaret');
    expect(inputs).toHaveLength(1);
    const prompt = JSON.stringify(inputs[0]);
    expect(prompt).toContain(`Answer number ${count - 1} `);
    expect(prompt).not.toContain('Margaret');
    expect(sent[0].body.length).toBeLessThan(64 * 1024);
  });

  it('stays within the size limit when every answer is long', async () => {
    const { engine, sent } = appWith(() => ({ reply: 'Thank you. What happened next?' }));
    for (const text of ['x'.repeat(2000), '\u6545'.repeat(2000), '"\n'.repeat(1000)]) {
      const result = await engine.generateNextReply({
        object: { ...camera, userDescription: text },
        messages: answers(40, () => text),
      });
      expect(result.activeMode, text.slice(0, 3)).toBe('live-llm');
      expect(Buffer.byteLength(sent.at(-1)!.body)).toBeLessThan(64 * 1024);
    }
  });

  it('starts with the owner when it is shortened, and is unchanged when it is not', () => {
    const long = splitForReply(answers(40));
    expect(long.recent[0].sender).toBe('person');
    expect(long.recent.at(-1)?.id).toBe('u39');
    expect(long.earlierOwnerWords).toContain('Margaret');
    const short = answers(5);
    expect(splitForReply(short)).toEqual({ recent: short });
  });
});

describe('Saving a long interview', () => {
  const putStory = vi.fn(async () => {});
  const handler = createLambdaHandler({
    enableRateLimit: false,
    getStorage: async () => ({ stories: { putStory }, photos: {} }) as never,
  });
  const post = async (path: string, body: unknown) =>
    (
      await handler({
        requestContext: { http: { method: 'POST', path } },
        body: JSON.stringify(body),
      })
    ).statusCode;
  const save = (count: number, text = 'An answer.') =>
    post('/stories/save', {
      clientId: 'client-1234567890abcdef',
      story: {
        id: 'story-1',
        objectName: 'Old Camera',
        title: 'Old Camera',
        body: 'My sister gave it to me.',
        conversation: Array.from({ length: count }, (_, i) => say(`m${i}`, i % 2 ? 'person' : 'object', text)),
      },
    });

  it('accepts long conversations, up to a limit that fits one stored item', async () => {
    expect(await save(41)).toBe(200);
    expect(await save(150, 'x'.repeat(2000))).toBe(200);
    expect(await save(400)).toBe(200);
    expect(await save(401)).toBe(400);
    expect(await save(200, 'x'.repeat(2000))).toBe(413);
  });

  it('keeps the smaller limits everywhere else', async () => {
    const object = { name: 'Old Camera' };
    const many = Array.from({ length: 41 }, (_, i) => say(`m${i}`, 'person', 'An answer.'));
    const large = Array.from({ length: 40 }, (_, i) => say(`m${i}`, 'person', 'x'.repeat(2000)));
    for (const path of ['/reply', '/story/synthesize']) {
      expect(await post(path, { object, messages: many }), path).toBe(400);
      expect(await post(path, { object, messages: large }), path).toBe(413);
    }
  });
});
