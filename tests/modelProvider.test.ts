import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BedrockConverseInput } from '../backend/src/bedrockAdapter';
import { createLambdaHandler } from '../backend/src/handler';
import { createModelClient } from '../backend/src/modelClient';
import { createQwenClient, usWorkspaceBaseUrl } from '../backend/src/qwenClient';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { dataNoticeOf, describeAiService, parseAiServiceStatus } from '../src/services/aiService';

const US_URL = 'https://llm-abc123.us-east-1.maas.aliyuncs.com/compatible-mode/v1';
const US_ENV = { QWEN_API_KEY: 'test-key', QWEN_BASE_URL: US_URL, QWEN_WORKSPACE_SCOPE: 'us' };
const PRIVATE_TEXT = 'My sister gave it to me in Dublin.';

const textInput: BedrockConverseInput = {
  modelId: 'us.amazon.nova-pro-v1:0',
  system: [{ text: 'You are an old camera. Return JSON.' }],
  messages: [
    { role: 'user', content: [{ text: 'Hi' }] },
    { role: 'assistant', content: [{ text: 'Hello' }] },
    { role: 'user', content: [{ text: PRIVATE_TEXT }] },
  ],
  inferenceConfig: { maxTokens: 450, temperature: 0.7 },
  responseSchema: { type: 'object', properties: { reply: { type: 'string' } } },
};

const answer = (content: string | null, finish_reason: string | null = 'stop') =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }));

function clientWith(respond: () => Response | Promise<Response>, textTimeoutMs?: number) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => respond());
  const client = createQwenClient({
    apiKey: 'test-key',
    baseUrl: US_URL,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    textTimeoutMs,
  });
  return { client, fetchImpl };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Where the AI may run', () => {
  it('accepts only a US (Virginia) workspace host', () => {
    expect(usWorkspaceBaseUrl(US_URL)).toBe(US_URL);
    expect(usWorkspaceBaseUrl(`${US_URL}/`)).toBe(US_URL);
    for (const url of [
      undefined,
      '',
      'not a url',
      'https://dashscope.aliyuncs.com/compatible-mode/v1',
      'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      'https://llm-abc123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      'https://llm-abc123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
      'https://llm-abc123.cn-hongkong.maas.aliyuncs.com/compatible-mode/v1',
      'https://trial.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
      'http://llm-abc123.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
      'https://llm-abc123.us-east-1.maas.aliyuncs.com.evil.test/compatible-mode/v1',
      'https://evil.test/llm-abc123.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
      'https://llm-abc123.us-east-1.maas.aliyuncs.com@evil.test/compatible-mode/v1',
      'https://llm-abc123.us-east-1.maas.aliyuncs.com:8443/compatible-mode/v1',
      'https://llm-abc123.us-east-1.maas.aliyuncs.com/other',
    ]) {
      expect(usWorkspaceBaseUrl(url), String(url)).toBeNull();
    }
  });

  it('is off, with no network call, unless key, US host and US scope are all set', async () => {
    const fetchImpl = vi.fn();
    const make = (env: Record<string, string | undefined>) =>
      createModelClient(env, fetchImpl as unknown as typeof fetch);
    expect(await make(US_ENV)).not.toBeNull();
    for (const env of [
      {},
      { ...US_ENV, QWEN_API_KEY: '' },
      { ...US_ENV, QWEN_BASE_URL: undefined },
      { ...US_ENV, QWEN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { ...US_ENV, QWEN_WORKSPACE_SCOPE: undefined },
      { ...US_ENV, QWEN_WORKSPACE_SCOPE: 'unconfirmed' },
      { ...US_ENV, QWEN_WORKSPACE_SCOPE: 'global' },
      { ...US_ENV, MODEL_PROVIDER: 'bailian' },
      { MODEL_PROVIDER: 'bailian', DASHSCOPE_API_KEY: 'old-key' },
      { DASHSCOPE_API_KEY: 'old-key' },
    ]) {
      expect(await make(env), JSON.stringify(env)).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends every request to the configured host and refuses redirects', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{}'));
    await client.converse(textInput);
    await client.vision?.describePhoto({
      modelId: '',
      systemPrompt: 's',
      userText: 'u',
      image: { mimeType: 'image/jpeg', base64: 'AAAA' },
      maxTokens: 300,
      signal: new AbortController().signal,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(url).toBe(`${US_URL}/chat/completions`);
      expect(init.redirect).toBe('error');
    }
  });

  it('keeps other hosts out of the code, and the US-only settings in the template', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const sources = [...files('backend/src'), ...files('backend/scripts'), ...files('src')]
      .filter((path) => /\.tsx?$/.test(path))
      .concat('backend/template.yaml');
    for (const path of sources) {
      const text = readFileSync(path, 'utf8');
      expect(text, path).not.toMatch(/https:\/\/dashscope|cn-beijing|ap-southeast|bailian/i);
      expect(text, path).not.toMatch(/Beijing|mainland China/i);
    }
    const template = readFileSync('backend/template.yaml', 'utf8');
    expect(template).toMatch(/QwenApiKey:\s+Type: String\s+Default: ''\s+NoEcho: true/);
    expect(template).toMatch(/QwenBaseUrl:\s+Type: String\s+Default: ''/);
    expect(template).toMatch(/QwenWorkspaceScope:[\s\S]{0,80}Default: 'unconfirmed'/);
  });
});

describe('Qwen request format', () => {
  it('asks for a schema-checked answer, without thinking, and sends the key only in a header', async () => {
    const { client, fetchImpl } = clientWith(() => answer('  {"reply":"Hi"}  '));
    expect(await client.converse(textInput)).toBe('{"reply":"Hi"}');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).not.toContain('test-key');
    expect(init.body).not.toContain('test-key');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: 'qwen3.8-flash',
      enable_thinking: false,
      response_format: {
        type: 'json_schema',
        json_schema: { strict: true, schema: textInput.responseSchema },
      },
    });
    expect(body.max_completion_tokens).toBeGreaterThan(450);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
  });

  it('sends the photo as a data URI with a pixel cap', async () => {
    const { client, fetchImpl } = clientWith(() => answer('{"details":[]}'));
    await client.vision?.describePhoto({
      modelId: '',
      systemPrompt: 'Describe as JSON.',
      userText: 'Look.',
      image: { mimeType: 'image/jpeg', base64: 'AAAA' },
      maxTokens: 300,
      signal: new AbortController().signal,
    });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
    expect(body).toMatchObject({
      model: 'qwen3.8-flash',
      enable_thinking: false,
      response_format: { type: 'json_object' },
    });
    expect(body.messages[1].content).toEqual([
      {
        type: 'image_url',
        image_url: { url: 'data:image/jpeg;base64,AAAA' },
        max_pixels: 1_048_576,
      },
      { type: 'text', text: 'Look.' },
    ]);
  });
});

describe('Model failures', () => {
  const failure = (status: number, code = '') =>
    new Response(JSON.stringify({ error: { code, message: `quoted: ${PRIVATE_TEXT}` } }), { status });

  it.each([
    ['a cut-off answer', () => answer('{"reply":"My sis', 'length'), 'truncated'],
    ['a filtered answer', () => answer('', 'content_filter'), 'content_blocked'],
    ['an unfinished answer', () => answer('{}', null), 'stopped_early'],
    ['a tool call nobody asked for', () => answer(null, 'tool_calls'), 'stopped_early'],
    ['an empty answer', () => answer('  '), 'empty_answer'],
    ['no choices', () => new Response('{"choices":[]}'), 'empty_answer'],
    ['a body that is not JSON', () => new Response('<html>'), 'empty_answer'],
    ['a blocked prompt', () => failure(400, 'data_inspection_failed'), 'content_blocked'],
    ['a blocked prompt, other spelling', () => failure(400, 'DataInspectionFailed'), 'content_blocked'],
    ['an overdue account', () => failure(400, 'Arrearage'), 'key_or_billing'],
    ['a bad key', () => failure(401, 'invalid_api_key'), 'key_or_billing'],
    ['a rate limit', () => failure(429), 'rate_limited'],
    ['an outage', () => failure(503), 'provider_unavailable'],
    ['a rejected request', () => failure(400, 'invalid_parameter_error'), 'request_rejected'],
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
    const client = createQwenClient({
      apiKey: 'test-key',
      baseUrl: US_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      textTimeoutMs: 15,
    });
    await expect(client.converse(textInput)).rejects.toMatchObject({ reason: 'timeout' });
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
    expect(res.statusCode).toBe(502);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      event: 'keepsake_backend_error',
      route: '/reply',
      errorName: 'ModelProviderError',
      reason: 'rate_limited',
      status: 429,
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
  const status = async (client: Awaited<ReturnType<typeof createModelClient>>) => {
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'GET', path: '/ai-service' } },
    });
    return parseAiServiceStatus(JSON.parse(res.body));
  };

  it('names Qwen and attributes the US, retention and training claims to Alibaba Cloud', async () => {
    const service = await status(await createModelClient(US_ENV));
    expect(describeAiService(service)).toBe('Alibaba Cloud Qwen, an external AI service');
    expect(dataNoticeOf(service)).toBe(
      'Alibaba Cloud says it processes this in the United States, normally keeps it for up to 30 days, and does not train models on it. For adults (18+) only.'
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
