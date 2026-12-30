import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLambdaHandler,
  type LambdaContextLike,
} from '../backend/src/handler';
import {
  BedrockStoryModelAdapter,
  DEFAULT_BEDROCK_MODEL_ID,
  type BedrockClientLike,
} from '../backend/src/bedrockAdapter';
import {
  DynamoStoryStore,
  S3PhotoStore,
  type CloudStorage,
  type StoredStoryItem,
} from '../backend/src/storage';
import {
  MAX_BODY_BYTES,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES,
  parseAndCheckBodySize,
  validateReplyRequest,
} from '../backend/src/validation';
import { buildConversationMemoryState } from '../src/services/memoryExtractor';
import { BackendStoryAdapter, fitMessagesForBackend } from '../src/services/aiEngine';
import {
  CloudStorySync,
  imageDataSignature,
  mergeRemoteStories,
} from '../src/services/cloudSync';
import {
  deleteStoryFromCollection,
  loadDeletionTombstones,
  loadSavedStories,
  mergeStorySyncMetadata,
  upsertStoryInCollection,
} from '../src/services/storage';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';

const VALID_CLIENT_ID = 'client-1234567890-abcdef';
const KEY_A = `photos/${VALID_CLIENT_ID}/11111111-2222-3333-4444-555555555555.png`;
const KEY_B = `photos/${VALID_CLIENT_ID}/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png`;

const BASE_STORY: KeepsakeStory = {
  id: 'story-p1-1',
  objectId: 'old-camera',
  objectName: 'Old Film Camera',
  imageUrl: '/images/objects/old-camera.jpg',
  title: 'The Old Film Camera & California',
  introduction: 'An old film camera. Tied to California.',
  body: 'My dad gave this old film camera to me when I graduated from college.',
  people: ['My dad'],
  places: ['California'],
  createdAt: '2026-12-24T10:00:00.000Z',
  updatedAt: '2026-12-24T10:05:00.000Z',
  conversation: [
    {
      id: 'u1',
      sender: 'person',
      text: 'My dad gave you to me when I graduated from college.',
      timestamp: '2026-12-24T10:00:00.000Z',
    },
  ],
  engineMode: 'contextual-simulation',
  hasManualEdits: false,
};

function postEvent(path: string, body: unknown) {
  return {
    rawPath: path,
    body: JSON.stringify(body),
    requestContext: { http: { method: 'POST', path, sourceIp: '203.0.113.9' } },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('P1-1 · Cross-region inference IAM & model ID consistency', () => {
  it('SAM template grants cross-region target foundation models and never double-prefixes full ARNs', () => {
    const yaml = readFileSync(join(process.cwd(), 'backend/template.yaml'), 'utf8');
    expect(yaml).toContain('BedrockFoundationModelId:');
    expect(yaml).toContain('arn:aws:bedrock:*::foundation-model/${BedrockFoundationModelId}');
    expect(yaml).toContain('arn:aws:bedrock:${AWS::Region}:${AWS::AccountId}:inference-profile/${BedrockModelId}');
    expect(yaml).toContain('BedrockModelIdIsArn');
    expect(yaml).not.toContain('arn:aws:bedrock:${AWS::Region}::foundation-model/*');
  });

  it('adapter default model ID matches SAM inference profile ID', async () => {
    const original = process.env.BEDROCK_MODEL_ID;
    delete process.env.BEDROCK_MODEL_ID;
    try {
      let seenModelId = '';
      const client: BedrockClientLike = {
        async converse(input) {
          seenModelId = input.modelId;
          return JSON.stringify({
            reply: 'Tell me where we met.',
            detected_entities: { people: [], places: [], events: [] },
            emotional_tone: 'warm',
            suggested_follow_up: true,
          });
        },
      };
      const adapter = new BedrockStoryModelAdapter({ client });
      await adapter.generateOpening({ id: 'mug', name: 'Mug', subtitle: '', archetype: 'mug', imageUrl: '', editorialCaption: '' });
      expect(seenModelId).toBe(DEFAULT_BEDROCK_MODEL_ID);
      expect(seenModelId).toBe('us.anthropic.claude-3-5-sonnet-20241022-v2:0');
    } finally {
      if (original === undefined) delete process.env.BEDROCK_MODEL_ID;
      else process.env.BEDROCK_MODEL_ID = original;
    }
  });
});

describe('P1-2 · Bundled AWS SDK and S3 presigned checksum compatibility', () => {
  it('backend build script bundles @aws-sdk packages instead of externalizing them', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'backend/package.json'), 'utf8'));
    expect(pkg.scripts.build).not.toContain('--external:@aws-sdk/*');
    expect(pkg.scripts['dev:api']).not.toContain('--external:@aws-sdk/*');
  });

  it('S3PhotoStore presigned PUT URLs carry no empty-body CRC32 params and still sign ContentLength', async () => {
    const savedAccessKey = process.env.AWS_ACCESS_KEY_ID;
    const savedSecret = process.env.AWS_SECRET_ACCESS_KEY;
    const savedMetadata = process.env.AWS_EC2_METADATA_DISABLED;
    process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    process.env.AWS_EC2_METADATA_DISABLED = 'true';
    try {
      const store = new S3PhotoStore('keepsake-test-bucket', 'us-east-1');
      const res = await store.createUploadUrl(VALID_CLIENT_ID, 'image/png', 4096);
      const url = new URL(res.uploadUrl);
      expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);
      expect(url.searchParams.has('x-amz-sdk-checksum-algorithm')).toBe(false);
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    } finally {
      if (savedAccessKey === undefined) delete process.env.AWS_ACCESS_KEY_ID;
      else process.env.AWS_ACCESS_KEY_ID = savedAccessKey;
      if (savedSecret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
      else process.env.AWS_SECRET_ACCESS_KEY = savedSecret;
      if (savedMetadata === undefined) delete process.env.AWS_EC2_METADATA_DISABLED;
      else process.env.AWS_EC2_METADATA_DISABLED = savedMetadata;
    }
  });

  it('DynamoStoryStore follows LastEvaluatedKey pagination beyond 200 items and writes TTL expiresAt', async () => {
    const sentCommands: Array<Record<string, unknown>> = [];
    const allItems: StoredStoryItem[] = Array.from({ length: 230 }, (_, i) => ({
      clientId: VALID_CLIENT_ID,
      storyId: `story-${i}`,
      story: { id: `story-${i}` },
      updatedAt: `2026-12-24T10:${String(i % 60).padStart(2, '0')}:00.000Z`,
    }));

    const fakeDocClient = {
      async send(command: unknown) {
        const cmd = command as Record<string, unknown> & {
          input?: Record<string, unknown>;
        };
        const input = cmd.input ?? {};
        sentCommands.push(input);
        if ('Key' in input) {
          return { Item: allItems[0] as unknown as Record<string, unknown> };
        }
        if (input.ExclusiveStartKey) {
          return { Items: allItems.slice(100).map((i) => ({ ...i })) };
        }
        return {
          Items: allItems.slice(0, 100).map((i) => ({ ...i })),
          LastEvaluatedKey: { clientId: VALID_CLIENT_ID, storyId: 'story-99' },
        };
      },
    };

    const store = new DynamoStoryStore('keepsake-test-table', 'us-east-1', {
      documentClient: fakeDocClient,
    });
    const listed = await store.listStories(VALID_CLIENT_ID);
    expect(listed).toHaveLength(230);
    const queries = sentCommands.filter((c) => 'KeyConditionExpression' in c);
    expect(queries).toHaveLength(2);
    expect(queries[0].Limit).toBeUndefined();
    expect(queries[1].ExclusiveStartKey).toEqual({ clientId: VALID_CLIENT_ID, storyId: 'story-99' });

    sentCommands.length = 0;
    await store.putStory(allItems[0]);
    const putInput = sentCommands[0] as { Item: { expiresAt?: number } };
    expect(putInput.Item.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000) + 170 * 86400);
  });
});

describe('P1-3 · Request size/message budget, last-turn validation and timeout/abort budgets', () => {
  it('max-count max-length messages fit inside 64KB and /reply requires ending with user message', () => {
    const messages: ConversationMessage[] = Array.from({ length: MAX_MESSAGES }, (_, i) => ({
      id: `m-${i}-${'x'.repeat(20)}`,
      sender: i % 2 === 0 ? 'object' : 'person',
      text: 'a'.repeat(MAX_MESSAGE_CHARS),
      timestamp: '2026-12-24T10:00:00.000Z',
    }));
    // Ensure alternating ending with person (even length -> last odd index is person).
    const body = {
      object: { id: 'cam', name: 'Old Camera', archetype: 'camera' },
      messages,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
    expect(bytes).toBeLessThan(MAX_BODY_BYTES);
    expect(() => validateReplyRequest(parseAndCheckBodySize(JSON.stringify(body)))).not.toThrow();

    const badTail = {
      ...body,
      messages: [...messages.slice(0, -1), { ...messages[0], id: 'tail-object' }],
    };
    expect(() => validateReplyRequest(badTail)).toThrow(/end with a user message/i);

    expect(() => validateReplyRequest({ ...body, messages: [...messages, messages[1]] })).toThrow(
      new RegExp(`${MAX_MESSAGES}`)
    );
  });

  it('frontend BackendStoryAdapter sends bounded sliding window and uses 26s reply / 28s story timeouts', async () => {
    const validExtract = {
      confirmedPeople: [
        { value: 'My dad', sourceMessageId: 'm49', excerpt: 'My dad gave me this camera when I graduated from college.', confidence: 'confirmed' },
      ],
      confirmedRelationships: [],
      confirmedLocations: [],
      confirmedEvents: [],
      confirmedDates: [],
      directStatements: [{ messageId: 'm49', text: 'My dad gave me this camera when I graduated from college.' }],
      uncertainDetails: [],
      userCorrections: [],
    };
    const validSynth = {
      title: 'The Old Film Camera',
      introduction: 'An old film camera remembered with my dad.',
      body: 'My dad gave me this old film camera when I graduated from college.',
      people: ['My dad'],
      places: [],
    };
    const memoryRecordForSynth = {
      confirmedPeople: [
        { value: 'My dad', sourceMessageId: 'u1', excerpt: 'My dad gave you to me', confidence: 'confirmed' },
      ],
      confirmedRelationships: [
        { value: 'My dad', sourceMessageId: 'u1', excerpt: 'My dad gave you to me', confidence: 'confirmed' },
      ],
      confirmedLocations: [],
      confirmedEvents: [
        { value: 'Graduated from college', sourceMessageId: 'u1', excerpt: 'graduated from college', confidence: 'confirmed' },
      ],
      confirmedDates: [],
      directStatements: [{ messageId: 'u1', text: 'My dad gave you to me when I graduated from college.' }],
      uncertainDetails: [],
      userCorrections: [],
    };

    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (typeof ms === 'number' && ms > 1000) delays.push(ms);
      return (realSetTimeout as (...a: unknown[]) => unknown)(fn, ms, ...args) as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/reply')) {
        return new Response(
          JSON.stringify({
            reply: 'Tell me more about your dad and the camera.',
            detected_entities: { people: [], places: [], events: [] },
            emotional_tone: 'warm',
            suggested_follow_up: true,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/story/extract')) {
        return new Response(JSON.stringify(validExtract), { status: 200 });
      }
      return new Response(JSON.stringify(validSynth), { status: 200 });
    }) as unknown as typeof fetch;

    const adapter = new BackendStoryAdapter({ apiBaseUrl: 'https://api.test', fetchImpl });
    const history: ConversationMessage[] = Array.from({ length: 50 }, (_, i) => ({
      id: `m${i}`,
      sender: i % 2 === 0 ? 'object' : 'person',
      text: i === 49 ? 'My dad gave me this camera when I graduated from college.' : `Turn ${i}`,
      timestamp: '2026-12-24T10:00:00.000Z',
    }));
    // Make last message a user message for /reply contract.
    history[49] = { ...history[49], sender: 'person', text: 'My dad gave me this camera when I graduated from college.' };

    await adapter.requestReply({ object: BASE_STORY_OBJECT, messages: history, memoryState: buildConversationMemoryState(history) });
    await adapter.requestFactExtraction({ object: BASE_STORY_OBJECT, messages: history });
    await adapter.requestStorySynthesis({ object: BASE_STORY_OBJECT, messages: history, memoryRecord: memoryRecordForSynth });

    expect(delays).toEqual([26_000, 28_000, 28_000]);
    expect(fitMessagesForBackend(history)).toHaveLength(30);
    const mockCalls = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls;
    const replyPayload = JSON.parse(String(mockCalls[0][1].body));
    expect(replyPayload.messages).toHaveLength(30);
    expect(replyPayload.messages[replyPayload.messages.length - 1].sender).toBe('person');
  });

  it('Stage B passes AbortSignal to Bedrock and skips corrective retry when Lambda remaining time < 8s', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const badDraft = JSON.stringify({
      title: 'The Camera in Paris',
      introduction: 'A camera taken to Paris in 1998.',
      body: 'We flew to Paris in 1998 and cried with joy.',
      people: [],
      places: ['Paris'],
    });
    const record = {
      confirmedPeople: [],
      confirmedRelationships: [],
      confirmedLocations: [],
      confirmedEvents: [],
      confirmedDates: [],
      directStatements: [{ messageId: 'u1', text: 'I got this camera from a market.' }],
      uncertainDetails: [],
      userCorrections: [],
    };
    const obj = { id: 'cam', name: 'Camera', subtitle: '', archetype: 'camera' as const, imageUrl: '', editorialCaption: '' };

    const seenSignals: Array<AbortSignal | undefined> = [];
    let calls = 0;
    const lowBudgetClient: BedrockClientLike = {
      async converse(_input, opts) {
        calls += 1;
        seenSignals.push(opts?.signal);
        return badDraft;
      },
    };
    const controller = new AbortController();
    const lowBudgetAdapter = new BedrockStoryModelAdapter({ client: lowBudgetClient });
    await expect(
      lowBudgetAdapter.synthesizeStory(
        { object: obj, memoryRecord: record },
        { signal: controller.signal, getRemainingTimeMs: () => 5_000 }
      )
    ).rejects.toThrow(/did not pass evidence verification/);
    expect(calls).toBe(1);
    expect(seenSignals[0]).toBe(controller.signal);

    // Handler passes context remaining time through to adapter retry budget.
    let handlerCalls = 0;
    const handler = createLambdaHandler({
      enableRateLimit: false,
      getClient: async () => ({
        async converse() {
          handlerCalls += 1;
          return badDraft;
        },
      }),
    });
    const ctx: LambdaContextLike = { getRemainingTimeInMillis: () => 6_000 };
    const res = await handler(
      postEvent('/story/synthesize', { object: obj, memoryRecord: record }),
      ctx
    );
    expect(handlerCalls).toBe(1);
    expect(res.statusCode).toBe(502);
  });

  it('aborts Bedrock via AbortSignal and returns 504 when Lambda deadline timer fires', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    const handle = createLambdaHandler({
      enableRateLimit: false,
      getClient: async () => ({
        converse(_input, opts) {
          return new Promise<string>((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        },
      }),
    });
    const promise = handle(
      postEvent('/reply', {
        object: { id: 'cam', name: 'Camera', archetype: 'camera' },
        messages: [{ id: 'u1', sender: 'person', text: 'Ohio.', timestamp: '2026-01-01' }],
      }),
      { getRemainingTimeInMillis: () => 5_000 }
    );
    await vi.advanceTimersByTimeAsync(3_500);
    const res = await promise;
    expect(res.statusCode).toBe(504);
    expect(JSON.parse(res.body).error).toMatch(/timed out/i);
  });
});

const BASE_STORY_OBJECT = {
  id: 'old-camera',
  name: 'Old Film Camera',
  subtitle: '',
  archetype: 'camera' as const,
  imageUrl: '/images/objects/old-camera.jpg',
  editorialCaption: '',
};

describe('P1-4 · CloudFormation retention, S3 orphan cleanup and storage pagination contracts', () => {
  it('SAM template sets Retain policies, DynamoDB PITR/TTL, S3 multipart lifecycle and delete permissions', () => {
    const yaml = readFileSync(join(process.cwd(), 'backend/template.yaml'), 'utf8');
    const retainCount = (yaml.match(/DeletionPolicy: Retain/g) ?? []).length;
    expect(retainCount).toBe(2);
    const replaceRetainCount = (yaml.match(/UpdateReplacePolicy: Retain/g) ?? []).length;
    expect(replaceRetainCount).toBe(2);
    expect(yaml).toContain('PointInTimeRecoveryEnabled: true');
    expect(yaml).toContain('AttributeName: expiresAt');
    expect(yaml).toContain('DaysAfterInitiation: 7');
    expect(yaml).toContain('- s3:DeleteObject');
    expect(yaml).toContain('- dynamodb:GetItem');
  });

  function makeCleanupStorage() {
    const items = new Map<string, StoredStoryItem>();
    const deletedS3Keys: string[] = [];
    let failPhotoDelete = false;

    const storage: CloudStorage = {
      stories: {
        async putStory(item) {
          items.set(`${item.clientId}::${item.storyId}`, item);
        },
        async getStory(clientId, storyId) {
          return items.get(`${clientId}::${storyId}`) ?? null;
        },
        async listStories(clientId) {
          return Array.from(items.values()).filter((i) => i.clientId === clientId);
        },
        async deleteStory(clientId, storyId) {
          items.delete(`${clientId}::${storyId}`);
        },
      },
      photos: {
        async createUploadUrl() {
          return { uploadUrl: 'https://s3.test/put', objectKey: KEY_A, expiresInSeconds: 300 };
        },
        async createReadUrl(key) {
          return `https://s3.test/${key}?get=1`;
        },
        async deleteObject(key) {
          if (failPhotoDelete) throw new Error('S3 outage');
          deletedS3Keys.push(key);
        },
      },
    };
    return {
      storage,
      items,
      deletedS3Keys,
      setFailPhotoDelete: (v: boolean) => {
        failPhotoDelete = v;
      },
    };
  }

  it('deletes S3 photo on story delete and cleans replaced photos on overwrite (without failing on S3 errors)', async () => {
    const { storage, items, deletedS3Keys, setFailPhotoDelete } = makeCleanupStorage();
    const handler = createLambdaHandler({ getStorage: async () => storage, enableRateLimit: false });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const save1 = await handler(
      postEvent('/stories/save', {
        clientId: VALID_CLIENT_ID,
        story: { ...BASE_STORY, imageUrl: '', cloudImageKey: KEY_A },
      })
    );
    expect(save1.statusCode).toBe(200);

    // Overwrite with a different photo -> old S3 key removed.
    const save2 = await handler(
      postEvent('/stories/save', {
        clientId: VALID_CLIENT_ID,
        story: { ...BASE_STORY, imageUrl: '', cloudImageKey: KEY_B },
      })
    );
    expect(save2.statusCode).toBe(200);
    expect(deletedS3Keys).toEqual([KEY_A]);

    // Switching back to bundled sample photo removes cloudImageKey and cleans old S3 photo.
    const save3 = await handler(
      postEvent('/stories/save', {
        clientId: VALID_CLIENT_ID,
        story: { ...BASE_STORY, imageUrl: '/images/objects/old-camera.jpg' },
      })
    );
    expect(save3.statusCode).toBe(200);
    expect(deletedS3Keys).toEqual([KEY_A, KEY_B]);

    // Save photo again, then delete with failing S3 delete -> DynamoDB delete still succeeds and no key leaked in logs.
    await handler(
      postEvent('/stories/save', {
        clientId: VALID_CLIENT_ID,
        story: { ...BASE_STORY, imageUrl: '', cloudImageKey: KEY_A },
      })
    );
    deletedS3Keys.length = 0;
    setFailPhotoDelete(true);
    const delRes = await handler(
      postEvent('/stories/delete', { clientId: VALID_CLIENT_ID, storyId: BASE_STORY.id })
    );
    expect(delRes.statusCode).toBe(200);
    expect(items.size).toBe(0);
    expect(warnSpy).toHaveBeenCalled();
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(VALID_CLIENT_ID);

    // Cross-client photo key injection in delete request is rejected by validation.
    setFailPhotoDelete(false);
    const evilKey = `photos/other-client-987654321/11111111-2222-3333-4444-555555555555.png`;
    const evilDel = await handler(
      postEvent('/stories/delete', {
        clientId: VALID_CLIENT_ID,
        storyId: 'story-nonexistent',
        cloudImageKey: evilKey,
      })
    );
    expect(evilDel.statusCode).toBe(400);
  });

  it('CloudStorySync retries transient errors without disabling session, but still disables once on 503/401', async () => {
    let calls = 0;
    const flakyFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Network connection lost');
      return new Response(JSON.stringify({ stories: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const sync = new CloudStorySync({
      apiBaseUrl: 'https://api.test',
      clientId: VALID_CLIENT_ID,
      fetchImpl: flakyFetch,
      retryBaseDelayMs: 0,
    });
    expect(await sync.listStories()).toEqual([]);
    expect(calls).toBe(2);
    expect(sync.isEnabled).toBe(true);
    expect(sync.lastErrorKind).toBe('none');

    // Persistent network outage -> stays enabled for later retry and exhausts maxRetries+1 attempts.
    let outageCalls = 0;
    const outageSync = new CloudStorySync({
      apiBaseUrl: 'https://api.test',
      clientId: VALID_CLIENT_ID,
      maxRetries: 1,
      retryBaseDelayMs: 0,
      fetchImpl: (async () => {
        outageCalls += 1;
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    expect(await outageSync.listStories()).toBeNull();
    expect(outageCalls).toBe(2);
    expect(outageSync.isEnabled).toBe(true);
    expect(outageSync.lastErrorKind).toBe('transient');

    // HTTP 401 (unauthorized origin/auth failure) disables for session without retrying.
    let unauthorizedCalls = 0;
    const unauthorizedSync = new CloudStorySync({
      apiBaseUrl: 'https://api.test',
      clientId: VALID_CLIENT_ID,
      retryBaseDelayMs: 0,
      fetchImpl: (async () => {
        unauthorizedCalls += 1;
        return new Response('{}', { status: 401 });
      }) as typeof fetch,
    });
    expect(await unauthorizedSync.listStories()).toBeNull();
    expect(unauthorizedCalls).toBe(1);
    expect(unauthorizedSync.isEnabled).toBe(false);
    expect(unauthorizedSync.lastErrorKind).toBe('disabled');
  });

  it('CloudStorySync re-uploads replaced inline photos instead of reusing stale cloudImageKey', async () => {
    const pngA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const pngB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
    let photoSeq = 0;
    let s3PutCount = 0;

    const fetchImpl = (async (input: string, init?: RequestInit) => {
      if (input.startsWith('https://s3.fake/')) {
        s3PutCount += 1;
        return new Response('', { status: 200 });
      }
      const path = new URL(input).pathname;
      if (path === '/photos/upload-url') {
        photoSeq += 1;
        const seq = String(photoSeq).padStart(12, '0');
        return new Response(
          JSON.stringify({
            uploadUrl: `https://s3.fake/${seq}`,
            objectKey: `photos/${VALID_CLIENT_ID}/${seq}-0000-0000-0000-000000000000.png`,
            expiresInSeconds: 300,
          }),
          { status: 200 }
        );
      }
      if (path === '/stories/save') {
        const body = JSON.parse(String(init?.body));
        expect(String(body.story.imageUrl)).not.toMatch(/^data:/);
        return new Response(
          JSON.stringify({ storyId: body.story.id, cloudSyncedAt: new Date().toISOString() }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const sync = new CloudStorySync({
      apiBaseUrl: 'https://api.test',
      clientId: VALID_CLIENT_ID,
      fetchImpl,
      retryBaseDelayMs: 0,
    });

    const first = await sync.saveStory({ ...BASE_STORY, imageUrl: pngA });
    expect(first.synced).toBe(true);
    expect(s3PutCount).toBe(1);
    expect(first.cloudImageDataSignature).toBe(imageDataSignature(pngA));

    // Same photo with known signature reuses cloud key (no re-upload).
    const unchanged = await sync.saveStory({
      ...BASE_STORY,
      imageUrl: pngA,
      cloudImageKey: first.cloudImageKey,
      cloudImageDataSignature: first.cloudImageDataSignature,
    });
    expect(unchanged.cloudImageKey).toBe(first.cloudImageKey);
    expect(s3PutCount).toBe(1);

    // Replaced photo (new data URL) with stale cloudImageKey MUST upload again.
    const replaced = await sync.saveStory({
      ...BASE_STORY,
      imageUrl: pngB,
      cloudImageKey: first.cloudImageKey,
      cloudImageDataSignature: first.cloudImageDataSignature,
    });
    expect(replaced.cloudImageKey).not.toBe(first.cloudImageKey);
    expect(s3PutCount).toBe(2);

    // Switch back to bundled photo detaches cloudImageKey.
    const toSample = await sync.saveStory({
      ...BASE_STORY,
      imageUrl: '/images/objects/old-camera.jpg',
      cloudImageKey: replaced.cloudImageKey,
    });
    expect(toSample.synced).toBe(true);
    expect(toSample.cloudImageKey).toBeUndefined();
  });
});

describe('P1-4 · Tombstones, last-write-wins merge and stale-snapshot protection', () => {
  function stubMemoryLocalStorage() {
    const data = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (k: string) => data.get(k) ?? null,
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      removeItem: (k: string) => {
        data.delete(k);
      },
      setItem: (k: string, v: string) => {
        data.set(k, v);
      },
    };
    vi.stubGlobal('window', { localStorage: storage });
    return storage;
  }

  it('mergeRemoteStories resolves by updatedAt, refreshes presigned URLs and honors tombstones', () => {
    const local: KeepsakeStory = {
      ...BASE_STORY,
      id: 'local-newer',
      title: 'Local edited title',
      updatedAt: '2026-12-26T10:00:00.000Z',
    };
    const remoteOlder = { ...local, title: 'Old remote title', updatedAt: '2026-12-25T10:00:00.000Z' };

    const remoteNewerLocalStale: KeepsakeStory = {
      ...BASE_STORY,
      id: 'remote-newer',
      title: 'Old local title',
      updatedAt: '2026-12-25T09:00:00.000Z',
      cloudImageKey: KEY_A,
      imageUrl: 'https://s3.test/expired-url',
    };
    const remoteFresh = {
      ...remoteNewerLocalStale,
      title: 'Updated remote title',
      updatedAt: '2026-12-27T10:00:00.000Z',
      imageUrl: 'https://s3.test/fresh-presigned-url?sig=1',
    };

    const deleted: KeepsakeStory = {
      ...BASE_STORY,
      id: 'deleted-local',
      updatedAt: '2026-12-20T10:00:00.000Z',
    };

    const merge = mergeRemoteStories(
      [local, remoteNewerLocalStale, { ...deleted, id: 'local-also-deleted' }],
      [remoteOlder, remoteFresh, deleted],
      { 'deleted-local': '2026-12-24T00:00:00.000Z', 'local-also-deleted': '2026-12-24T00:00:00.000Z' }
    );

    expect(merge.stories.map((s) => s.id)).not.toContain('deleted-local');
    expect(merge.stories.map((s) => s.id)).not.toContain('local-also-deleted');
    expect(merge.toRedeleteIds).toEqual(expect.arrayContaining(['deleted-local']));
    expect(merge.stories.find((s) => s.id === 'local-newer')?.title).toBe('Local edited title');
    expect(merge.toUpload.map((s) => s.id)).toContain('local-newer');

    const remoteWinner = merge.stories.find((s) => s.id === 'remote-newer');
    expect(remoteWinner?.title).toBe('Updated remote title');
    expect(remoteWinner?.imageUrl).toContain('fresh-presigned-url');

    // Re-created story with updatedAt newer than tombstone survives tombstone suppression.
    const recreated = mergeRemoteStories([], [{ ...deleted, updatedAt: '2026-12-25T00:00:00.000Z' }], {
      'deleted-local': '2026-12-24T00:00:00.000Z',
    });
    expect(recreated.stories).toHaveLength(1);
    expect(recreated.toRedeleteIds).toHaveLength(0);
  });

  it('local tombstones prevent resurrection and metadata merge never overwrites newer edits or deleted items', () => {
    stubMemoryLocalStorage();
    upsertStoryInCollection(BASE_STORY);

    // Late save metadata arriving after user edited title/body preserves edits.
    const editedAt = '2026-12-29T12:00:00.000Z';
    upsertStoryInCollection({
      ...BASE_STORY,
      title: 'User manually edited title',
      body: 'Brand new body paragraph typed while cloud save was in flight.',
      updatedAt: editedAt,
    });
    mergeStorySyncMetadata(BASE_STORY.id, {
      cloudImageKey: KEY_A,
      cloudSyncedAt: '2026-12-29T11:59:00.000Z',
    });
    const afterMetadata = loadSavedStories()[0];
    expect(afterMetadata.title).toBe('User manually edited title');
    expect(afterMetadata.body).toBe('Brand new body paragraph typed while cloud save was in flight.');
    expect(afterMetadata.updatedAt).toBe(editedAt);
    expect(afterMetadata.cloudImageKey).toBe(KEY_A);

    // Older cloudSyncedAt cannot regress a newer sync timestamp.
    upsertStoryInCollection({ ...afterMetadata, cloudSyncedAt: '2026-12-29T12:05:00.000Z' });
    mergeStorySyncMetadata(BASE_STORY.id, {
      cloudImageKey: KEY_B,
      cloudSyncedAt: '2026-12-29T12:01:00.000Z',
    });
    expect(loadSavedStories()[0].cloudSyncedAt).toBe('2026-12-29T12:05:00.000Z');
    expect(loadSavedStories()[0].cloudImageKey).toBe(KEY_A);

    // Delete records tombstone; late metadata callback cannot resurrect item in storage.
    deleteStoryFromCollection(BASE_STORY.id);
    expect(loadDeletionTombstones()[BASE_STORY.id]).toBeTruthy();
    mergeStorySyncMetadata(BASE_STORY.id, { cloudImageKey: KEY_A });
    expect(loadSavedStories()).toHaveLength(0);

    // Explicit user re-save clears tombstone so item can sync again.
    upsertStoryInCollection({ ...BASE_STORY, updatedAt: '2026-12-30T00:00:00.000Z' });
    expect(loadDeletionTombstones()[BASE_STORY.id]).toBeUndefined();
  });
});
