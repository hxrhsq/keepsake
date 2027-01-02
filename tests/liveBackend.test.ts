import { describe, expect, it, vi } from 'vitest';
import type { StoredStoryItem } from '../backend/src/storage';
import { EXAMPLE_STORY } from '../src/data/exampleStory';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { isNamedService } from '../src/services/aiService';
import { listReviewSentences, takeStoryChoices } from '../src/services/beforeWeWrite';
import { CloudStorySync } from '../src/services/cloudSync';
import { listOwnerStatements } from '../src/services/ownerWords';
import { mergeCloudList } from '../src/services/storySyncQueue';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';
import { createLiveHandler } from './fixtures/liveBackend/handler';

const API = 'https://live.example.test';
const CLIENT_ID = 'client-1234567890-abcdef';

/** The new site's requests, answered by the code of the backend that is live today. */
function liveBackend() {
  const items = new Map<string, StoredStoryItem>();
  const onAiCall = vi.fn();
  const requests: string[] = [];
  const handle = createLiveHandler({
    onAiCall,
    enableRateLimit: false,
    getStorage: async () => ({
      stories: {
        putStory: async (item) => void items.set(item.storyId, JSON.parse(JSON.stringify(item))),
        listStories: async () => [...items.values()],
        deleteStory: async (_clientId, storyId) => void items.delete(storyId),
      },
      photos: {
        createUploadUrl: async (clientId) => ({
          uploadUrl: 'https://s3.example.test/put',
          objectKey: `photos/${clientId}/11111111-2222-3333-4444-555555555555.jpg`,
          expiresInSeconds: 300,
        }),
        createReadUrl: async (key) => `https://s3.example.test/${key}`,
      },
    }),
  });
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== API) return new Response(null, { status: 200 });
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url.pathname}`);
    const result = await handle({
      rawPath: url.pathname,
      body: typeof init?.body === 'string' ? init.body : null,
      requestContext: { http: { method } },
    });
    return new Response(result.body, { status: result.statusCode });
  }) as typeof fetch;
  const sync = new CloudStorySync({ apiBaseUrl: API, fetchImpl, clientId: CLIENT_ID });
  return { items, onAiCall, requests, fetchImpl, sync };
}

const conversation: ConversationMessage[] = [
  { id: 'o1', sender: 'object', text: 'Where did you find me?', timestamp: '2027-01-02T10:00:00Z', photoObservationIds: ['p1'] },
  { id: 'u1', sender: 'person', text: 'My sister gave it to me in Dublin. We had quarrelled.', timestamp: '2027-01-02T10:01:00Z' },
];
const [gift, quarrel] = listOwnerStatements(conversation);

/** A card with everything that the new site can store. */
const NEW_STORY: KeepsakeStory = {
  id: 'story-new-1',
  objectId: 'old-camera',
  objectName: 'Old Camera',
  imageUrl: '/images/objects/old-camera.jpg',
  title: 'The Old Camera',
  introduction: '',
  body: 'My sister gave it to me in Galway.',
  people: ['My sister'],
  places: ['Galway'],
  createdAt: '2027-01-02T10:02:00Z',
  updatedAt: '2027-01-02T10:02:00Z',
  conversation,
  engineMode: 'contextual-simulation',
  hasManualEdits: false,
  photoObservations: [{ id: 'p1', detail: 'Scuffed leather strap', status: 'seen' }],
  textBeforeEdits: { objectName: 'Camera', introduction: '', body: 'My sister gave it to me.' },
  ownerStatements: [{ ...gift, text: 'My sister gave it to me in Galway.' }],
  ownerNote: 'From a drawer.',
  ownerChoices: [
    { statementId: gift.id, messageId: 'u1', original: gift.text, action: 'edit', edited: 'My sister gave it to me in Galway.' },
    { statementId: quarrel.id, messageId: 'u1', original: quarrel.text, action: 'leave-out' },
  ],
  isDemo: true,
  demoDisclosure: 'A made-up example.',
};

describe('The new site with the backend that is live today', () => {
  it('never reaches its AI, whatever the visitor does', async () => {
    const { fetchImpl, requests, onAiCall } = liveBackend();
    const engine = new ResilientStoryEngine({
      apiBaseUrl: API, fetchImpl, simulatorDelayMs: 0,
      preparePhoto: async () => ({ mimeType: 'image/jpeg', data: 'AAAA' }),
    });
    const object = SAMPLE_OBJECTS[0];
    const status = await engine.getAiService();
    expect(isNamedService(status)).toBe(false);
    engine.startInterview(isNamedService(status) ? status : null);
    await engine.observePhoto(object);
    const results = [
      await engine.getOpeningGreeting(object),
      await engine.generateNextReply({ object, messages: conversation }),
      await engine.synthesizeStory({ object, messages: conversation }),
    ];
    for (const { activeMode, fallbackNotice } of results) {
      expect(activeMode).toBe('contextual-simulation');
      expect(fallbackNotice).toBeUndefined();
    }
    expect(onAiCall).not.toHaveBeenCalled();
    expect(new Set(requests)).toEqual(new Set(['GET /ai-service']));
  });

  it('saves, lists and deletes cards and photos', async () => {
    const { sync, items } = liveBackend();
    const withPhoto = { ...NEW_STORY, id: 'story-new-2', imageUrl: 'data:image/jpeg;base64,AAAA' };
    expect(await sync.saveStory(NEW_STORY)).toMatchObject({ synced: true });
    const saved = await sync.saveStory(withPhoto);
    expect(saved).toMatchObject({ synced: true, cloudImageKey: expect.stringContaining(CLIENT_ID) });
    const listed = await sync.listStories();
    expect(listed?.map((s) => s.id).sort()).toEqual(['story-new-1', 'story-new-2']);
    expect(listed?.find((s) => s.id === 'story-new-2')?.imageUrl).toBe(`https://s3.example.test/${saved.cloudImageKey}`);
    expect(await sync.deleteStory(NEW_STORY.id)).toBe(true);
    expect([...items.keys()]).toEqual(['story-new-2']);
  });

  it('keeps the card itself and drops exactly these fields', async () => {
    const { sync } = liveBackend();
    await sync.saveStory(NEW_STORY);
    const copy = (await sync.listStories())?.[0] as KeepsakeStory;
    const dropped = Object.keys(NEW_STORY).filter((key) => !(key in copy));
    expect(dropped.sort()).toEqual([
      'demoDisclosure', 'isDemo', 'ownerChoices', 'ownerNote', 'ownerStatements',
      'photoObservations', 'textBeforeEdits',
    ]);
    for (const key of ['title', 'introduction', 'body', 'objectName', 'imageUrl', 'people', 'places', 'createdAt', 'updatedAt'] as const) {
      expect(copy[key], key).toEqual(NEW_STORY[key]);
    }
    // Within a message, only the link to photo details goes.
    expect(copy.conversation).toEqual(conversation.map(({ photoObservationIds: _ids, ...m }) => m));
  });

  it('gives the built-in example its label back, which the live backend drops', async () => {
    const { sync } = liveBackend();
    await sync.saveStory(EXAMPLE_STORY);
    expect((await sync.listStories())?.[0]).toMatchObject({ isDemo: true });
  });

  it('asks about every sentence again when only the cloud copy is left', async () => {
    const { sync } = liveBackend();
    await sync.saveStory(NEW_STORY);
    const copy = (await sync.listStories())?.[0] as KeepsakeStory;
    const choices = Object.values(takeStoryChoices({}, copy)).flat();
    const sentences = listReviewSentences({ messages: copy.conversation }, choices, copy);
    expect(sentences.map((s) => s.statement.text)).toContain(quarrel.text);
    for (const { action } of sentences) expect(action).toBeUndefined();
  });

  it('never replaces a complete card in the browser with the reduced copy', async () => {
    const { sync } = liveBackend();
    await sync.saveStory(NEW_STORY);
    const remote = (await sync.listStories()) as KeepsakeStory[];
    expect(mergeCloudList([NEW_STORY], remote, () => false)).toBeNull();
    const withOwnPhoto = { ...NEW_STORY, imageUrl: 'https://s3.example.test/old', cloudImageKey: 'key' };
    const renewed = mergeCloudList(
      [withOwnPhoto],
      [{ ...remote[0], imageUrl: 'https://s3.example.test/new', cloudImageKey: 'key' }],
      () => false
    );
    expect(renewed).toEqual([{ ...withOwnPhoto, imageUrl: 'https://s3.example.test/new' }]);
  });

  it.each([
    ['more than 40 messages', { conversation: Array.from({ length: 41 }, (_, i) => ({ ...conversation[1], id: `m${i}` })) }],
    ['more than 64 KB', { conversation: Array.from({ length: 35 }, (_, i) => ({ ...conversation[1], id: `m${i}`, text: 'a'.repeat(1950) })) }],
  ])('does not call a card synced that it refuses: %s', async (_name, change) => {
    const { sync, items } = liveBackend();
    expect(await sync.saveStory({ ...NEW_STORY, ...change })).toEqual({ synced: false });
    expect(items.size).toBe(0);
    // One refused card must not stop the others.
    expect(await sync.saveStory(NEW_STORY)).toMatchObject({ synced: true });
  });

  it('opens a card that the live site saved', async () => {
    const { sync, items } = liveBackend();
    const { ownerChoices: _c, ownerStatements: _s, ownerNote: _n, photoObservations: _p, textBeforeEdits: _t, isDemo: _d, demoDisclosure: _x, ...live } = NEW_STORY;
    items.set(live.id, {
      clientId: CLIENT_ID, storyId: live.id, updatedAt: live.updatedAt,
      story: { ...live, engineMode: 'live-llm', verification: { passed: true, issues: [] } },
    });
    const opened = (await sync.listStories())?.[0];
    expect(opened).toMatchObject({ ...live, engineMode: 'live-llm' });
    expect(mergeCloudList([], [opened as KeepsakeStory], () => false)).toHaveLength(1);
  });
});
