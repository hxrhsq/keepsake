import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBailianClient } from '../backend/src/bailianClient';
import { BedrockStoryModelAdapter, type BedrockClientLike } from '../backend/src/bedrockAdapter';
import { createLambdaHandler } from '../backend/src/handler';
import { MAX_ANALYSIS_PHOTO_BYTES, MAX_PHOTO_BODY_BYTES } from '../backend/src/validation';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { describeAiService, parseAiServiceInfo } from '../src/services/aiService';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import {
  buildUserMessageEvidence,
  validateConfirmedMemoryRecord,
  validateInterviewReply,
  validatePhotoVisionOutput,
} from '../src/services/modelValidation';
import {
  findPhotoDetailInStoryText,
  sanitizePhotoDetail,
  WITHDRAWN_MESSAGE,
  WITHDRAWN_QUESTION,
  withdrawDismissedDetail,
} from '../src/services/photoObservations';
import { buildObjectCharacterSystemPrompt } from '../src/services/promptArchitecture';
import type {
  ConversationMessage,
  KeepsakeObject,
  PhotoObservation,
} from '../src/types/keepsake';

const camera = SAMPLE_OBJECTS[0];
const DENT: PhotoObservation = {
  id: 'photo-1',
  detail: 'Small dent beside the shutter button',
  status: 'seen',
};
const SCRATCH: PhotoObservation = {
  id: 'photo-2',
  detail: 'Deep scratch across the front plate',
  status: 'dismissed',
};

const jpeg = (size = 64) => {
  const bytes = Buffer.alloc(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes.toString('base64');
};

const visionJson = (...details: unknown[]) => JSON.stringify({ details });
const replyJson = (reply: string) =>
  JSON.stringify({
    reply,
    detected_entities: { people: [], places: [], events: [] },
    emotional_tone: 'warm',
    suggested_follow_up: true,
  });

function visionClient(answer: () => Promise<string>, converse = vi.fn(async () => '{}')) {
  const describePhoto = vi.fn(answer);
  const client: BedrockClientLike = {
    converse,
    service: { name: 'Stub AI', location: 'Testland' },
    vision: { describePhoto },
  };
  return { client, describePhoto, converse };
}

function observe(client: BedrockClientLike, body: unknown, sourceIp?: string) {
  const handler = createLambdaHandler({
    getClient: async () => client,
    enableRateLimit: Boolean(sourceIp),
  });
  return handler({
    requestContext: { http: { method: 'POST', path: '/photos/observe', sourceIp } },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const photoBody = (image: unknown) => ({ object: { name: 'Old Camera' }, image });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Photo analysis route', () => {
  it('returns validated details and calls vision once', async () => {
    const { client, describePhoto } = visionClient(async () =>
      visionJson(
        { detail: 'Small dent beside the shutter button.', certain: true },
        { detail: 'Dark mark that may be a shadow', certain: false }
      )
    );
    const res = await observe(client, photoBody({ mimeType: 'image/jpeg', data: jpeg() }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ available: true, observations: [DENT] });
    expect(describePhoto).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized bodies and photos before any model call', async () => {
    const { client, describePhoto } = visionClient(async () => visionJson());
    const hugeBody = await observe(client, 'a'.repeat(MAX_PHOTO_BODY_BYTES + 1));
    expect(hugeBody.statusCode).toBe(413);

    const tooBig = jpeg(MAX_ANALYSIS_PHOTO_BYTES + 3);
    const hugePhoto = await observe(client, photoBody({ mimeType: 'image/jpeg', data: tooBig }));
    expect(hugePhoto.statusCode).toBe(413);

    const largest = await observe(
      client,
      photoBody({ mimeType: 'image/jpeg', data: jpeg(MAX_ANALYSIS_PHOTO_BYTES) })
    );
    expect(largest.statusCode).toBe(200);
    expect(describePhoto).toHaveBeenCalledTimes(1);
  });

  it('keeps the 64 KB cap on every other route', async () => {
    const { client } = visionClient(async () => visionJson());
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    for (const path of ['/opening', '/reply', '/story/extract', '/story/synthesize', '/stories/save']) {
      const res = await handler({
        requestContext: { http: { method: 'POST', path } },
        body: JSON.stringify(photoBody({ mimeType: 'image/jpeg', data: jpeg(70_000) })),
      });
      expect(res.statusCode, path).toBe(413);
    }
  });

  it('rejects bad MIME types, mismatched magic bytes and dirty base64', async () => {
    const { client, describePhoto } = visionClient(async () => visionJson());
    const cases: Array<[unknown, number]> = [
      [{ mimeType: 'image/svg+xml', data: jpeg() }, 415],
      [{ mimeType: 'image/gif', data: jpeg() }, 415],
      [{ mimeType: 'image/png', data: jpeg() }, 415],
      [{ mimeType: 'image/jpeg', data: Buffer.from('<html></html>').toString('base64') }, 415],
      [{ mimeType: 'image/jpeg', data: `${jpeg()}!!` }, 400],
      [{ mimeType: 'image/jpeg', data: '' }, 400],
      [undefined, 415],
    ];
    for (const [image, status] of cases) {
      const res = await observe(client, photoBody(image));
      expect(res.statusCode, JSON.stringify(image)).toBe(status);
    }
    expect(describePhoto).not.toHaveBeenCalled();
  });

  it('turns malformed vision output into a quiet 502 without logging photo or details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const photo = jpeg();
    for (const raw of ['not json', '{"details":"a dent"}', '[]', '']) {
      const { client } = visionClient(async () => raw);
      const res = await observe(client, photoBody({ mimeType: 'image/jpeg', data: photo }));
      expect(res.statusCode).toBe(502);
    }
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain('dent');
    expect(logged).not.toContain(photo);
  });

  it('reports no capability for a provider without vision and never calls a model', async () => {
    const converse = vi.fn(async () => '{}');
    const client: BedrockClientLike = { converse, service: { name: 'Stub AI' } };
    const res = await observe(client, photoBody({ mimeType: 'image/jpeg', data: jpeg() }));
    expect(JSON.parse(res.body)).toEqual({ available: false, observations: [] });

    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const status = await handler({
      requestContext: { http: { method: 'GET', path: '/prod/ai-service' } },
    });
    expect(JSON.parse(status.body)).toEqual({ name: 'Stub AI', seesPhotos: false });
    expect(converse).not.toHaveBeenCalled();
  });

  it('gives up on a slow vision call and aborts it', async () => {
    let signal: AbortSignal | undefined;
    const adapter = new BedrockStoryModelAdapter({
      client: {
        converse: async () => '{}',
        vision: {
          describePhoto: (input) => {
            signal = input.signal;
            return new Promise(() => {});
          },
        },
      },
    });
    await expect(
      adapter.observePhoto({
        objectName: 'Old Camera',
        image: { mimeType: 'image/jpeg', base64: jpeg() },
        timeoutMs: 15,
      })
    ).rejects.toThrow(/timed out/);
    expect(signal?.aborted).toBe(true);
  });

  it('limits photo calls per client more tightly than other calls', async () => {
    const { client, describePhoto } = visionClient(async () => visionJson());
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await observe(
        client,
        photoBody({ mimeType: 'image/jpeg', data: jpeg() }),
        '203.0.113.77'
      );
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 6)).toEqual(Array(6).fill(200));
    expect(codes.slice(6)).toEqual([429, 429]);
    expect(describePhoto).toHaveBeenCalledTimes(6);
  });

  it('is declared in the SAM template', () => {
    const template = readFileSync('backend/template.yaml', 'utf8');
    expect(template).toContain('Path: /photos/observe');
    expect(template).toContain('Path: /ai-service');
    expect(template).toContain('BAILIAN_VISION_MODEL_ID: !Ref BailianVisionModelId');
  });
});

describe('Qwen vision request', () => {
  const ok = () =>
    vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: visionJson() } }] }))
    );

  it('sends the photo as a data URI to the separately configured vision model', async () => {
    const fetchImpl = ok();
    const client = createBailianClient({ apiKey: 'test-key', fetchImpl: fetchImpl as typeof fetch });
    await client.vision?.describePhoto({
      modelId: 'us.amazon.nova-pro-v1:0',
      systemPrompt: 'Describe as JSON.',
      userText: 'Look.',
      image: { mimeType: 'image/jpeg', base64: 'AAAA' },
      maxTokens: 300,
      signal: new AbortController().signal,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: 'qwen3-vl-plus',
      response_format: { type: 'json_object' },
      enable_thinking: false,
      max_tokens: 300,
    });
    expect(body.messages[1].content[0]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/jpeg;base64,AAAA' },
      max_pixels: 1_048_576,
    });
  });

  it('has no vision capability without a key or when turned off', () => {
    expect(createBailianClient({ apiKey: '' }).vision).toBeUndefined();
    expect(createBailianClient({ apiKey: 'k', visionModelId: 'off' }).vision).toBeUndefined();
  });
});

describe('Telling the user who receives their words and photo', () => {
  const serviceOf = async (client: BedrockClientLike) => {
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'GET', path: '/ai-service' } },
    });
    return parseAiServiceInfo(JSON.parse(res.body));
  };

  it('names Qwen and its Beijing servers', async () => {
    const service = await serviceOf(createBailianClient({ apiKey: 'k' }));
    expect(describeAiService(service)).toBe(
      'Alibaba Cloud Qwen, an external AI service on servers in mainland China (Beijing)'
    );
    expect(service?.seesPhotos).toBe(true);
  });

  it('uses one endpoint for typed words and photos, so one notice covers both', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [] })));
    const client = createBailianClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch });
    await client.converse({
      modelId: '',
      system: [{ text: 's' }],
      messages: [{ role: 'user', content: [{ text: 'hi' }] }],
      inferenceConfig: { maxTokens: 1, temperature: 0 },
    });
    await client.vision?.describePhoto({
      modelId: '',
      systemPrompt: 's',
      userText: 'u',
      image: { mimeType: 'image/jpeg', base64: 'AAAA' },
      maxTokens: 1,
      signal: new AbortController().signal,
    });
    const urls = (fetchImpl.mock.calls as unknown as Array<[string]>).map(([url]) => url);
    expect(urls).toHaveLength(2);
    expect(new Set(urls).size).toBe(1);
  });

  it('claims no location it cannot be sure of', async () => {
    const location = (baseUrl: string) =>
      createBailianClient({ apiKey: 'k', baseUrl }).service?.location;
    expect(location('https://llm-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')).toBe(
      'mainland China (Beijing)'
    );
    expect(location('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')).toBeUndefined();
    expect(describeAiService(null)).toBe('an external AI service');
    expect(await serviceOf({ converse: async () => '{}' })).toBeNull();
  });
});

describe('Local simulation openings', () => {
  it('claim nothing about the condition or history of an object nobody has looked at', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    for (const object of SAMPLE_OBJECTS) {
      const { data } = await engine.getOpeningGreeting(object);
      const statements = data.reply.split('\n\n').slice(0, -1).join(' ');
      expect(statements, object.name).not.toMatch(
        /strap|scratch|creas|worn thin|stiff|faded|dust|corner|split|fold|drawer|closet|shelf|cupboard|stoneware|moving box|miles|same routine|in a while|long time/i
      );
    }
  });
});

describe('What a photo detail may claim', () => {
  it('keeps visible descriptions, including quoted text with a year or a name', () => {
    for (const detail of [
      'Small dent beside the shutter button',
      'Cracked brown leather on the strap',
      'Engraving on the base reads "1962"',
      'Faded ink reads "Dear Margaret"',
    ]) {
      expect(sanitizePhotoDetail(detail), detail).toBe(detail);
    }
  });

  it('drops causes, age, ownership, places, people, guesses and private data', () => {
    for (const detail of [
      'Scratches from years of travel',
      'Dent caused by a fall',
      'Vintage camera from the 1960s',
      'Made around 1962',
      'Strap that belonged to a photographer',
      'Sticker bought in Portland',
      "Initials of the owner's father",
      'A woman holding the camera',
      'Possibly a coffee stain',
      'Mark that looks like rust',
      'Label reads "jane@example.com"',
      'Tag reads "+1 415 555 0100"',
      'Envelope reads "12 Oak Street"',
      'ok',
      42,
    ]) {
      expect(sanitizePhotoDetail(detail), String(detail)).toBeNull();
    }
  });

  it('drops anything the model is not certain of and caps the list', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      detail: `Scratch number ${i} on the lens`,
      certain: true,
    }));
    expect(validatePhotoVisionOutput(visionJson(...many))).toHaveLength(4);
    expect(
      validatePhotoVisionOutput(
        visionJson({ detail: 'Brass ring', certain: 'yes' }, { detail: 'Brass ring' }, 'Brass ring')
      )
    ).toEqual([]);
  });

  it('accepts questions about a detail', () => {
    const base: PhotoObservation = {
      id: 'photo-3',
      detail: 'Engraving on the base reads "1962"',
      status: 'seen',
    };
    for (const reply of [
      "There's a dent by my shutter. How did I get it?",
      "I can see a dent by my shutter. I can't tell when it happened. Do you know?",
      "I can see '1962' on my base. What is it?",
    ]) {
      expect(validateInterviewReply(replyJson(reply), '', 'Old Camera', [DENT, base]), reply).not.toBeNull();
    }
  });

  it('rejects replies that turn a detail into history', () => {
    for (const reply of [
      'This dent by my shutter is from a fall. Do you remember it?',
      "There's a dent by my shutter. That happened after years on the road. Where did we go?",
      "There's a dent by my shutter. Did your uncle dent it?",
      "There's a dent by my shutter. Was that in 1974?",
      "There's a dent by my shutter from nineteen sixty. Right?",
      "There's a dent by my shutter. Paris is a city I remember so clearly. Do you?",
      "There's a dent by my shutter, and Margaret knows it. Who is she?",
      'I remember getting this dent. Do you?',
    ]) {
      expect(validateInterviewReply(replyJson(reply), '', 'Old Camera', [DENT]), reply).toBeNull();
    }
  });

  it('lets the object repeat a cause once the owner has given it', () => {
    const reply = 'So my dent is from when your dad dropped me in Oregon. What did he say?';
    const said = 'My dad dropped you in Oregon.';
    expect(validateInterviewReply(replyJson(reply), said, 'Old Camera', [DENT])).not.toBeNull();
  });
});

describe('Photo details in prompts', () => {
  it('leaves the prompt unchanged when the photo was not analysed', () => {
    expect(buildObjectCharacterSystemPrompt({ object: camera })).not.toContain('Photo Details');
  });

  it('never includes dismissed details', () => {
    const prompt = buildObjectCharacterSystemPrompt({
      object: { ...camera, photoObservations: [DENT, SCRATCH] },
    });
    expect(prompt).toContain(DENT.detail);
    expect(prompt).not.toContain(SCRATCH.detail);
  });

  it('strips dismissed details server-side, and all details from story routes', async () => {
    const prompts: string[] = [];
    const client: BedrockClientLike = {
      async converse(input) {
        prompts.push(JSON.stringify(input));
        return '{}';
      },
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = createLambdaHandler({ getClient: async () => client, enableRateLimit: false });
    const object = { name: 'Old Camera', photoObservations: [DENT, SCRATCH] };
    const messages = [{ id: 'm1', sender: 'person', text: 'I found you in a shop.' }];
    const call = async (path: string, body: unknown) => {
      prompts.length = 0;
      await handler({
        requestContext: { http: { method: 'POST', path } },
        body: JSON.stringify(body),
      });
      expect(prompts.length, path).toBeGreaterThan(0);
      return prompts.join('\n');
    };

    for (const [path, body] of [
      ['/opening', { object }],
      ['/reply', { object, messages }],
    ] as const) {
      const sent = await call(path, body);
      expect(sent, path).toContain(DENT.detail);
      expect(sent, path).not.toContain(SCRATCH.detail);
    }
    const memoryRecord = {
      directStatements: [{ messageId: 'm1', text: 'I found you in a shop.' }],
      verificationNotes: { droppedUnverified: [DENT.detail], demotedToUncertain: [] },
    };
    for (const [path, body] of [
      ['/story/extract', { object, messages }],
      ['/story/synthesize', { object, memoryRecord }],
    ] as const) {
      expect(await call(path, body), path).not.toContain(DENT.detail);
    }
  });

  it('opens without the photo when the photo led the model to invent history', async () => {
    const replies = [
      replyJson('This dent by my shutter is from a fall in Paris. Remember?'),
      replyJson('Well, here I am again. Where did you find me?'),
    ];
    const sent: string[] = [];
    const adapter = new BedrockStoryModelAdapter({
      client: {
        async converse(input) {
          sent.push(JSON.stringify(input));
          return replies[sent.length - 1];
        },
      },
    });
    const opening = await adapter.generateOpening({ ...camera, photoObservations: [DENT] });
    expect(opening.reply).toContain('Where did you find me?');
    expect(sent[0]).toContain(DENT.detail);
    expect(sent[1]).not.toContain('Photo Details');
  });
});

describe('Dismissing a detail', () => {
  const msg = (id: string, sender: 'object' | 'person', text: string): ConversationMessage => ({
    id,
    sender,
    text,
    timestamp: '2027-01-01T00:00:00.000Z',
  });

  it('withdraws an unanswered question about it', () => {
    const messages = [msg('m1', 'object', "There's a dent by my shutter. How did I get it?")];
    const next = withdrawDismissedDetail(messages, DENT, [], 'Old Camera');
    expect(next[0].text).toBe(WITHDRAWN_QUESTION);
  });

  it('withdraws earlier mentions but keeps owner words and other details', () => {
    const scratch: PhotoObservation = { ...SCRATCH, status: 'seen' };
    const messages = [
      msg('m1', 'object', "There's a dent by my shutter. How did I get it?"),
      msg('m2', 'person', "That isn't a dent, it's a reflection."),
      msg('m3', 'object', 'What about the scratch on my front plate?'),
      msg('m4', 'person', 'I dropped you.'),
    ];
    const next = withdrawDismissedDetail(messages, DENT, [scratch], 'Old Camera');
    expect(next.map((m) => m.text)).toEqual([
      WITHDRAWN_MESSAGE,
      messages[1].text,
      messages[2].text,
      messages[3].text,
    ]);
  });
});

describe('Photo details and the owner’s words', () => {
  const messages: ConversationMessage[] = [
    {
      id: 'm1',
      sender: 'object',
      text: "There's a dent by my shutter. How did I get it?",
      timestamp: '',
    },
    { id: 'm2', sender: 'person', text: 'My sister gave you to me in Dublin.', timestamp: '' },
  ];

  it('never accepts a photo detail as a user statement', () => {
    const fact = (sourceMessageId: string) => ({
      value: 'dent beside the shutter button',
      sourceMessageId,
      excerpt: 'dent by my shutter',
      confidence: 'confirmed',
    });
    const record = validateConfirmedMemoryRecord(
      {
        directStatements: [
          { messageId: 'm1', text: "There's a dent by my shutter." },
          { messageId: 'm2', text: "There's a dent by my shutter." },
          { messageId: 'm2', text: 'My sister gave you to me in Dublin.' },
        ],
        confirmedEvents: [fact('m1'), fact('m2'), fact('photo-1')],
      },
      buildUserMessageEvidence(messages)
    );
    expect(record?.directStatements).toEqual([
      { messageId: 'm2', text: 'My sister gave you to me in Dublin.' },
    ]);
    expect(record?.confirmedEvents).toEqual([]);
    expect(record?.uncertainDetails).toEqual([]);
  });

  it('spots a photo detail written into the prose as if the owner had said it', () => {
    const record = validateConfirmedMemoryRecord(
      { directStatements: [{ messageId: 'm2', text: 'My sister gave you to me in Dublin.' }] },
      buildUserMessageEvidence(messages)
    )!;
    const story = {
      title: 'The Old Camera & Dublin',
      introduction: 'An old camera.',
      body: 'My sister gave me this old camera in Dublin, dent by the shutter and all.',
    };
    // The existing verifier alone tolerates it, which is why the extra check exists.
    expect(verifyStoryAgainstRecord(story, record, 'Old Camera').passed).toBe(true);
    expect(findPhotoDetailInStoryText(story, record, [DENT], 'Old Camera')).toEqual(DENT);
    const clean = { ...story, body: 'My sister gave me this old camera in Dublin.' };
    expect(findPhotoDetailInStoryText(clean, record, [DENT], 'Old Camera')).toBeNull();
  });
});

describe('Interview engine with photos', () => {
  const photo = { mimeType: 'image/jpeg' as const, data: jpeg() };

  function engineWith(
    routes: Record<string, (body: Record<string, unknown>) => unknown>,
    options: { photoTimeoutMs?: number } = {}
  ) {
    const calls: Array<{ path: string; body: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const body = typeof init?.body === 'string' ? init.body : '';
      calls.push({ path, body });
      const route = routes[path];
      if (!route) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(await route(body ? JSON.parse(body) : {})));
    });
    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      simulatorDelayMs: 0,
      preparePhoto: async () => photo,
      ...options,
    });
    return { engine, calls };
  }

  it('never looks, or claims to, in local simulation mode', async () => {
    const preparePhoto = vi.fn(async () => photo);
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0, preparePhoto });
    expect(await engine.getAiService()).toBeNull();
    expect(await engine.observePhoto(camera)).toBeUndefined();
    expect(preparePhoto).not.toHaveBeenCalled();
    const story = await engine.synthesizeStory({
      object: camera,
      messages: [{ id: 'm1', sender: 'person', text: 'My dad gave you to me.', timestamp: '' }],
    });
    expect(story.data).not.toHaveProperty('photoObservations');
  });

  it('calls the global fetch unbound, as browsers require', async () => {
    const strictFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response(replyJson('Hello. Where did you find me?')));
    });
    vi.stubGlobal('fetch', strictFetch);
    try {
      const engine = new ResilientStoryEngine({ apiBaseUrl: 'https://api.example.test' });
      expect((await engine.getOpeningGreeting(camera)).activeMode).toBe('live-llm');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not send the placeholder image of an object without a photo', async () => {
    const { engine, calls } = engineWith({});
    const custom: KeepsakeObject = { ...camera, isCustom: true, isUploadedImage: false };
    expect(await engine.observePhoto(custom)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it.each([
    ['an older backend without the route', {}],
    ['a malformed answer', { '/photos/observe': () => ({ available: true, observations: 'dent' }) }],
    ['a provider without vision', { '/photos/observe': () => ({ available: false, observations: [] }) }],
    ['a slow answer', { '/photos/observe': () => new Promise(() => {}) }],
  ])('continues as before with %s', async (_name, routes) => {
    const { engine, calls } = engineWith(
      { ...routes, '/opening': () => JSON.parse(replyJson('Hello. Where did you find me?')) },
      { photoTimeoutMs: 30 }
    );
    expect(await engine.observePhoto(camera)).toBeUndefined();
    const opening = await engine.getOpeningGreeting(camera);
    expect(opening.activeMode).toBe('live-llm');
    expect(opening.fallbackNotice).toBeUndefined();
    expect(calls.at(-1)?.body).not.toContain('photoObservations');
  });

  it('keeps dismissed details out of every request and out of the story', async () => {
    const statement = 'My sister gave you to me in Dublin.';
    const { engine, calls } = engineWith({
      '/opening': () => JSON.parse(replyJson("There's a dent by my shutter. How did I get it?")),
      '/reply': () => JSON.parse(replyJson('Dublin, then. What happened next?')),
      '/story/extract': () => ({ directStatements: [{ messageId: 'm2', text: statement }] }),
      '/story/synthesize': () => ({
        title: 'The Old Camera',
        introduction: 'An old camera.',
        body: 'My sister gave me this old camera in Dublin.',
      }),
    });
    const object = { ...camera, photoObservations: [DENT, SCRATCH] };
    const messages: ConversationMessage[] = [
      { id: 'm2', sender: 'person', text: statement, timestamp: '' },
    ];
    await engine.getOpeningGreeting(object);
    await engine.generateNextReply({ object, messages });
    const story = await engine.synthesizeStory({ object, messages });

    expect(calls.map((c) => c.path)).toEqual([
      '/opening',
      '/reply',
      '/story/extract',
      '/story/synthesize',
    ]);
    for (const call of calls) expect(call.body, call.path).not.toContain(SCRATCH.detail);
    for (const call of calls.slice(0, 2)) expect(call.body, call.path).toContain(DENT.detail);
    for (const call of calls.slice(2)) expect(call.body, call.path).not.toContain(DENT.detail);

    expect(story.activeMode).toBe('live-llm');
    expect(story.data.photoObservations).toEqual([DENT]);
    expect(story.data.body).not.toMatch(/dent|scratch/i);
  });

  it('falls back to the owner’s words when a story slips a photo detail into the prose', async () => {
    const statement = 'My sister gave you to me in Dublin.';
    const { engine } = engineWith({
      '/story/extract': () => ({ directStatements: [{ messageId: 'm2', text: statement }] }),
      '/story/synthesize': () => ({
        title: 'The Old Camera',
        introduction: 'An old camera.',
        body: 'My sister gave me this old camera in Dublin, dent by the shutter and all.',
      }),
    });
    const story = await engine.synthesizeStory({
      object: { ...camera, photoObservations: [DENT] },
      messages: [{ id: 'm2', sender: 'person', text: statement, timestamp: '' }],
    });
    expect(story.activeMode).toBe('fallback-simulation');
    expect(story.data.body).not.toMatch(/dent/i);
    expect(story.data.photoObservations).toEqual([DENT]);
  });
});

describe('Saving photo details', () => {
  it('stores usable details only', async () => {
    const putStory = vi.fn(async (_item: { story: Record<string, unknown> }) => {});
    const handler = createLambdaHandler({
      enableRateLimit: false,
      getStorage: async () => ({ stories: { putStory }, photos: {} }) as never,
    });
    const res = await handler({
      requestContext: { http: { method: 'POST', path: '/stories/save' } },
      body: JSON.stringify({
        clientId: 'client-1234567890abcdef',
        story: {
          id: 'story-1',
          objectName: 'Old Camera',
          title: 'The Old Camera',
          body: 'My sister gave me this old camera.',
          photoObservations: [DENT, SCRATCH, { id: 'x', detail: 'A gift from 1962', status: 'seen' }],
        },
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(putStory.mock.calls[0][0].story.photoObservations).toEqual([DENT]);
  });
});
