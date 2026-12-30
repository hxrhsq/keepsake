import {
  BedrockStoryModelAdapter,
  createDefaultBedrockClient,
  type BedrockClientLike,
} from './bedrockAdapter';
import { createCloudStorageFromEnv, type CloudStorage } from './storage';
import {
  parseAndCheckBodySize,
  RequestValidationError,
  validateExtractRequest,
  validateOpeningRequest,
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
  headers?: Record<string, string | undefined>;
  rawPath?: string;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export interface HttpApiResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface LambdaContextLike {
  getRemainingTimeInMillis?: () => number;
}

/** Delete an S3 photo without failing the primary DynamoDB operation on cleanup errors. */
async function tryDeletePhotoObject(
  photos: CloudStorage['photos'],
  objectKey: string | undefined
): Promise<void> {
  if (!objectKey || !photos.deleteObject) return;
  try {
    await photos.deleteObject(objectKey);
  } catch (err) {
    // Do not log object keys (contain clientId); only error class for observability.
    console.warn(
      JSON.stringify({
        event: 'keepsake_photo_cleanup_failed',
        errorName: err instanceof Error ? err.name : 'UnknownError',
      })
    );
  }
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_TRACKED_IPS = 10_000;
const ipBuckets = new Map<string, RateBucket>();
let lastBucketSweepAt = 0;

/** Bounded per-instance token bucket: sweeps expired keys and caps total map size. */
export function isRateLimited(sourceIp: string, now = Date.now()): boolean {
  if (now - lastBucketSweepAt >= RATE_LIMIT_WINDOW_MS || ipBuckets.size > MAX_TRACKED_IPS) {
    for (const [key, bucket] of ipBuckets) {
      if (bucket.resetAt <= now) ipBuckets.delete(key);
    }
    lastBucketSweepAt = now;
  }

  const existing = ipBuckets.get(sourceIp);
  if (existing && existing.resetAt > now) {
    existing.count += 1;
    return existing.count > RATE_LIMIT_MAX_REQUESTS;
  }

  while (ipBuckets.size >= MAX_TRACKED_IPS) {
    const oldestKey = ipBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    ipBuckets.delete(oldestKey);
  }
  ipBuckets.set(sourceIp, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  return false;
}

export function getRateLimiterStatsForTests(): { size: number } {
  return { size: ipBuckets.size };
}

export function resetRateLimiterForTests(): void {
  ipBuckets.clear();
  lastBucketSweepAt = 0;
}

const LOCAL_DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

/**
 * Returns explicit CORS origins. Wildcard '*' is never emitted by the handler:
 * if ALLOWED_ORIGIN is unset or '*', only local dev origins are accepted for
 * cross-origin browser requests. Requests without an Origin header (curl,
 * server-to-server, same-origin proxy) are not blocked by CORS checks.
 */
export function getAllowedOrigins(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.ALLOWED_ORIGIN?.trim();
  if (!raw || raw === '*') return [...LOCAL_DEV_ORIGINS];
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '*');
  return origins.length > 0 ? origins : [...LOCAL_DEV_ORIGINS];
}

function getHeader(headers: HttpApiEvent['headers'], name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function corsHeaders(requestOrigin?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Accept',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (requestOrigin && getAllowedOrigins().includes(requestOrigin)) {
    headers['Access-Control-Allow-Origin'] = requestOrigin;
  }
  return headers;
}

function jsonResponse(
  statusCode: number,
  payload: unknown,
  requestOrigin?: string,
  extraHeaders?: Record<string, string>
): HttpApiResult {
  return {
    statusCode,
    headers: { ...corsHeaders(requestOrigin), ...extraHeaders },
    body: JSON.stringify(payload),
  };
}

/**
 * Factory allowing dependency injection of BedrockClientLike and CloudStorage
 * for automated testing, while defaulting to IAM-authenticated AWS services in Lambda.
 */
export function createLambdaHandler(deps?: {
  getClient?: () => Promise<BedrockClientLike>;
  getStorage?: () => Promise<CloudStorage | null>;
  enableRateLimit?: boolean;
}) {
  let cachedAdapter: BedrockStoryModelAdapter | null = null;
  let cachedStorage: CloudStorage | null | undefined;

  const getAdapter = async (): Promise<BedrockStoryModelAdapter> => {
    if (cachedAdapter) return cachedAdapter;
    const client = deps?.getClient
      ? await deps.getClient()
      : await createDefaultBedrockClient(process.env.AWS_REGION);
    cachedAdapter = new BedrockStoryModelAdapter({ client });
    return cachedAdapter;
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

  return async function handleEvent(
    event: HttpApiEvent,
    context?: LambdaContextLike
  ): Promise<HttpApiResult> {
    const method = (event.requestContext?.http?.method || 'POST').toUpperCase();
    const rawPath = event.rawPath || event.requestContext?.http?.path || '/';
    // Strip optional stage prefix (e.g., /prod/reply -> /reply)
    const normalizedPath = rawPath.replace(/^\/(?:prod|dev|stage|api)(?=\/)/, '');
    const requestOrigin = getHeader(event.headers, 'origin');
    const originAllowed = !requestOrigin || getAllowedOrigins().includes(requestOrigin);
    const respond = (
      statusCode: number,
      payload: unknown,
      extraHeaders?: Record<string, string>
    ): HttpApiResult => jsonResponse(statusCode, payload, requestOrigin, extraHeaders);

    if (!originAllowed) {
      // Browser cross-origin requests from unapproved sites are rejected before
      // any rate limit budget or Bedrock invocation happens. Never return ACAO.
      return respond(403, { error: 'Origin not allowed.' });
    }

    if (method === 'OPTIONS') {
      return {
        statusCode: 204,
        headers: corsHeaders(requestOrigin),
        body: '',
      };
    }

    if (method === 'GET' && normalizedPath === '/health') {
      // Never expose internal AWS config, model ARNs, or environment secrets
      return respond(200, { status: 'ok', service: 'keepsake-story-api' });
    }

    if (method !== 'POST') {
      return respond(405, { error: 'Method not allowed.' });
    }

    if (deps?.enableRateLimit !== false) {
      const sourceIp = event.requestContext?.http?.sourceIp || 'unknown';
      if (isRateLimited(sourceIp)) {
        return respond(
          429,
          { error: 'Too many requests. Please try again shortly.' },
          { 'Retry-After': '60' }
        );
      }
    }

    // Abort in-flight Bedrock calls shortly before Lambda's own timeout (2s safety
    // buffer) so AWS stops billing work whose response could never be delivered.
    const deadlineMs =
      typeof context?.getRemainingTimeInMillis === 'function'
        ? context.getRemainingTimeInMillis() - 2_000
        : undefined;
    const abortController =
      typeof deadlineMs === 'number' && deadlineMs > 0 ? new AbortController() : null;
    const abortTimer =
      abortController && typeof deadlineMs === 'number'
        ? setTimeout(() => abortController.abort(), Math.max(1_000, deadlineMs))
        : null;
    const bedrockBudget = {
      signal: abortController?.signal,
      getRemainingTimeMs: context?.getRemainingTimeInMillis
        ? () => context.getRemainingTimeInMillis!()
        : undefined,
    };

    try {
      const rawBody =
        event.isBase64Encoded && event.body
          ? Buffer.from(event.body, 'base64').toString('utf8')
          : event.body;
      const body = parseAndCheckBodySize(rawBody);

      if (normalizedPath === '/opening') {
        const req = validateOpeningRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.generateOpening(req.object, req.language, bedrockBudget);
        return respond(200, result);
      }

      if (normalizedPath === '/reply') {
        const req = validateReplyRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.generateReply(req, bedrockBudget);
        return respond(200, result);
      }

      if (normalizedPath === '/story/extract') {
        const req = validateExtractRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.extractConfirmedMemory(req, bedrockBudget);
        return respond(200, result);
      }

      if (normalizedPath === '/story/synthesize') {
        const req = validateSynthesizeRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.synthesizeStory(req, bedrockBudget);
        return respond(200, result);
      }

      if (
        normalizedPath === '/photos/upload-url' ||
        normalizedPath === '/stories/save' ||
        normalizedPath === '/stories/list' ||
        normalizedPath === '/stories/delete'
      ) {
        const storage = await getStorage();
        if (!storage) {
          return respond(503, { error: 'Cloud storage is not enabled.' });
        }

        if (normalizedPath === '/photos/upload-url') {
          const req = validatePhotoUploadRequest(body);
          const presigned = await storage.photos.createUploadUrl(
            req.clientId,
            req.contentType,
            req.contentLength
          );
          return respond(200, presigned);
        }

        if (normalizedPath === '/stories/save') {
          const req = validateStorySaveRequest(body);
          const syncedAt = new Date().toISOString();
          const previous = storage.stories.getStory
            ? await storage.stories.getStory(req.clientId, req.storyId)
            : null;
          await storage.stories.putStory({
            clientId: req.clientId,
            storyId: req.storyId,
            story: { ...req.story, cloudSyncedAt: syncedAt },
            updatedAt: syncedAt,
          });
          // Clean up orphaned S3 photo when a story is replaced or switches photos.
          const previousKey =
            typeof previous?.story.cloudImageKey === 'string'
              ? previous.story.cloudImageKey
              : undefined;
          const nextKey =
            typeof req.story.cloudImageKey === 'string' ? req.story.cloudImageKey : '';
          if (previousKey && previousKey !== nextKey) {
            await tryDeletePhotoObject(storage.photos, previousKey);
          }
          return respond(200, { storyId: req.storyId, cloudSyncedAt: syncedAt });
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
          return respond(200, { stories });
        }

        if (normalizedPath === '/stories/delete') {
          const req = validateStoryDeleteRequest(body);
          const existing = storage.stories.getStory
            ? await storage.stories.getStory(req.clientId, req.storyId)
            : null;
          await storage.stories.deleteStory(req.clientId, req.storyId);
          const storedKey =
            typeof existing?.story.cloudImageKey === 'string'
              ? existing.story.cloudImageKey
              : undefined;
          await tryDeletePhotoObject(storage.photos, storedKey ?? req.cloudImageKey);
          return respond(200, { deleted: true, storyId: req.storyId });
        }
      }

      return respond(404, { error: 'Endpoint not found.' });
    } catch (err) {
      if (err instanceof RequestValidationError) {
        return respond(err.statusCode, { error: err.message });
      }
      const errorName = err instanceof Error ? err.name : 'UnknownError';
      // Privacy & security: never log user conversation bodies or return stack traces
      console.error(
        JSON.stringify({
          event: 'keepsake_backend_error',
          route: normalizedPath,
          errorName,
        })
      );
      if (errorName === 'AbortError' || errorName === 'TimeoutError') {
        return respond(504, {
          error: 'Request timed out while contacting the storytelling service.',
        });
      }
      return respond(502, {
        error: 'The storytelling service is temporarily unavailable.',
      });
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
    }
  };
}

export const handler = createLambdaHandler();
