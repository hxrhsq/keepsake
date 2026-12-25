import { describe, expect, it, vi } from 'vitest';
import { createLambdaHandler } from '../backend/src/handler';
import type { CloudStorage, StoredStoryItem } from '../backend/src/storage';
import { CloudStorySync } from '../src/services/cloudSync';
import type { KeepsakeStory } from '../src/types/keepsake';

function makeInMemoryStorage(): {
  storage: CloudStorage;
  items: Map<string, StoredStoryItem>;
  uploadedKeys: string[];
} {
  const items = new Map<string, StoredStoryItem>();
  const uploadedKeys: string[] = [];

  const storage: CloudStorage = {
    stories: {
      async putStory(item) {
        items.set(`${item.clientId}::${item.storyId}`, item);
      },
      async listStories(clientId) {
        return Array.from(items.values()).filter((i) => i.clientId === clientId);
      },
      async deleteStory(clientId, storyId) {
        items.delete(`${clientId}::${storyId}`);
      },
    },
    photos: {
      async createUploadUrl(clientId, contentType) {
        const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
        const objectKey = `photos/${clientId}/11111111-2222-3333-4444-555555555555.${ext}`;
        uploadedKeys.push(objectKey);
        return {
          uploadUrl: `https://s3.mock.test/${objectKey}?sig=put`,
          objectKey,
          expiresInSeconds: 300,
        };
      },
      async createReadUrl(objectKey) {
        return `https://s3.mock.test/${objectKey}?sig=get`;
      },
    },
  };

  return { storage, items, uploadedKeys };
}

const VALID_CLIENT_ID = 'client-1234567890-abcdef';

const SAMPLE_STORY: KeepsakeStory = {
  id: 'story-101',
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
    { id: 'u1', sender: 'person', text: 'My dad gave you to me when I graduated from college.', timestamp: '2026-12-24T10:00:00.000Z' },
  ],
  engineMode: 'contextual-simulation',
  hasManualEdits: false,
};

describe('P2 · Cloud Storage (S3 + DynamoDB routes & frontend sync)', () => {
  it('returns 503 cleanly when cloud persistence is not enabled', async () => {
    const handler = createLambdaHandler({
      getStorage: async () => null,
      enableRateLimit: false,
    });

    for (const path of ['/photos/upload-url', '/stories/save', '/stories/list', '/stories/delete']) {
      const res = await handler({
        rawPath: path,
        requestContext: { http: { method: 'POST', path } },
        body: JSON.stringify({ clientId: VALID_CLIENT_ID }),
      });
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body).error).toMatch(/not enabled/i);
    }
  });

  it('validates photo upload requests and rejects oversized or invalid MIME types', async () => {
    const { storage } = makeInMemoryStorage();
    const handler = createLambdaHandler({
      getStorage: async () => storage,
      enableRateLimit: false,
    });

    const badMime = await handler({
      rawPath: '/photos/upload-url',
      requestContext: { http: { method: 'POST', path: '/photos/upload-url' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID, contentType: 'image/svg+xml', contentLength: 500 }),
    });
    expect(badMime.statusCode).toBe(400);

    const tooBig = await handler({
      rawPath: '/photos/upload-url',
      requestContext: { http: { method: 'POST', path: '/photos/upload-url' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID, contentType: 'image/jpeg', contentLength: 5 * 1024 * 1024 }),
    });
    expect(tooBig.statusCode).toBe(400);

    const badClient = await handler({
      rawPath: '/photos/upload-url',
      requestContext: { http: { method: 'POST', path: '/photos/upload-url' } },
      body: JSON.stringify({ clientId: 'short', contentType: 'image/jpeg', contentLength: 1024 }),
    });
    expect(badClient.statusCode).toBe(400);
  });

  it('supports presigned photo upload URL, story save, list with presigned read URL, and delete', async () => {
    const { storage } = makeInMemoryStorage();
    const handler = createLambdaHandler({
      getStorage: async () => storage,
      enableRateLimit: false,
    });

    // Rejects inline data: URL in story save
    const dataUrlRes = await handler({
      rawPath: '/stories/save',
      requestContext: { http: { method: 'POST', path: '/stories/save' } },
      body: JSON.stringify({
        clientId: VALID_CLIENT_ID,
        story: { ...SAMPLE_STORY, imageUrl: 'data:image/png;base64,iVBORw0KGgo=' },
      }),
    });
    expect(dataUrlRes.statusCode).toBe(400);

    // 1. Get presigned upload URL
    const uploadRes = await handler({
      rawPath: '/photos/upload-url',
      requestContext: { http: { method: 'POST', path: '/photos/upload-url' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID, contentType: 'image/png', contentLength: 1200 }),
    });
    expect(uploadRes.statusCode).toBe(200);
    const { uploadUrl, objectKey } = JSON.parse(uploadRes.body);
    expect(uploadUrl).toContain('sig=put');
    expect(objectKey).toMatch(new RegExp(`^photos/${VALID_CLIENT_ID}/.*\\.png$`));

    // 2. Save story referencing S3 key
    const saveRes = await handler({
      rawPath: '/stories/save',
      requestContext: { http: { method: 'POST', path: '/stories/save' } },
      body: JSON.stringify({
        clientId: VALID_CLIENT_ID,
        story: { ...SAMPLE_STORY, imageUrl: '', cloudImageKey: objectKey },
      }),
    });
    expect(saveRes.statusCode).toBe(200);
    expect(JSON.parse(saveRes.body).cloudSyncedAt).toBeTruthy();

    // 3. List stories restores a presigned GET URL for the photo
    const listRes = await handler({
      rawPath: '/stories/list',
      requestContext: { http: { method: 'POST', path: '/stories/list' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID }),
    });
    expect(listRes.statusCode).toBe(200);
    const listed = JSON.parse(listRes.body).stories;
    expect(listed).toHaveLength(1);
    expect(listed[0].imageUrl).toContain('sig=get');
    expect(listed[0].cloudImageKey).toBe(objectKey);

    // 4. Delete story removes it
    const delRes = await handler({
      rawPath: '/stories/delete',
      requestContext: { http: { method: 'POST', path: '/stories/delete' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID, storyId: SAMPLE_STORY.id }),
    });
    expect(delRes.statusCode).toBe(200);

    const listAfter = await handler({
      rawPath: '/stories/list',
      requestContext: { http: { method: 'POST', path: '/stories/list' } },
      body: JSON.stringify({ clientId: VALID_CLIENT_ID }),
    });
    expect(JSON.parse(listAfter.body).stories).toHaveLength(0);
  });

  it('frontend CloudStorySync uploads data-URL photos via presigned PUT and disables cleanly on 503', async () => {
    const { storage } = makeInMemoryStorage();
    const handler = createLambdaHandler({
      getStorage: async () => storage,
      enableRateLimit: false,
    });

    const putSpy = vi.fn();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 's3.mock.test' && init?.method === 'PUT') {
        putSpy(url.pathname, init.headers);
        return new Response('', { status: 200 });
      }
      const res = await handler({
        rawPath: url.pathname,
        requestContext: { http: { method: init?.method || 'POST', path: url.pathname } },
        body: typeof init?.body === 'string' ? init.body : null,
      });
      return new Response(res.body, { status: res.statusCode, headers: res.headers });
    }) as unknown as typeof fetch;

    const sync = new CloudStorySync({
      apiBaseUrl: 'https://api.example.test',
      clientId: VALID_CLIENT_ID,
      fetchImpl,
    });

    const customStory: KeepsakeStory = {
      ...SAMPLE_STORY,
      id: 'story-photo-1',
      imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    };

    const saved = await sync.saveStory(customStory);
    expect(saved.synced).toBe(true);
    expect(saved.cloudImageKey).toContain(`photos/${VALID_CLIENT_ID}/`);
    expect(putSpy).toHaveBeenCalledTimes(1);

    const listed = await sync.listStories();
    expect(listed).toHaveLength(1);
    expect(listed![0].imageUrl).toContain('sig=get');

    expect(await sync.deleteStory(customStory.id)).toBe(true);

    // 503 disables cloud sync for the rest of the session
    const disabledFetch = vi.fn(async () => new Response(JSON.stringify({ error: 'Cloud storage is not enabled.' }), { status: 503 })) as unknown as typeof fetch;
    const disabledSync = new CloudStorySync({
      apiBaseUrl: 'https://api.example.test',
      clientId: VALID_CLIENT_ID,
      fetchImpl: disabledFetch,
    });
    expect(await disabledSync.listStories()).toBeNull();
    expect(disabledSync.isEnabled).toBe(false);
    // Subsequent call does not even hit the network
    expect(await disabledSync.saveStory(SAMPLE_STORY)).toEqual({ synced: false });
    expect(disabledFetch).toHaveBeenCalledTimes(1);
  });

  it('backend Stage B retries once with verification feedback when the first model draft invents details', async () => {
    let callCount = 0;
    const seenPrompts: string[] = [];

    const handler = createLambdaHandler({
      enableRateLimit: false,
      getClient: async () => ({
        async converse(input) {
          callCount += 1;
          seenPrompts.push(input.messages[0].content[0].text);
          if (callCount === 1) {
            return JSON.stringify({
              title: 'The Camera in Paris',
              introduction: 'A camera taken to Paris in 1998.',
              body: 'My dad gave me this old film camera when I graduated from college. We flew to Paris in 1998 and cried with joy.',
              people: ['My dad'],
              places: ['Paris'],
            });
          }
          return JSON.stringify({
            title: 'The Old Film Camera',
            introduction: 'An old film camera remembered with my dad.',
            body: 'My dad gave me this old film camera when I graduated from college.',
            people: ['My dad'],
            places: [],
          });
        },
      }),
    });

    const res = await handler({
      rawPath: '/story/synthesize',
      requestContext: { http: { method: 'POST', path: '/story/synthesize' } },
      body: JSON.stringify({
        object: { id: 'old-camera', name: 'Old Film Camera', archetype: 'camera' },
        memoryRecord: {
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
          directStatements: [
            { messageId: 'u1', text: 'My dad gave you to me when I graduated from college.' },
          ],
          uncertainDetails: [],
          userCorrections: [],
        },
      }),
    });

    expect(res.statusCode).toBe(200);
    expect(callCount).toBe(2);
    expect(seenPrompts[1]).toContain('Paris');
    expect(seenPrompts[1]).toContain('1998');
    const parsed = JSON.parse(res.body);
    expect(parsed.body).not.toContain('Paris');
    expect(parsed.body).not.toContain('1998');
  });
});
