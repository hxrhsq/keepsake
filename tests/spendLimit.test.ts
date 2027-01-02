import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { THINKING_HEADROOM_TOKENS } from '../backend/src/geminiClient';
import { createLambdaHandler } from '../backend/src/handler';
import { createModelClient } from '../backend/src/modelClient';
import {
  createCallBudget,
  createMemorySpendStore,
  DynamoSpendStore,
  spendingDay,
  VISITOR_SHARE,
  type SpendStore,
} from '../backend/src/spendLimit';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  AI_UNAVAILABLE_NOTICE,
  AI_USED_UP_NOTICE,
  VISITOR_LIMIT_NOTICE,
} from '../src/services/ownerStory';
import type { ConversationMessage } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const ENV = {
  GEMINI_API_KEY: 'test-key',
  GEMINI_PAID_TIER_CONFIRMED: 'yes',
  AI_DAILY_LIMIT_USD: '3',
  GEMINI_MODEL_ID: 'gemini-3.6-flash',
};
const PRICES = { input: 1.5, output: 7.5 };
const NOON = new Date('2027-01-02T20:00:00Z');
const USAGE = { promptTokenCount: 1000, candidatesTokenCount: 60, thoughtsTokenCount: 40 };
/** 1000 × $1.50 and 100 × $7.50 per million, in millionths of a dollar. */
const REAL_COST = 2250;

const totalOf = (store: { totals: Map<string, number> }, prefix: string) =>
  [...store.totals].filter(([id]) => id.startsWith(prefix)).reduce((sum, [, n]) => sum + n, 0);

const budgetWith = (store: SpendStore, dailyLimitUsd: number, address = '203.0.113.7', now = NOON) =>
  createCallBudget({
    store,
    dailyLimitUsd,
    prices: PRICES,
    visitor: { address, secret: 'secret' },
    now: () => now,
  });

/** Acts like DynamoDB: answers late, in any order, and checks the condition atomically. */
function fakeTable() {
  const items = new Map<string, { spent: number; expiresAt: number }>();
  const inputs: Array<Record<string, any>> = [];
  const update = async (input: Record<string, any>) => {
    inputs.push(input);
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
    const { ':amount': amount, ':room': room, ':expiresAt': expiresAt } = input.ExpressionAttributeValues;
    const item = items.get(input.Key.id);
    if (input.ConditionExpression && item && item.spent > room) {
      throw Object.assign(new Error('no'), { name: 'ConditionalCheckFailedException' });
    }
    items.set(input.Key.id, {
      spent: (item?.spent ?? 0) + amount,
      expiresAt: item?.expiresAt ?? expiresAt,
    });
  };
  return { items, inputs, store: new DynamoSpendStore('budget', 'us-east-1', update) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('The daily limit', () => {
  const CALL = { input: 2000, output: 2000 }; // $0.018

  it('cannot be passed by parallel calls together', async () => {
    const { store, items } = fakeTable();
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, (_, i) => budgetWith(store, 1, `198.51.100.${i}`).reserve(CALL))
    );
    const day = items.get('day#2027-01-02');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(55); // 55 × $0.018 = $0.99
    expect(day?.spent).toBe(990_000);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.reason).toBe('daily_limit_reached');
    }
  });

  it('asks DynamoDB for one conditional step, and corrects without a condition', async () => {
    const { store, inputs } = fakeTable();
    const booking = await budgetWith(store, 3).reserve(CALL);
    await booking.correct({ input: 1000, output: 100 });
    const [visitor, day, ...corrections] = inputs;
    expect(day).toMatchObject({
      TableName: 'budget',
      Key: { id: 'day#2027-01-02' },
      ConditionExpression: 'attribute_not_exists(spent) OR spent <= :room',
      ExpressionAttributeValues: { ':amount': 18_000, ':room': 3_000_000 - 18_000 },
    });
    expect(visitor.ExpressionAttributeValues[':room']).toBe(3_000_000 * VISITOR_SHARE - 18_000);
    expect(corrections).toHaveLength(2);
    for (const correction of corrections) {
      expect(correction).not.toHaveProperty('ConditionExpression');
      expect(correction.ExpressionAttributeValues[':amount']).toBe(REAL_COST - 18_000);
    }
  });

  it('refuses a single call that is larger than the limit', async () => {
    const { store, inputs } = fakeTable();
    await expect(budgetWith(store, 0.01).reserve(CALL)).rejects.toMatchObject({
      reason: 'visitor_limit_reached',
    });
    expect(inputs).toHaveLength(0);
  });

  it.each(['fails', 'hangs'])('keeps the higher amount when a correction %s', async (how) => {
    const memory = createMemorySpendStore();
    const store: SpendStore = {
      add: (id, amount, options) => {
        if (amount > 0) return memory.add(id, amount, options);
        return how === 'fails' ? Promise.reject(new Error('down')) : new Promise(() => {});
      },
    };
    const booking = await budgetWith(store, 3).reserve(CALL);
    if (how === 'hangs') vi.useFakeTimers();
    const correcting = booking.correct({ input: 1, output: 1 });
    if (how === 'hangs') await vi.runAllTimersAsync();
    await correcting;
    expect(totalOf(memory, 'day#')).toBe(18_000);
  });

  it('starts again at midnight Pacific time, in winter and in summer', async () => {
    expect(spendingDay(new Date('2027-01-03T07:59:59Z'))).toBe('2027-01-02');
    expect(spendingDay(new Date('2027-01-03T08:00:00Z'))).toBe('2027-01-03');
    expect(spendingDay(new Date('2027-07-03T06:59:59Z'))).toBe('2027-07-02');
    expect(spendingDay(new Date('2027-07-03T07:00:00Z'))).toBe('2027-07-03');

    const store = createMemorySpendStore();
    const at = (time: string, address: string) =>
      budgetWith(store, 0.1, address, new Date(time)).reserve(CALL);
    for (let i = 0; i < 5; i += 1) await at('2027-01-03T07:59:59Z', `198.51.100.${i}`);
    await expect(at('2027-01-03T07:59:59Z', '198.51.100.9')).rejects.toMatchObject({
      reason: 'daily_limit_reached',
    });
    await expect(at('2027-01-03T08:00:00Z', '198.51.100.9')).resolves.toBeDefined();
  });

  it('corrects the day on which the call began', async () => {
    const store = createMemorySpendStore();
    let now = new Date('2027-01-03T07:59:59Z');
    const budget = createCallBudget({
      store,
      dailyLimitUsd: 3,
      prices: PRICES,
      visitor: { address: 'a', secret: 's' },
      now: () => now,
    });
    const booking = await budget.reserve(CALL);
    now = new Date('2027-01-03T08:00:01Z');
    await booking.correct({ input: 1000, output: 100 });
    expect(store.totals.get('day#2027-01-02')).toBe(REAL_COST);
    expect(totalOf(store, 'day#2027-01-03')).toBe(0);
  });
});

describe('The part of one visitor', () => {
  it('is a fifth of the day, and leaves the rest to others', async () => {
    const store = createMemorySpendStore();
    const call = { input: 0, output: 10_000 }; // $0.075, and a fifth of $3 is $0.60
    for (let i = 0; i < 8; i += 1) await budgetWith(store, 3).reserve(call);
    await expect(budgetWith(store, 3).reserve(call)).rejects.toMatchObject({
      reason: 'visitor_limit_reached',
    });
    await expect(budgetWith(store, 3, '203.0.113.8').reserve(call)).resolves.toBeDefined();
  });

  it('stores no address, only a hash that changes with the day and the key, for two days', async () => {
    const { store, items } = fakeTable();
    await budgetWith(store, 3).reserve({ input: 1, output: 1 });
    await budgetWith(store, 3, '203.0.113.7', new Date('2027-01-04T20:00:00Z')).reserve({ input: 1, output: 1 });
    const ids = [...items.keys()].filter((id) => id.startsWith('visitor#'));
    expect(ids).toHaveLength(2);
    expect(JSON.stringify([...items])).not.toContain('203.0.113');
    const hashes = ids.map((id) => id.split('#')[2]);
    expect(hashes[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(hashes[0]).not.toBe(hashes[1]);
    expect(items.get(ids[0])?.expiresAt).toBe(NOON.getTime() / 1000 + 2 * 86_400);
  });
});

describe('AI calls under the daily limit', () => {
  const camera = SAMPLE_OBJECTS[0];
  const SAID = 'My sister gave you to me in Dublin.';
  const messages: ConversationMessage[] = [{ id: 'u1', sender: 'person', text: SAID, timestamp: '' }];

  const answerWith = (answer: unknown, usageMetadata: unknown = USAGE) =>
    new Response(
      JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }],
        usageMetadata,
      })
    );
  const google = (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.contents[0].parts[0].inlineData) {
      return answerWith({ details: [{ detail: 'Brown leather strap', certain: true }] });
    }
    return body.systemInstruction.parts[0].text.includes('You arrange')
      ? answerWith({ title: 'Old Camera', body: SAID })
      : answerWith({ reply: 'Thank you for telling me. What happened next?', photo_detail_ids: [] });
  };

  /** The real engine, handler, client and limit, with a stubbed Google behind them. */
  function appWith(
    store: SpendStore | undefined,
    respond: (url: string, init: RequestInit) => Response | Promise<Response> = google,
    env: Record<string, string> = ENV
  ) {
    const fetchGoogle = vi.fn(async (url: string, init: RequestInit) => respond(url, init));
    const handler = createLambdaHandler({
      enableRateLimit: false,
      getClient: async (visitorAddress) =>
        createModelClient(env, {
          store,
          visitorAddress,
          fetchImpl: fetchGoogle as unknown as typeof fetch,
          now: () => NOON,
        }),
    });
    const engine = new ResilientStoryEngine({
      disclosedService: GEMINI,
      apiBaseUrl: 'https://api.example.test',
      simulatorDelayMs: 0,
      preparePhoto: async () => ({
        mimeType: 'image/jpeg',
        data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64'),
      }),
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const res = await handler({
          requestContext: {
            http: { method: init?.method ?? 'GET', path: new URL(url).pathname, sourceIp: '203.0.113.7' },
          },
          body: init?.body as string | undefined,
        });
        return new Response(res.body, { status: res.statusCode });
      }) as unknown as typeof fetch,
    });
    return { engine, fetchGoogle };
  }

  it('add up over a photo and a full interview', async () => {
    const store = createMemorySpendStore();
    const { engine, fetchGoogle } = appWith(store);
    const photoObservations = await engine.observePhoto(camera);
    const object = { ...camera, photoObservations };
    await engine.getOpeningGreeting(object);
    for (let i = 0; i < 5; i += 1) await engine.generateNextReply({ object, messages });
    const story = await engine.synthesizeStory({ object, messages });
    expect(story.activeMode).toBe('live-llm');
    expect(fetchGoogle).toHaveBeenCalledTimes(8);
    expect(store.totals.get('day#2027-01-02')).toBe(8 * REAL_COST);
    expect(totalOf(store, 'visitor#')).toBe(8 * REAL_COST);
  });

  it.each([
    [undefined, 550],
    ['gemini-3.5-flash-lite', 550], // 1000 × $0.30 and 100 × $2.50 per million
    ['gemini-3.6-flash', 2250], // 1000 × $1.50 and 100 × $7.50
  ])('cost what the model %s costs', async (modelId, cost) => {
    const store = createMemorySpendStore();
    const { engine } = appWith(store, google, { ...ENV, GEMINI_MODEL_ID: modelId ?? '' });
    await engine.generateNextReply({ object: camera, messages });
    expect(store.totals.get('day#2027-01-02')).toBe(cost);
  });

  it('reserve at least what Google could charge', async () => {
    const memory = createMemorySpendStore();
    const reserved: number[] = [];
    const store: SpendStore = {
      add: (id, amount, options) => {
        if (id.startsWith('day#') && options.limit) reserved.push(amount);
        return memory.add(id, amount, options);
      },
    };
    const { engine, fetchGoogle } = appWith(store);
    await engine.observePhoto(camera);
    await engine.generateNextReply({ object: camera, messages });
    const sent = fetchGoogle.mock.calls.map(([, init]) => JSON.parse(init.body as string));
    expect(reserved[0]).toBeGreaterThan(1120 * 1.5 + sent[0].generationConfig.maxOutputTokens * 7.5);
    const promptBytes = Buffer.byteLength(sent[1].systemInstruction.parts[0].text);
    expect(reserved[1]).toBeGreaterThan(promptBytes * 1.5 + (300 + THINKING_HEADROOM_TOKENS) * 7.5);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an answer without token counts', () => answerWith({ reply: 'What happened next?' }, null)],
  ])('keep the full amount after %s', async (_name, respond) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createMemorySpendStore();
    await appWith(store, respond).engine.generateNextReply({ object: camera, messages });
    expect(totalOf(store, 'day#')).toBeGreaterThan(THINKING_HEADROOM_TOKENS * 7.5);
  });

  it.each([400, 403, 429, 500, 503])('cost nothing when Google answers %i', async (status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createMemorySpendStore();
    const { engine, fetchGoogle } = appWith(store, () => new Response('{}', { status }));
    await engine.generateNextReply({ object: camera, messages });
    expect(fetchGoogle).toHaveBeenCalled();
    expect(totalOf(store, 'day#')).toBe(0);
    expect(totalOf(store, 'visitor#')).toBe(0);
  });

  it.each([
    ['the counter cannot be reached', async () => Promise.reject(new Error('down')), AI_UNAVAILABLE_NOTICE],
    ['the day is used up', async (id: string) => id.startsWith('visitor#'), AI_USED_UP_NOTICE],
    ['the visitor has used their part', async () => false, VISITOR_LIMIT_NOTICE],
  ])('are not made when %s', async (_name, add, notice) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { engine, fetchGoogle } = appWith({ add });
    const reply = await engine.generateNextReply({ object: camera, messages });
    expect(fetchGoogle).not.toHaveBeenCalled();
    expect(reply).toMatchObject({ activeMode: 'contextual-simulation', fallbackNotice: notice });
    expect(engine.configuredMode).toBe('contextual-simulation');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/203\.0|Dublin/);
  });

  it('are not made when the counter hangs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    const { engine, fetchGoogle } = appWith({ add: () => new Promise(() => {}) });
    const pending = engine.generateNextReply({ object: camera, messages });
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await pending).fallbackNotice).toBe(AI_UNAVAILABLE_NOTICE);
    expect(fetchGoogle).not.toHaveBeenCalled();
  });

  it('need a limit, a counter, and prices for the model', () => {
    const store = createMemorySpendStore();
    const make = (env: Record<string, string>, withStore = true) =>
      createModelClient({ ...ENV, ...env }, { store: withStore ? store : undefined });
    expect(make({})).not.toBeNull();
    expect(make({}, false)).toBeNull();
    for (const limit of ['', '0', '-1', 'NaN', 'Infinity', 'three']) {
      expect(make({ AI_DAILY_LIMIT_USD: limit }), limit).toBeNull();
    }
    const other = { GEMINI_MODEL_ID: 'gemini-9-flash' };
    expect(make(other)).toBeNull();
    expect(make({ ...other, GEMINI_INPUT_PRICE: '2' })).toBeNull();
    expect(make({ ...other, GEMINI_INPUT_PRICE: '2', GEMINI_OUTPUT_PRICE: '9' })).not.toBeNull();
  });
});

describe('The template', () => {
  const tagged = (tag: string) => ({ tag, resolve: (value: unknown) => value });
  const sequence = (tag: string) => ({ tag, collection: 'seq' as const, resolve: (seq: any) => seq.toJSON() });
  const template = parse(readFileSync('backend/template.yaml', 'utf8'), {
    logLevel: 'silent',
    customTags: [...['!Ref', '!Sub', '!GetAtt'].map(tagged), ...['!If', '!Equals'].map(sequence)] as never,
  });

  it('asks for the daily limit without suggesting one', () => {
    expect(template.Parameters.AiDailyLimitUsd).toMatchObject({ Type: 'Number', MinValue: 0 });
    expect(template.Parameters.AiDailyLimitUsd).not.toHaveProperty('Default');
  });

  it('keeps stories and photos when the stack or the setting goes', () => {
    for (const name of ['KeepsakeStoriesTable', 'KeepsakePhotosBucket']) {
      expect(template.Resources[name], name).toMatchObject({
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    }
  });

  it('always creates the table, and lets the function only update it', () => {
    const table = template.Resources.KeepsakeAiBudgetTable;
    expect(table).not.toHaveProperty('Condition');
    expect(table.Properties.TimeToLiveSpecification).toEqual({ AttributeName: 'expiresAt', Enabled: true });
    const { Policies, Environment } = template.Resources.KeepsakeStoryFunction.Properties;
    expect(Policies[0].Statement).toEqual([
      {
        Sid: 'AllowAiBudgetCounter',
        Effect: 'Allow',
        Action: ['dynamodb:UpdateItem'],
        Resource: ['KeepsakeAiBudgetTable.Arn'],
      },
    ]);
    expect(Environment.Variables.AI_BUDGET_TABLE_NAME).toBe('KeepsakeAiBudgetTable');
  });
});
