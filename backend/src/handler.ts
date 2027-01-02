import { StoryModelAdapter, type AiAttempt, type ModelClient } from './storyModelAdapter';
import { createModelClient } from './modelClient';
import { ModelProviderError } from './modelProviderError';
import { createSpendStoreFromEnv } from './spendLimit';
import { createCloudStorageFromEnv, type CloudStorage } from './storage';
import {
  MAX_PHOTO_BODY_BYTES,
  MAX_SAVE_BODY_BYTES,
  parseAndCheckBodySize,
  RequestValidationError,
  validateOpeningRequest,
  validatePhotoObserveRequest,
  validatePhotoUploadRequest,
  validateReplyRequest,
  validateStoryDeleteRequest,
  validateStoryListRequest,
  validateStorySaveRequest,
  validateSynthesizeRequest,
} from './validation';

export interface HttpApiEvent {
  requestContext?: {
    http?: {
      method?: string;
      path?: string;
      sourceIp?: string;
    };
  };
  rawPath?: string;
  body?: string | null;
}

export interface HttpApiResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
/** Photo requests are the largest, and an interview needs only one. */
const RATE_LIMIT_MAX_PHOTOS = 6;
const ipBuckets = new Map<string, RateBucket>();

function isRateLimited(
  key: string,
  maxRequests = RATE_LIMIT_MAX_REQUESTS,
  now = Date.now()
): boolean {
  const existing = ipBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    ipBuckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  existing.count += 1;
  return existing.count > maxRequests;
}

function corsHeaders(): Record<string, string> {
  const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Accept',
    'Cache-Control': 'no-store',
  };
}

function jsonResponse(statusCode: number, payload: unknown): HttpApiResult {
  return {
    statusCode,
    headers: corsHeaders(),
    body: JSON.stringify(payload),
  };
}

/** The browser reads this code and uses local simulation instead of retrying. */
const AI_OFF = { error: 'AI is turned off for this deployment.', code: 'ai_off' };

/** Holds reason codes, never what the user or the model wrote. */
function logAttempt(attempt: AiAttempt): void {
  if (attempt.outcome === 'used') return;
  console.error(JSON.stringify({ event: 'keepsake_ai_attempt', ...attempt }));
}

/**
 * Factory allowing dependency injection of ModelClient and CloudStorage
 * for automated testing, while defaulting to Gemini and IAM-authenticated AWS storage.
 */
export function createLambdaHandler(deps?: {
  getClient?: (visitorAddress: string) => Promise<ModelClient | null>;
  getStorage?: () => Promise<CloudStorage | null>;
  enableRateLimit?: boolean;
}) {
  const spendStore = createSpendStoreFromEnv(process.env);
  let cachedStorage: CloudStorage | null | undefined;

  /** One per request, because the daily limit also counts by visitor. Null means AI is off. */
  const adapterFor = async (visitorAddress: string): Promise<StoryModelAdapter | null> => {
    const client = deps?.getClient
      ? await deps.getClient(visitorAddress)
      : createModelClient(process.env, { store: spendStore, visitorAddress });
    return client && new StoryModelAdapter({ client, onAttempt: logAttempt });
  };

  const getStorage = async (): Promise<CloudStorage | null> => {
    if (deps?.getStorage) {
      return deps.getStorage();
    }
    if (cachedStorage === undefined) {
      cachedStorage = createCloudStorageFromEnv(process.env);
    }
    return cachedStorage;
  };

  return async function handleEvent(event: HttpApiEvent): Promise<HttpApiResult> {
    const method = (event.requestContext?.http?.method || 'POST').toUpperCase();
    const rawPath = event.rawPath || event.requestContext?.http?.path || '/';
    // Strip optional stage prefix (e.g., /prod/reply -> /reply)
    const normalizedPath = rawPath.replace(/^\/(?:prod|dev|stage|api)(?=\/)/, '');

    const sourceIp = event.requestContext?.http?.sourceIp || 'unknown';
    const getAdapter = () => adapterFor(sourceIp);

    if (method === 'OPTIONS') {
      return { statusCode: 204, headers: corsHeaders(), body: '' };
    }

    if (method === 'GET' && normalizedPath === '/health') {
      // Never expose internal AWS config, model ARNs, or environment secrets
      return jsonResponse(200, { status: 'ok', service: 'keepsake-story-api' });
    }

    if (method === 'GET' && normalizedPath === '/ai-service') {
      // Lets the app say who receives the user's words and photo before sending them.
      const adapter = await getAdapter().catch(() => null);
      return jsonResponse(
        200,
        adapter ? { available: true, ...adapter.serviceInfo } : { available: false }
      );
    }

    if (method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed.' });
    }

    if (deps?.enableRateLimit !== false) {
      if (
        isRateLimited(sourceIp) ||
        (normalizedPath === '/photos/observe' &&
          isRateLimited(`photo:${sourceIp}`, RATE_LIMIT_MAX_PHOTOS))
      ) {
        return jsonResponse(429, { error: 'Too many requests. Please try again shortly.' });
      }
    }

    try {
      if (normalizedPath === '/photos/observe') {
        const req = validatePhotoObserveRequest(
          parseAndCheckBodySize(event.body, MAX_PHOTO_BODY_BYTES)
        );
        const adapter = await getAdapter();
        if (!adapter?.seesPhotos) {
          return jsonResponse(200, { available: false, observations: [] });
        }
        const observations = await adapter.observePhoto(req);
        return jsonResponse(200, { available: true, observations });
      }

      const body = parseAndCheckBodySize(
        event.body,
        normalizedPath === '/stories/save' ? MAX_SAVE_BODY_BYTES : undefined
      );

      if (normalizedPath === '/opening') {
        const req = validateOpeningRequest(body);
        const adapter = await getAdapter();
        if (!adapter) return jsonResponse(503, AI_OFF);
        const result = await adapter.generateOpening(req.object, req.language);
        return jsonResponse(200, result);
      }

      if (normalizedPath === '/reply') {
        const req = validateReplyRequest(body);
        const adapter = await getAdapter();
        if (!adapter) return jsonResponse(503, AI_OFF);
        const result = await adapter.generateReply(req);
        return jsonResponse(200, result);
      }

      if (normalizedPath === '/story/synthesize') {
        const req = validateSynthesizeRequest(body);
        const adapter = await getAdapter();
        if (!adapter) return jsonResponse(503, AI_OFF);
        const result = await adapter.synthesizeStory(req);
        return jsonResponse(200, result);
      }

      if (
        normalizedPath === '/photos/upload-url' ||
        normalizedPath === '/stories/save' ||
        normalizedPath === '/stories/list' ||
        normalizedPath === '/stories/delete'
      ) {
        const storage = await getStorage();
        if (!storage) {
          return jsonResponse(503, { error: 'Cloud storage is not enabled.' });
        }

        if (normalizedPath === '/photos/upload-url') {
          const req = validatePhotoUploadRequest(body);
          const presigned = await storage.photos.createUploadUrl(
            req.clientId,
            req.contentType,
            req.contentLength
          );
          return jsonResponse(200, presigned);
        }

        if (normalizedPath === '/stories/save') {
          const req = validateStorySaveRequest(body);
          const syncedAt = new Date().toISOString();
          await storage.stories.putStory({
            clientId: req.clientId,
            storyId: req.storyId,
            story: { ...req.story, cloudSyncedAt: syncedAt },
            updatedAt: syncedAt,
          });
          return jsonResponse(200, { storyId: req.storyId, cloudSyncedAt: syncedAt });
        }

        if (normalizedPath === '/stories/list') {
          const req = validateStoryListRequest(body);
          const items = await storage.stories.listStories(req.clientId);
          const stories = await Promise.all(
            items.map(async (item) => {
              const story = { ...item.story };
              const key = typeof story.cloudImageKey === 'string' ? story.cloudImageKey : '';
              if (key) {
                story.imageUrl = await storage.photos.createReadUrl(key);
              }
              return story;
            })
          );
          stories.sort((a, b) => {
            const ta = typeof a.updatedAt === 'string' ? a.updatedAt : '';
            const tb = typeof b.updatedAt === 'string' ? b.updatedAt : '';
            return tb.localeCompare(ta);
          });
          return jsonResponse(200, { stories });
        }

        if (normalizedPath === '/stories/delete') {
          const req = validateStoryDeleteRequest(body);
          await storage.stories.deleteStory(req.clientId, req.storyId);
          return jsonResponse(200, { deleted: true, storyId: req.storyId });
        }
      }

      return jsonResponse(404, { error: 'Endpoint not found.' });
    } catch (err) {
      if (err instanceof RequestValidationError) {
        return jsonResponse(err.statusCode, { error: err.message });
      }
      const reason = err instanceof ModelProviderError ? err.reason : 'internal_error';
      // Privacy & security: never log user conversation bodies or return stack traces
      console.error(
        JSON.stringify({
          event: 'keepsake_backend_error',
          route: normalizedPath,
          errorName: err instanceof Error ? err.name : 'UnknownError',
          reason,
          ...(err instanceof ModelProviderError ? { status: err.status } : {}),
        })
      );
      return jsonResponse(502, {
        error: 'The storytelling service is temporarily unavailable.',
        code: reason,
      });
    }
  };
}

export const handler = createLambdaHandler();
