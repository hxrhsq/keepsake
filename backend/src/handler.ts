import {
  BedrockStoryModelAdapter,
  createDefaultBedrockClient,
  type BedrockClientLike,
} from './bedrockAdapter';
import {
  parseAndCheckBodySize,
  RequestValidationError,
  validateExtractRequest,
  validateOpeningRequest,
  validateReplyRequest,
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
const ipBuckets = new Map<string, RateBucket>();

function isRateLimited(sourceIp: string, now = Date.now()): boolean {
  const existing = ipBuckets.get(sourceIp);
  if (!existing || existing.resetAt <= now) {
    ipBuckets.set(sourceIp, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  existing.count += 1;
  return existing.count > RATE_LIMIT_MAX_REQUESTS;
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

/**
 * Factory allowing dependency injection of a BedrockClientLike for automated testing,
 * while defaulting to IAM-authenticated Amazon Bedrock in AWS Lambda.
 */
export function createLambdaHandler(deps?: {
  getClient?: () => Promise<BedrockClientLike>;
  enableRateLimit?: boolean;
}) {
  let cachedAdapter: BedrockStoryModelAdapter | null = null;

  const getAdapter = async (): Promise<BedrockStoryModelAdapter> => {
    if (cachedAdapter) return cachedAdapter;
    const client = deps?.getClient
      ? await deps.getClient()
      : await createDefaultBedrockClient(process.env.AWS_REGION);
    cachedAdapter = new BedrockStoryModelAdapter({ client });
    return cachedAdapter;
  };

  return async function handleEvent(event: HttpApiEvent): Promise<HttpApiResult> {
    const method = (event.requestContext?.http?.method || 'POST').toUpperCase();
    const rawPath = event.rawPath || event.requestContext?.http?.path || '/';
    // Strip optional stage prefix (e.g., /prod/reply -> /reply)
    const normalizedPath = rawPath.replace(/^\/(?:prod|dev|stage|api)(?=\/)/, '');

    if (method === 'OPTIONS') {
      return { statusCode: 204, headers: corsHeaders(), body: '' };
    }

    if (method === 'GET' && normalizedPath === '/health') {
      // Never expose internal AWS config, model ARNs, or environment secrets
      return jsonResponse(200, { status: 'ok', service: 'keepsake-story-api' });
    }

    if (method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed.' });
    }

    if (deps?.enableRateLimit !== false) {
      const sourceIp = event.requestContext?.http?.sourceIp || 'unknown';
      if (isRateLimited(sourceIp)) {
        return jsonResponse(429, { error: 'Too many requests. Please try again shortly.' });
      }
    }

    try {
      const body = parseAndCheckBodySize(event.body);

      if (normalizedPath === '/opening') {
        const req = validateOpeningRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.generateOpening(req.object, req.language);
        return jsonResponse(200, result);
      }

      if (normalizedPath === '/reply') {
        const req = validateReplyRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.generateReply(req);
        return jsonResponse(200, result);
      }

      if (normalizedPath === '/story/extract') {
        const req = validateExtractRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.extractConfirmedMemory(req);
        return jsonResponse(200, result);
      }

      if (normalizedPath === '/story/synthesize') {
        const req = validateSynthesizeRequest(body);
        const adapter = await getAdapter();
        const result = await adapter.synthesizeStory(req);
        return jsonResponse(200, result);
      }

      return jsonResponse(404, { error: 'Endpoint not found.' });
    } catch (err) {
      if (err instanceof RequestValidationError) {
        return jsonResponse(err.statusCode, { error: err.message });
      }
      // Privacy & security: never log user conversation bodies or return stack traces
      console.error(
        JSON.stringify({
          event: 'keepsake_backend_error',
          route: normalizedPath,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        })
      );
      return jsonResponse(502, {
        error: 'The storytelling model is temporarily unavailable.',
      });
    }
  };
}

export const handler = createLambdaHandler();
