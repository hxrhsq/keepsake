import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLambdaHandler } from '../backend/src/handler';
import { ModelProviderError, type ModelFailureReason } from '../backend/src/modelProviderError';
import {
  MIN_RETRY_MS,
  StoryModelAdapter,
  TEXT_BUDGET_MS,
  type AiAttempt,
  type ModelClient,
  type ModelTextInput,
} from '../backend/src/storyModelAdapter';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { CALM_FALLBACK_NOTICE, ResilientStoryEngine } from '../src/services/aiEngine';
import { findSentencesUnlikeOwner } from '../src/services/answerCheck';
import { checkInterviewReply, checkStory } from '../src/services/modelValidation';
import {
  OWN_SENTENCES_NOTICE,
  STANDARD_OPENING,
  STANDARD_QUESTIONS,
  STANDARD_QUESTION_NOTICE,
  standardQuestion,
} from '../src/services/ownerStory';
import {
  buildObjectCharacterSystemPrompt,
  buildStorySystemPrompt,
} from '../src/services/promptArchitecture';
import type { ConversationMessage } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';
import { CONVERSATION_SCENARIOS } from './fixtures/conversationScenarios';
import { MODEL_STYLE_STORIES } from './fixtures/modelStyleStories';

const camera = SAMPLE_OBJECTS[0];

// Word for word from the live run on 2 January 2027.
const OWNER = [
  'My grandfather gave it to me when I was twelve. I think it was in Portland.',
  'Sorry, it was Seattle, not Portland. We took it to the harbor on Sunday mornings.',
  "I don't remember what the first photo was. He taught me to wait before pressing the shutter.",
];
const INVENTED_REPLY =
  "I remember the weight of his hands\u2014steady, sure\u2014as he placed me in yours. Portland's light must've been just right that day, soft on the brass. I wonder: did you take your first photo with me there?";

const say = (id: string, sender: 'object' | 'person', text: string): ConversationMessage => ({
  id,
  sender,
  text,
  timestamp: '',
});
const ownerMessages = (...texts: string[]) => texts.map((text, i) => say(`u${i + 1}`, 'person', text));

const problemsIn = (reply: string, ...owner: string[]) => {
  const checked = checkInterviewReply({ reply }, { ownerText: owner.join('\n'), objectName: 'Old Camera' });
  return 'problems' in checked ? checked.problems.map((p) => p.kind) : [];
};
const storyProblems = (body: string, ...owner: string[]) => {
  const checked = checkStory(
    { title: 'Old Camera', body },
    { messages: ownerMessages(...owner), objectName: 'Old Camera' }
  );
  return 'problems' in checked ? checked.problems.map((p) => p.kind) : [];
};

/** Answers in order. An Error is thrown, and the last answer repeats. */
function scripted(...answers: Array<string | object | Error>) {
  const inputs: ModelTextInput[] = [];
  const client: ModelClient = {
    async converse(input) {
      inputs.push(input);
      const answer = answers[Math.min(inputs.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return typeof answer === 'string' ? answer : JSON.stringify(answer);
    },
  };
  return { client, inputs };
}

const post = (client: ModelClient, path: string, body: unknown) =>
  createLambdaHandler({ getClient: async () => client, enableRateLimit: false })({
    requestContext: { http: { method: 'POST', path } },
    body: JSON.stringify(body),
  });

const GOOD_REPLY = { reply: 'Your grandfather gave it to you when you were twelve. What was that day like?' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('What the object may say', () => {
  it('rejects the invented reply from the live run', () => {
    expect(problemsIn(INVENTED_REPLY, OWNER[0])).toContain('memory_claim');
  });

  it.each([
    ['I remember that day. What happened next?', 'memory_claim'],
    ['I can still feel the strap. What happened next?', 'memory_claim'],
    ["I'll never forget it. What happened next?", 'memory_claim'],
    ['Paris is a city I remember so clearly. Do you?', 'memory_claim'],
    ['We drove for hours. What came next?', 'memory_claim'],
    ['I was there when he smiled at you. What did he say?', 'memory_claim'],
    ["I've been with you through it all. What came next?", 'memory_claim'],
    ['I spent years in his pocket. What came next?', 'memory_claim'],
    ['Margaret gave you the camera. What was she like?', 'invented_name'],
    ['So it came from Margaret. What was she like?', 'invented_name'],
    ['Boston, then. What took you there?', 'invented_name'],
    ['You had it for thirty years. What changed?', 'invented_number'],
    ['That was in 1974. What changed?', 'invented_number'],
    ['Was your sister there too?', 'invented_relative'],
  ])('rejects: %s', (reply, kind) => {
    expect(problemsIn(reply, ...OWNER)).toContain(kind);
  });

  it.each([
    GOOD_REPLY.reply,
    'You think it was in Portland. What makes you think so?',
    'Seattle, then, not Portland. What did you do at the harbor?',
    'Sunday mornings at the harbor. What did you photograph there?',
    'That is all right. What did he teach you?',
    'He taught you to wait. When do you still do that?',
    'You were 12. Who else was there?',
    'We took it to the harbor on Sunday mornings, you say. Why the harbor?',
    "I don't remember either. What would you like to tell me instead?",
    'Hello, old friend. How did I come to be yours?',
    'Everything about that morning sounds unhurried. What did you do afterwards?',
    'Just the two of you, then. What did you talk about?',
  ])('accepts: %s', (reply) => {
    expect(problemsIn(reply, ...OWNER)).toEqual([]);
  });

  it('may repeat text that is visible in the photo', () => {
    const checked = checkInterviewReply(
      { reply: "I can see '1962' on my base. What is it?" },
      {
        ownerText: '',
        objectName: 'Old Camera',
        photoObservations: [{ id: 'p1', detail: 'Text "1962" on the base', status: 'seen' }],
        applyPhotoRules: true,
      }
    );
    expect(checked).toHaveProperty('value');
  });
});

describe('What a story may say', () => {
  it.each([
    ['Margaret gave me this camera.', 'invented_name'],
    ['My grandfather gave it to me in Boston.', 'invented_name'],
    ['My grandfather gave it to me when I was ten.', 'invented_number'],
    ['My grandfather and my sister gave it to me.', 'invented_relative'],
    ['A friend took the first photo.', 'invented_relative'],
  ])('rejects a clear invention: %s', (body, kind) => {
    expect(storyProblems(body, ...OWNER)).toContain(kind);
  });

  it.each([
    [OWNER.join(' ')],
    ['My grandfather gave it to me when I was twelve. We took it to the harbor on Sunday mornings.'],
    ['He taught me to wait before pressing the shutter. Waiting was the hard part.'],
  ])('accepts a story close to what the owner said: %s', (body) => {
    expect(storyProblems(body, ...OWNER)).toEqual([]);
  });

  it('accepts a truthful sentence about two people when the owner said so', () => {
    const said = [...OWNER, 'The two of us went alone.'];
    expect(storyProblems('The two of us went alone.', ...said)).toEqual([]);
  });

  it.each([
    ['I cried with joy.', 'unsupported_sentence'],
    ['We spent every winter evening baking bread by the fireplace.', 'unsupported_sentence'],
    ['It was quiet there, and cold.', 'unsupported_sentence'],
    ['My grandfather never gave it to me when I was twelve.', 'changed_denial'],
    ['I remember what the first photo was.', 'changed_denial'],
  ])('rejects a sentence too far from what the owner said: %s', (body, kind) => {
    expect(storyProblems(body, ...OWNER)).toEqual([kind]);
  });

  it.each([
    ['I sold it.', 'I never sold it.'],
    ['My dad never gave me this camera.', 'My dad gave me this camera.'],
  ])('rejects the opposite of "%s"', (said, story) => {
    expect(storyProblems(story, said)).toEqual(['changed_denial']);
  });

  describe('after an unsure answer and a correction', () => {
    const MUG = [
      "I think I got it in Portland, maybe around 2015, but I'm not sure.",
      'Actually, Seattle not Portland. My roommate Jess gave it to me.',
    ];

    it.each([
      ['My roommate Jess gave it to me in Seattle in 2017.', ['invented_number']],
      ['Her sister Clara painted the handle in Lisbon.', ['invented_relative', 'invented_name', 'invented_name']],
      ['I felt so grateful that morning.', ['unsupported_sentence']],
    ])('rejects an invented year, name, place, relative or feeling: %s', (body, kinds) => {
      expect(storyProblems(body, ...MUG)).toEqual(expect.arrayContaining(kinds));
    });

    it('accepts a doubt that is kept', () => {
      expect(storyProblems('My roommate Jess gave it to me, maybe around 2015.', ...MUG)).toEqual([]);
    });

    it('does not notice a doubt that is gone, which the README lists as a limit', () => {
      expect(storyProblems('My roommate Jess gave it to me in 2015.', ...MUG)).toEqual([]);
    });
  });

  it('rejects few truthful sentences in the style of a model', () => {
    const truthful = Object.entries(MODEL_STYLE_STORIES).flatMap(([id, sentences]) => {
      const scenario = CONVERSATION_SCENARIOS.find((s) => s.id === id)!;
      return sentences
        .filter(({ expected }) => expected !== 'none')
        .map(({ sentence }) =>
          findSentencesUnlikeOwner(sentence, ownerMessages(...scenario.userTurns), scenario.object.name)
        );
    });
    expect(truthful).toHaveLength(17);
    expect(truthful.filter((found) => found.length > 0)).toHaveLength(2);
  });

  it('replaces a title with invented words instead of rejecting the story', () => {
    const titleOf = (title: string) => {
      const checked = checkStory(
        { title, body: OWNER[0] },
        { messages: ownerMessages(...OWNER), objectName: 'Old Camera' }
      );
      return 'value' in checked ? checked.value.title : null;
    };
    expect(titleOf("Margaret's Old Camera")).toBe('Old Camera');
    expect(titleOf('Sunday Mornings at the Harbor')).toBe('Sunday Mornings at the Harbor');
  });

  it('lists only people and places the owner named and the card mentions', () => {
    const checked = checkStory(
      { title: 'Old Camera', body: 'My grandfather gave it to me when I was twelve.', people: ['Bob'] },
      { messages: ownerMessages(...OWNER), objectName: 'Old Camera' }
    );
    expect(checked).toMatchObject({ value: { people: ['My grandfather'], places: [] } });
  });
});

describe('Numbers written in another way', () => {
  it.each([
    ['I was twenty-five.', 'You were 25. What changed?'],
    ['I was 25.', 'You were twenty five. What changed?'],
    ['It cost 1200 dollars.', 'It cost $1,200. Was that a lot?'],
    ['It cost two hundred dollars.', 'It cost 200 dollars. Was that a lot?'],
    ['We had two dozen.', 'You had 24. Where are they now?'],
    ['He bought it in 1962.', 'He bought it in nineteen sixty-two. Where was that?'],
    ['It was his twelfth, in 2010.', 'That was in twenty ten. Where were you?'],
    ['It was one summer.', 'One summer, then. Which one was it?'],
  ])('"%s" and "%s" agree', (said, reply) => {
    expect(problemsIn(reply, said)).toEqual([]);
  });

  it.each([
    ['I was twenty-five.', 'You were twenty. What changed?'],
    ['I was twenty-five.', 'You were 26. What changed?'],
    ['It cost 1200 dollars.', 'It cost $1,300. Was that a lot?'],
    ['It was one summer.', 'You had three or four summers. Which was best?'],
  ])('"%s" and "%s" do not', (said, reply) => {
    expect(problemsIn(reply, said)).toContain('invented_number');
  });
});

describe('One retry, then an honest fallback', () => {
  const adapterFor = (client: ModelClient, budgetMs?: number) => {
    const attempts: AiAttempt[] = [];
    return {
      attempts,
      adapter: new StoryModelAdapter({ client, budgetMs, onAttempt: (a) => attempts.push(a) }),
    };
  };
  const messages = ownerMessages(OWNER[0]);

  it('asks again with the specific reasons', async () => {
    const { client, inputs } = scripted({ reply: 'Was Margaret there in 1974? I remember it.' }, GOOD_REPLY);
    const { adapter, attempts } = adapterFor(client);
    const reply = await adapter.generateReply({ object: camera, messages });
    expect(reply).toEqual(GOOD_REPLY);
    expect(inputs[0].system[0].text).not.toContain('Rejected');
    expect(inputs[1].system[0].text).toMatch(/Rejected[\s\S]*"I remember"[\s\S]*"Margaret"[\s\S]*"1974"/);
    expect(inputs[1].messages.at(-1)?.role).toBe('user');
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected', 'used']);
    expect(attempts[0].reasons).toEqual(['memory_claim', 'invented_name', 'invented_number']);
  });

  it('accepts a story that is corrected after the specific reasons', async () => {
    const { client, inputs } = scripted(
      { title: 'Old Camera', body: 'Margaret gave it to me. I cried with joy. I never was twelve.' },
      { title: 'Old Camera', body: OWNER[0] }
    );
    const { adapter, attempts } = adapterFor(client);
    const story = await adapter.synthesizeStory({ object: camera, messages });
    expect(story.body).toBe(OWNER[0]);
    expect(story).not.toHaveProperty('fallback_reasons');
    expect(inputs).toHaveLength(2);
    expect(inputs[0].system[0].text).not.toContain('Rejected');
    expect(inputs[1].system[0].text).toMatch(
      /Rejected[\s\S]*"Margaret", which the owner never mentioned[\s\S]*did not say this: "I cried with joy\."[\s\S]*opposite: "I never was twelve\."/
    );
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected', 'used']);
    expect(attempts[0].reasons).toEqual(['invented_name', 'unsupported_sentence', 'changed_denial']);
  });

  it('asks a standard question after a second rejection', async () => {
    const { client, inputs } = scripted({ reply: INVENTED_REPLY });
    const reply = await adapterFor(client).adapter.generateReply({ object: camera, messages });
    expect(inputs).toHaveLength(2);
    expect(reply.reply).toBe(STANDARD_QUESTIONS[0]);
    expect(reply.fallback_reasons).toContain('memory_claim');
  });

  it('opens with a standard greeting after a second rejection', async () => {
    const { client } = scripted('not json');
    const opening = await adapterFor(client).adapter.generateOpening(camera);
    expect(opening).toEqual({ reply: STANDARD_OPENING, fallback_reasons: ['malformed'] });
  });

  it('returns the owner’s own sentences, in order, when the story is rejected twice', async () => {
    const { client } = scripted({ title: 'X', body: 'Margaret gave me this camera in 1974.' });
    const story = await adapterFor(client).adapter.synthesizeStory({
      object: camera,
      messages: [say('o1', 'object', 'Where was it?'), ...ownerMessages(...OWNER)],
    });
    expect(story.body).toBe(OWNER.join('\n\n'));
    expect(story.fallback_reasons).toEqual(expect.arrayContaining(['invented_name', 'invented_number']));
  });

  it.each<[ModelFailureReason, number]>([
    ['truncated', 2],
    ['empty_answer', 2],
    ['provider_unavailable', 2],
    ['network', 2],
    ['rate_limited', 1],
    ['content_blocked', 1],
    ['key_or_billing', 1],
    ['request_rejected', 1],
    ['timeout', 1],
  ])('after %s makes %i call(s) and falls back', async (reason, calls) => {
    const { client, inputs } = scripted(new ModelProviderError(reason));
    const reply = await adapterFor(client).adapter.generateReply({ object: camera, messages });
    expect(inputs).toHaveLength(calls);
    expect(reply.fallback_reasons).toEqual([reason]);
  });

  it.each([
    [2_000, 2],
    [7_000, 1],
    [10_000, 1],
  ])('with %i ms per call makes %i call(s) and stays inside the budget', async (ms, calls) => {
    vi.useFakeTimers();
    const timeouts: number[] = [];
    const client: ModelClient = {
      converse: async (input) => {
        timeouts.push(input.timeoutMs);
        await new Promise((resolve) => setTimeout(resolve, ms));
        return JSON.stringify({ reply: INVENTED_REPLY });
      },
    };
    const started = Date.now();
    const pending = adapterFor(client).adapter.generateReply({ object: camera, messages });
    await vi.runAllTimersAsync();
    expect((await pending).fallback_reasons).toBeDefined();
    expect(timeouts).toHaveLength(calls);
    expect(timeouts[0]).toBe(TEXT_BUDGET_MS);
    if (calls === 2) expect(timeouts[1]).toBe(TEXT_BUDGET_MS - ms);
    expect(Date.now() - started).toBeLessThanOrEqual(TEXT_BUDGET_MS);
    expect(MIN_RETRY_MS).toBeLessThan(TEXT_BUDGET_MS);
  });

  it('never repeats a standard question while another is left', () => {
    const conversation = ownerMessages(OWNER[0]);
    const asked = STANDARD_QUESTIONS.map(() => {
      const question = standardQuestion(conversation);
      conversation.push(say(`o${conversation.length}`, 'object', question));
      return question;
    });
    expect(asked).toEqual(STANDARD_QUESTIONS);
    for (const text of [STANDARD_OPENING, ...STANDARD_QUESTIONS]) expect(problemsIn(text)).toEqual([]);
  });
});

describe('The backend routes', () => {
  const object = { name: 'Old Camera' };

  it('answers 200 with a fallback, and logs reason codes without any text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = scripted({ reply: INVENTED_REPLY });
    const res = await post(client, '/reply', { object, messages: ownerMessages(OWNER[0]) });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).fallback_reasons).toContain('memory_claim');
    const logged = log.mock.calls.map(([line]) => JSON.parse(line as string));
    expect(logged).toHaveLength(2);
    expect(logged[1]).toMatchObject({ event: 'keepsake_ai_attempt', task: 'reply', attempt: 2, outcome: 'rejected' });
    expect(JSON.stringify(logged)).not.toMatch(/Portland|grandfather|hands|remember/i);
  });

  it.each([undefined, {}, { entitiesConfirmed: { people: [{ value: 'Napoleon' }] } }])(
    'ignores a client memoryState of %j',
    async (memoryState) => {
      const { client, inputs } = scripted(GOOD_REPLY);
      const res = await post(client, '/reply', {
        object,
        messages: ownerMessages(OWNER[0]),
        memoryState,
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual(GOOD_REPLY);
      expect(JSON.stringify(inputs)).not.toContain('Napoleon');
    }
  );

  it('writes the story in one call, from the owner’s messages only', async () => {
    const { client, inputs } = scripted({ title: 'Old Camera', body: OWNER[0] });
    const res = await post(client, '/story/synthesize', {
      object,
      messages: [say('o1', 'object', 'Was it Margaret?'), ...ownerMessages(...OWNER)],
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).body).toBe(OWNER[0]);
    expect(inputs).toHaveLength(1);
    expect(JSON.stringify(inputs)).toContain('Sunday mornings');
    expect(JSON.stringify(inputs)).not.toContain('Margaret');
  });

  it('refuses a story without anything from the owner', async () => {
    const { client, inputs } = scripted({});
    const messages = [say('o1', 'object', 'Hello?')];
    expect((await post(client, '/story/synthesize', { object, messages })).statusCode).toBe(400);
    expect(inputs).toHaveLength(0);
  });

  it('gives a reason code for an unexpected error too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = scripted(new Error('secret'));
    const res = await post(client, '/reply', { object, messages: ownerMessages(OWNER[0]) });
    expect(res.statusCode).toBe(502);
    expect(JSON.parse(res.body).code).toBe('internal_error');
    expect(res.body).not.toContain('secret');
  });
});

describe('The app after an unusable answer', () => {
  const engineFor = (...responses: Array<object | number>) => {
    const sent: Array<{ path: string; body: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ path: new URL(url).pathname, body: String(init?.body) });
      const response = responses[Math.min(sent.length, responses.length) - 1];
      return typeof response === 'number'
        ? new Response('{}', { status: response })
        : new Response(JSON.stringify(response));
    });
    const engine = new ResilientStoryEngine({
      disclosedService: GEMINI,
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      simulatorDelayMs: 0,
    });
    return { engine, sent };
  };
  const messages = ownerMessages(OWNER[0]);

  it('says AI did not write the question, and uses AI again on the next turn', async () => {
    const { engine } = engineFor({ reply: 'x', fallback_reasons: ['memory_claim'] }, GOOD_REPLY);
    const first = await engine.generateNextReply({ object: camera, messages });
    expect(first).toEqual({
      data: { reply: STANDARD_QUESTIONS[0] },
      activeMode: 'fallback-simulation',
      fallbackNotice: STANDARD_QUESTION_NOTICE,
    });
    const second = await engine.generateNextReply({ object: camera, messages });
    expect(second.activeMode).toBe('live-llm');
    expect(second.fallbackNotice).toBeUndefined();
  });

  it.each([
    ['a fallback', { title: 'x', body: 'x', fallback_reasons: ['malformed'] }],
    ['an invention the backend missed', { title: 'x', body: 'Margaret gave me this camera.' }],
    ['a server error', 502],
  ])('shows the owner’s own sentences after %s', async (_name, response) => {
    const { engine } = engineFor(response);
    const result = await engine.synthesizeStory({ object: camera, messages: ownerMessages(...OWNER) });
    expect(result.data.body).toBe(OWNER.join('\n\n'));
    expect(result.data.engineMode).toBe('fallback-simulation');
    expect(result.fallbackNotice).toBe(OWN_SENTENCES_NOTICE);
  });

  it('sends one story request with the owner’s messages only', async () => {
    const { engine, sent } = engineFor({ title: 'Old Camera', body: OWNER[0] });
    const conversation = [say('o1', 'object', 'Was it Margaret?'), ...messages];
    const result = await engine.synthesizeStory({ object: camera, messages: conversation });
    expect(result.activeMode).toBe('live-llm');
    expect(result.data.conversation).toEqual(conversation);
    expect(sent.map((s) => s.path)).toEqual(['/story/synthesize']);
    expect(sent[0].body).not.toContain('Margaret');
  });

  it('never says it switched for good, or that AI wrote it', () => {
    for (const notice of [CALM_FALLBACK_NOTICE, STANDARD_QUESTION_NOTICE]) {
      expect(notice).toContain('to the AI again');
    }
    expect(STANDARD_QUESTION_NOTICE).toContain('not written by AI');
    expect(OWN_SENTENCES_NOTICE).toContain('AI did not write this card');
  });
});

describe('Prompts', () => {
  it('asks for an acknowledgement and one question, and allows no memory', () => {
    const prompt = buildObjectCharacterSystemPrompt({ object: camera });
    expect(prompt).toContain('You have NO memories');
    expect(prompt).toContain('Never turn a doubt into a fact');
    expect(prompt).not.toMatch(/scratch|stiff|hinge|physical wear/i);
    // The app wrote the sample's subtitle. It is not something the owner said.
    expect(prompt).not.toContain(camera.subtitle);
  });

  it('asks the story to keep the owner’s words, pronouns, order and doubts', () => {
    const prompt = buildStorySystemPrompt({ objectName: 'Old Camera', ownerSentences: OWNER });
    for (const rule of ['Never use a synonym', 'Do not fill in who it was', 'Keep the order', 'Keep every doubt', 'Add nothing']) {
      expect(prompt).toContain(rule);
    }
    expect(prompt).toContain('Sunday mornings');
  });
});

describe('An amount of money in a story', () => {
  it.each([
    ['It cost 1200 dollars.', 'It cost $1,200.'],
    ['It cost $1,200.', 'It cost 1200 dollars.'],
  ])('may be written differently: "%s" and "%s"', (said, written) => {
    const messages = ownerMessages(said);
    expect(findSentencesUnlikeOwner(written, messages, 'Camera')).toEqual([]);
    expect(checkStory({ title: 'Camera', body: written }, { messages, objectName: 'Camera' }).value?.body).toBe(written);
  });
});
