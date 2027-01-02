import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelTextInput } from '../backend/src/storyModelAdapter';
import { createLambdaHandler } from '../backend/src/handler';
import { createModelClient } from '../backend/src/modelClient';
import { createMemorySpendStore } from '../backend/src/spendLimit';
import { createGeminiClient, THINKING_HEADROOM_TOKENS } from '../backend/src/geminiClient';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { dataNoticeOf, describeAiService, parseAiServiceStatus } from '../src/services/aiService';

const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent';
const PAID = { GEMINI_PAID_TIER_CONFIRMED: 'yes', AI_DAILY_LIMIT_USD: '3' };
const store = createMemorySpendStore();
const PRIVATE_TEXT = 'My sister gave it to me in Dublin.';

const textInput: ModelTextInput = {
  system: [{ text: 'You are an old camera. Return JSON.' }],
  messages: [
    { role: 'user', content: [{ text: 'Hi' }] },
    { role: 'assistant', content: [{ text: 'Hello' }] },
    { role: 'user', content: [{ text: PRIVATE_TEXT }] },
  ],
  maxTokens: 450,
  timeoutMs: 5_000,
  responseSchema: { type: 'object', properties: { reply: { type: 'string' } } },
};

const answer = (text: string | null, finishReason: string | undefined = 'STOP') =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { role: 'model', parts: text === null ? [] : [{ text }] }, finishReason }],
    })
  );

function clientWith(respond: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => respond());
  const client = createGeminiClient({
    apiKey: 'test-key',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { client, fetchImpl };
}

const lookAtPhoto = (client: ReturnType<typeof createGeminiClient>) =>
  client.vision?.describePhoto({
    systemPrompt: 'Describe as JSON.',
    userText: 'Look.',
    image: { mimeType: 'image/jpeg', base64: 'AAAA' },
    maxTokens: 300,
    signal: new AbortController().signal,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('When AI runs', () => {
  it('runs Gemini with a key and is off without one, whatever an older setup left behind', () => {
    const fetchImpl = vi.fn();
    const make = (env: Record<string, string | undefined>) =>
      createModelClient(env, { store, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(make({ ...PAID, GEMINI_API_KEY: 'test-key' })?.service?.name).toBe('Google Gemini');
    for (const env of [
      {},
      { GEMINI_API_KEY: '  ' },
      { MODEL_PROVIDER: 'bailian', DASHSCOPE_API_KEY: 'old-key' },
      { MODEL_PROVIDER: 'bedrock', BEDROCK_MODEL_ID: 'old-model' },
      { DASHSCOPE_API_KEY: 'old-key' },
      { QWEN_API_KEY: 'old-key' },
    ]) {
      expect(make({ ...PAID, ...env }), JSON.stringify(env)).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('leaves no Alibaba address, parameter, default or wording behind', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const checked = [...files('backend/src'), ...files('backend/scripts'), ...files('src')]
      .filter((path) => /\.(?:tsx?|css)$/.test(path))
      .concat('backend/template.yaml', 'backend/package.json', 'README.md', 'CONTRIBUTING.md', 'docs/AWS_DEPLOYMENT.md', '.env.example');
    for (const path of checked) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(
        /dashscope|aliyun|alibaba|bailian|qwen|beijing|mainland china/i
      );
    }
  });

  it('takes the key from a hidden parameter that is empty by default', () => {
    const template = readFileSync('backend/template.yaml', 'utf8');
    expect(template).toMatch(/GeminiApiKey:\s+Type: String\s+Default: ''\s+NoEcho: true/);
    expect(template).toContain('GEMINI_API_KEY: !Ref GeminiApiKey');
  });
});

describe('Gemini request format', () => {
  it('asks for a schema-checked answer with minimal thinking and room for it', async () => {
    const { client, fetchImpl } = clientWith(() => answer('  {"reply":"Hi"}  '));
    expect(await client.converse(textInput)).toBe('{"reply":"Hi"}');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(GEMINI_URL);
    expect(init.redirect).toBe('error');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'You are an old camera. Return JSON.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hi' }] },
        { role: 'model', parts: [{ text: 'Hello' }] },
        { role: 'user', parts: [{ text: PRIVATE_TEXT }] },
      ],
      store: false,
      generationConfig: {
        maxOutputTokens: 450 + THINKING_HEADROOM_TOKENS,
        thinkingConfig: { thinkingLevel: 'MINIMAL' },
        responseFormat: {
          text: { mimeType: 'APPLICATION_JSON', schema: textInput.responseSchema },
        },
      },
    });
  });

  it('never lets Google store a request, text or photo', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{}'));
    await client.converse(textInput);
    await lookAtPhoto(client);
    const stores = fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body as string).store);
    expect(stores).toEqual([false, false]);
  });

  it('sends the key only in its header', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{}'));
    await client.converse(textInput);
    const [url, init] = fetchImpl.mock.calls[0];
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    expect(url).not.toContain('test-key');
    expect(init.body).not.toContain('test-key');
  });

  it('sends the photo inline, to the same address, with its own schema', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{"details":[]}'));
    await lookAtPhoto(client);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(GEMINI_URL);
    const body = JSON.parse(init.body as string);
    expect(body.contents).toEqual([
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }, { text: 'Look.' }],
      },
    ]);
    expect(body.store).toBe(false);
    expect(body.generationConfig.responseFormat.text.schema.properties).toHaveProperty('details');
  });

  it('uses a configured model ID', async () => {
    const fetchImpl = vi.fn(async (_url: string) => answer('{}'));
    const client = createModelClient(
      { ...PAID, GEMINI_API_KEY: 'test-key', GEMINI_MODEL_ID: 'gemini-9-flash', GEMINI_INPUT_PRICE: '2', GEMINI_OUTPUT_PRICE: '9' },
      { store, fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    await client?.converse(textInput);
    expect(fetchImpl.mock.calls[0][0]).toContain('/models/gemini-9-flash:generateContent');
  });

  it('never sends a request that ends with the model speaking', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{}'));
    await expect(
      client.converse({ ...textInput, messages: textInput.messages.slice(0, 2) })
    ).rejects.toMatchObject({ reason: 'request_rejected' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ignores thoughts when reading the answer', async () => {
    const { client } = clientWith(
      () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: { parts: [{ text: 'hmm', thought: true }, { text: '{"a":' }, { text: '1}' }] },
              },
            ],
          })
        )
    );
    expect(await client.converse(textInput)).toBe('{"a":1}');
  });
});

describe('Model failures', () => {
  const failure = (status: number) =>
    new Response(JSON.stringify({ error: { status: 'X', message: `quoted: ${PRIVATE_TEXT}` } }), {
      status,
    });
  const blocked = (blockReason: string) =>
    new Response(JSON.stringify({ promptFeedback: { blockReason } }));

  it.each([
    ['a cut-off answer', () => answer('{"reply":"My sis', 'MAX_TOKENS'), 'truncated'],
    ['a cut-off answer that could continue', () => answer('{', 'CONTINUATION'), 'truncated'],
    ['a blocked prompt', () => blocked('PROHIBITED_CONTENT'), 'content_blocked'],
    ['a safety stop', () => answer('{"reply":"', 'SAFETY'), 'content_blocked'],
    ['a personal-data stop', () => answer(null, 'SPII'), 'content_blocked'],
    ['a recitation stop', () => answer(null, 'RECITATION'), 'content_blocked'],
    ['an unknown stop', () => answer('{}', 'OTHER'), 'stopped_early'],
    ['an answer with no finish reason', () => answer('{}', ''), 'stopped_early'],
    ['an empty answer', () => answer('  '), 'empty_answer'],
    ['an answer without parts', () => answer(null), 'empty_answer'],
    ['no candidates', () => new Response('{}'), 'empty_answer'],
    ['a body that is not JSON', () => new Response('<html>'), 'empty_answer'],
    ['a bad key', () => failure(403), 'key_or_billing'],
    ['empty prepaid credit', () => failure(402), 'key_or_billing'],
    ['a rate limit', () => failure(429), 'rate_limited'],
    ['an outage', () => failure(503), 'provider_unavailable'],
    ['a rejected request', () => failure(400), 'request_rejected'],
    ['a network error', () => Promise.reject(new TypeError('fetch failed')), 'network'],
  ])('names %s without quoting anything', async (_name, respond, reason) => {
    const { client } = clientWith(respond);
    const error = await client.converse(textInput).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: 'ModelProviderError', reason });
    expect(String(error)).not.toMatch(/sister|Dublin|test-key/);
  });

  it('gives up on a slow answer', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })
    );
    const client = createGeminiClient({
      apiKey: 'test-key',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.converse({ ...textInput, timeoutMs: 15 })).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('logs the reason and status only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = clientWith(() => failure(429));
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: JSON.stringify({
        object: { name: 'Old Camera' },
        messages: [{ id: 'm1', sender: 'person', text: PRIVATE_TEXT }],
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).fallback_reasons).toEqual(['rate_limited']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      event: 'keepsake_ai_attempt',
      task: 'reply',
      attempt: 1,
      outcome: 'failed',
      reasons: ['rate_limited'],
      status: 429,
      ms: expect.any(Number),
    });
  });

  it('refuses a reply request that ends with the object speaking', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{}'));
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: JSON.stringify({
        object: { name: 'Old Camera' },
        messages: [
          { id: 'm1', sender: 'person', text: 'Hi' },
          { id: 'm2', sender: 'object', text: 'Hello' },
        ],
      }),
    });
    expect(res.statusCode).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('Telling the user who receives their words and photo', () => {
  const status = async (client: ReturnType<typeof createModelClient>) => {
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'GET', path: '/ai-service' } },
    });
    return parseAiServiceStatus(JSON.parse(res.body));
  };

  it('names Gemini, quotes Google on data use, and says it is for adults', async () => {
    const service = await status(createModelClient({ ...PAID, GEMINI_API_KEY: 'test-key' }, { store }));
    expect(describeAiService(service)).toBe('Google Gemini, an external AI service');
    expect(dataNoticeOf(service)).toBe(
      'Google says it keeps this for 55 days to check for misuse, and does not use what is sent on its paid tier to improve its products. For adults (18+) only.'
    );
  });

  it('gives no processing location', async () => {
    const service = await status(createModelClient({ ...PAID, GEMINI_API_KEY: 'test-key' }, { store }));
    expect(`${describeAiService(service)} ${dataNoticeOf(service)}`).not.toMatch(
      /\b(?:united states|us|eu|europe|region|country|servers?|located|processed in)\b/i
    );
  });

  it('says nothing about a location when the backend gave none', async () => {
    const service = await status({ converse: async () => '{}', service: { name: 'Other AI' } });
    expect(dataNoticeOf(service)).toBe('');
    expect(describeAiService(null)).toBe('an external AI service');
  });

  it('reports a deployment without a provider as off', async () => {
    expect(await status(null)).toBe('off');
  });
});

describe('A deployment without AI', () => {
  const camera = SAMPLE_OBJECTS[0];

  function engineFor(client: null) {
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const paths: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      paths.push(path);
      const res = await handler({
        requestContext: { http: { method: init?.method ?? 'GET', path } },
        body: init?.body as string | undefined,
      });
      return new Response(res.body, { status: res.statusCode });
    });
    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      simulatorDelayMs: 0,
      preparePhoto: async () => ({ mimeType: 'image/jpeg', data: 'AAAA' }),
    });
    return { engine, paths };
  }

  it('asks once, then runs as ordinary local simulation without failed calls', async () => {
    const { engine, paths } = engineFor(null);
    expect(await engine.getAiService()).toBe('off');
    expect(engine.configuredMode).toBe('contextual-simulation');
    expect(await engine.observePhoto(camera)).toBeUndefined();
    const opening = await engine.getOpeningGreeting(camera);
    expect(opening).toMatchObject({ activeMode: 'contextual-simulation' });
    expect(opening.fallbackNotice).toBeUndefined();
    expect(paths).toEqual(['/ai-service']);
  });

  it('does not call it a timeout when the interview starts before the answer arrives', async () => {
    const { engine, paths } = engineFor(null);
    const messages = [{ id: 'm1', sender: 'person' as const, text: PRIVATE_TEXT, timestamp: '' }];
    const reply = await engine.generateNextReply({ object: camera, messages });
    expect(reply.activeMode).toBe('contextual-simulation');
    expect(reply.fallbackNotice).toBeUndefined();
    await engine.generateNextReply({ object: camera, messages });
    expect(paths).toEqual(['/reply']);
  });
});
