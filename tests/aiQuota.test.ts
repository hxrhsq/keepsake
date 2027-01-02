import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { callsFor, EVAL_INTERVIEWS, nextInterview } from '../backend/scripts/evalPlan';
import { createGeminiClient } from '../backend/src/geminiClient';
import { createLambdaHandler } from '../backend/src/handler';
import { createModelClient } from '../backend/src/modelClient';
import { createMemorySpendStore } from '../backend/src/spendLimit';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  AI_BUSY_NOTICE,
  AI_UNAVAILABLE_NOTICE,
  AI_USED_UP_NOTICE,
  STANDARD_QUESTIONS,
} from '../src/services/ownerStory';
import type { ConversationMessage } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const camera = SAMPLE_OBJECTS[0];
const SAID = 'My sister gave you to me in Dublin.';
const messages: ConversationMessage[] = [{ id: 'u1', sender: 'person', text: SAID, timestamp: '' }];

/** The shape Google sends, with its message, which can hold anything. */
const quotaError = (quotaId?: string) =>
  JSON.stringify({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: `You exceeded your current quota. ${SAID} Please retry in 34s.`,
      details: [
        ...(quotaId
          ? [
              {
                '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                violations: [{ quotaId, quotaValue: '20' }],
              },
            ]
          : []),
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' },
      ],
    },
  });
const DAILY = quotaError('GenerateRequestsPerDayPerProjectPerModel-FreeTier');
const PER_MINUTE = quotaError('GenerateRequestsPerMinutePerProjectPerModel-FreeTier');

/** The real engine, handler and Gemini client, with a stubbed Google behind them. */
function appWith(google: () => Response) {
  const googleCalls = vi.fn(async () => google());
  const handler = createLambdaHandler({
    enableRateLimit: false,
    getClient: async () =>
      createGeminiClient({ apiKey: 'test-key', fetchImpl: googleCalls as unknown as typeof fetch }),
  });
  const requests: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push(path);
    const res = await handler({
      requestContext: { http: { method: init?.method ?? 'GET', path } },
      body: init?.body as string | undefined,
    });
    return new Response(res.body, { status: res.statusCode });
  });
  const engine = new ResilientStoryEngine({
    disclosedService: GEMINI,
    apiBaseUrl: 'https://api.example.test',
    fetchImpl: fetchImpl as unknown as typeof fetch,
    simulatorDelayMs: 0,
    preparePhoto: async () => ({
      mimeType: 'image/jpeg',
      data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64'),
    }),
  });
  return { engine, googleCalls, requests };
}

describe('A 429 from Google', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  it.each([
    ['a daily quota', DAILY, 'quota_used_up'],
    ['a limit per minute', PER_MINUTE, 'rate_limited'],
    ['a limit it does not name', quotaError(), 'rate_limited'],
    ['a body that is not JSON', '<html>', 'rate_limited'],
  ])('for %s has its own reason and is not retried', async (_name, body, reason) => {
    const log = quiet();
    const { googleCalls } = await (async () => {
      const app = appWith(() => new Response(body, { status: 429 }));
      await app.engine.generateNextReply({ object: camera, messages });
      return app;
    })();
    expect(googleCalls).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ reasons: [reason], status: 429 });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Dublin|exceeded/);
    log.mockRestore();
  });

  it('for the day switches to local simulation, says why, and calls nothing more', async () => {
    const log = quiet();
    const { engine, requests } = appWith(() => new Response(DAILY, { status: 429 }));
    const first = await engine.generateNextReply({ object: camera, messages });
    expect(first.activeMode).toBe('contextual-simulation');
    expect(first.fallbackNotice).toBe(AI_USED_UP_NOTICE);
    expect(engine.configuredMode).toBe('contextual-simulation');

    const second = await engine.generateNextReply({ object: camera, messages });
    expect(second.fallbackNotice).toBeUndefined();
    await engine.synthesizeStory({ object: camera, messages });
    expect(await engine.observePhoto(camera)).toBeUndefined();
    expect(requests).toEqual(['/reply']);
    log.mockRestore();
  });

  it('during photo analysis is told with the greeting, without a second call', async () => {
    const log = quiet();
    const { engine, requests } = appWith(() => new Response(DAILY, { status: 429 }));
    expect(await engine.observePhoto(camera)).toBeUndefined();
    const opening = await engine.getOpeningGreeting(camera);
    expect(opening.fallbackNotice).toBe(AI_USED_UP_NOTICE);
    expect((await engine.getOpeningGreeting(camera)).fallbackNotice).toBeUndefined();
    expect(requests).toEqual(['/photos/observe']);
    log.mockRestore();
  });

  it('while writing the story leaves the owner’s own sentences', async () => {
    const log = quiet();
    const { engine } = appWith(() => new Response(DAILY, { status: 429 }));
    const story = await engine.synthesizeStory({ object: camera, messages });
    expect(story.data.body).toBe(SAID);
    expect(story.data.engineMode).toBe('fallback-simulation');
    expect(story.fallbackNotice).toBe(AI_USED_UP_NOTICE);
    log.mockRestore();
  });

  it('for a minute asks a standard question, and the next turn calls the AI again', async () => {
    const log = quiet();
    const { engine, requests } = appWith(() => new Response(PER_MINUTE, { status: 429 }));
    const first = await engine.generateNextReply({ object: camera, messages });
    expect(first.data.reply).toBe(STANDARD_QUESTIONS[0]);
    expect(first.fallbackNotice).toBe(AI_BUSY_NOTICE);
    await engine.generateNextReply({ object: camera, messages });
    expect(requests).toEqual(['/reply', '/reply']);
    log.mockRestore();
  });

  it('is never called a timeout, and an empty balance is not called a daily limit', async () => {
    const log = quiet();
    const { engine } = appWith(() => new Response('{}', { status: 402 }));
    const reply = await engine.generateNextReply({ object: camera, messages });
    expect(reply.fallbackNotice).toBe(AI_UNAVAILABLE_NOTICE);
    expect(engine.configuredMode).toBe('contextual-simulation');
    for (const notice of [AI_BUSY_NOTICE, AI_USED_UP_NOTICE, AI_UNAVAILABLE_NOTICE]) {
      expect(notice).not.toMatch(/time[d]? ?out|in time|reached/i);
    }
    expect(AI_UNAVAILABLE_NOTICE).not.toContain('today');
    log.mockRestore();
  });
});

describe('The paid tier', () => {
  const key = { GEMINI_API_KEY: 'test-key', AI_DAILY_LIMIT_USD: '3' };
  const store = createMemorySpendStore();

  it('has to be confirmed, or AI stays off', () => {
    for (const confirmed of [undefined, '', 'no', 'true', 'YES']) {
      expect(createModelClient({ ...key, GEMINI_PAID_TIER_CONFIRMED: confirmed }, { store })).toBeNull();
    }
    expect(createModelClient({ AI_DAILY_LIMIT_USD: '3', GEMINI_PAID_TIER_CONFIRMED: 'yes' }, { store })).toBeNull();
    expect(createModelClient({ ...key, GEMINI_PAID_TIER_CONFIRMED: 'yes' }, { store })).not.toBeNull();
  });

  it('is a deploy parameter without a default', () => {
    const ignoreTag = (tag: string) => ({ tag, resolve: (value: unknown) => value });
    const template = parse(readFileSync('backend/template.yaml', 'utf8'), {
      logLevel: 'silent',
      customTags: ['!Ref', '!Sub', '!GetAtt'].map(ignoreTag) as never,
    });
    const parameter = template.Parameters.GeminiPaidTierConfirmed;
    expect(parameter.AllowedValues).toEqual(['yes', 'no']);
    expect(parameter).not.toHaveProperty('Default');
    const env = template.Resources.KeepsakeStoryFunction.Properties.Environment.Variables;
    expect(env.GEMINI_PAID_TIER_CONFIRMED).toBe('GeminiPaidTierConfirmed');
  });
});

describe('The evaluation plan', () => {
  /** Plays the plan, with this many retries in each interview. */
  const play = (cap: number, retries: number) => {
    const waiting = [...EVAL_INTERVIEWS];
    const labels: string[] = [];
    let calls = 0;
    for (;;) {
      const next = nextInterview(waiting, cap - calls);
      if (!next) return { labels, calls };
      waiting.splice(waiting.indexOf(next), 1);
      labels.push(next.label);
      const { expected, most } = callsFor(next);
      calls += Math.min(most, expected + retries);
    }
  };

  it('fits three interviews in 18 calls, starting with the Portland one', () => {
    expect(EVAL_INTERVIEWS[0].userTurns[0]).toContain('Portland');
    expect(play(18, 0)).toEqual({
      labels: EVAL_INTERVIEWS.slice(0, 3).map((i) => i.label),
      calls: 14,
    });
  });

  it('never exceeds the cap, however many answers are retried', () => {
    for (let cap = 1; cap <= 60; cap += 1) {
      for (let retries = 0; retries <= 8; retries += 1) {
        expect(play(cap, retries).calls).toBeLessThanOrEqual(cap);
      }
    }
    expect(play(10, 0).labels).not.toContain(EVAL_INTERVIEWS[0].label);
  });
});
