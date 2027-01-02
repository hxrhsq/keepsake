import type {
  ModelClient,
  ModelTextInput,
  PhotoVisionInput,
} from './storyModelAdapter';
import { ModelProviderError, type ModelFailureReason } from './modelProviderError';
import { PHOTO_DETAILS_SCHEMA, type JsonSchema } from './responseSchemas';
import type { CallBudget, TokenCount, TokenPrices } from './spendLimit';

/**
 * Google Gemini client.
 *
 * Uses generateContent, which keeps no conversation state, and sends store: false.
 * Without that, projects created since 26 October 2026 log every request by default:
 * https://ai.google.dev/gemini-api/docs/logs-datasets
 *
 * The key comes from GEMINI_API_KEY (a SAM NoEcho parameter) and travels only in the
 * x-goog-api-key header. It must belong to a project with billing enabled; see
 * docs/AWS_DEPLOYMENT.md for why the unpaid tier is not supported.
 */
export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.5-flash-lite';
/**
 * Paid-tier prices of the models this app was written for, thinking included, as of
 * 2 January 2027: https://ai.google.dev/gemini-api/docs/pricing
 * Both take images at the same resolution and support the minimal thinking level.
 */
export const GEMINI_PRICES: ReadonlyMap<string, TokenPrices> = new Map([
  ['gemini-3.5-flash-lite', { input: 0.3, output: 2.5 }],
  ['gemini-3.6-flash', { input: 1.5, output: 7.5 }],
]);
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * maxOutputTokens counts thinking as well as the answer, and thinking cannot be turned
 * off on this model, so it gets room of its own on top of the answer's limit:
 * https://ai.google.dev/gemini-api/docs/thinking#token-limits
 */
export const THINKING_HEADROOM_TOKENS = 2_048;

/** The most one image counts for these models at the default resolution: https://ai.google.dev/gemini-api/docs/media-resolution#token-counts */
const MAX_IMAGE_TOKENS = 1_120;
/** For what Google adds around the parts of a request. */
const EXTRA_INPUT_TOKENS = 100;

const CONTENT_STOPS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'LANGUAGE',
  'ESCALATION',
]);

interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType: string; data: string };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export interface GeminiClientOptions {
  apiKey: string;
  modelId?: string;
  /** Asked before every call. The app always sets it; see modelClient.ts. */
  budget?: CallBudget;
  fetchImpl?: typeof fetch;
}

/**
 * True when a 429 is about a daily quota. Google names the quota it hit, for example
 * "GenerateRequestsPerDayPerProjectPerModel-FreeTier". Its docs do not list these names,
 * so anything else counts as a short limit. retryDelay is no help: a daily limit has
 * been seen with "34s".
 */
function isDailyQuota(body: unknown): boolean {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return false;
  return details
    .flatMap((detail) => (Array.isArray(detail?.violations) ? detail.violations : []))
    .some((violation) => /per_?day/i.test(String(violation?.quotaId ?? '')));
}

function reasonForStatus(status: number): ModelFailureReason {
  if (status === 401 || status === 402 || status === 403) return 'key_or_billing';
  return status >= 500 ? 'provider_unavailable' : 'request_rejected';
}

/** What Google counted, or null. Without it, the full reservation stays. */
function readUsage({ usageMetadata: usage }: GeminiResponse): TokenCount | null {
  if (typeof usage?.promptTokenCount !== 'number') return null;
  return {
    input: usage.promptTokenCount,
    output: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
  };
}

/** Returns the complete answer text, or throws: a partial answer is never passed on. */
function readAnswer(data: GeminiResponse): string {
  const candidate = data.candidates?.[0];
  if (!candidate) {
    const blockReason = data.promptFeedback?.blockReason;
    throw new ModelProviderError(blockReason ? 'content_blocked' : 'empty_answer');
  }
  const { finishReason } = candidate;
  if (finishReason !== 'STOP') {
    if (finishReason === 'MAX_TOKENS' || finishReason === 'CONTINUATION') {
      throw new ModelProviderError('truncated');
    }
    throw new ModelProviderError(
      CONTENT_STOPS.has(finishReason ?? '') ? 'content_blocked' : 'stopped_early'
    );
  }
  const answer = (candidate.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  if (!answer) throw new ModelProviderError('empty_answer');
  return answer;
}

export function createGeminiClient(options: GeminiClientOptions): ModelClient {
  const { apiKey, budget } = options;
  const modelId = options.modelId || DEFAULT_GEMINI_MODEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;

  const generate = async (params: {
    system: string;
    contents: GeminiContent[];
    maxAnswerTokens: number;
    schema?: JsonSchema;
    signal: AbortSignal;
  }): Promise<string> => {
    // Gemini answers 400 when the last turn is the model's own.
    if (params.contents.at(-1)?.role !== 'user') {
      throw new ModelProviderError('request_rejected');
    }
    const maxOutputTokens = params.maxAnswerTokens + THINKING_HEADROOM_TOKENS;
    const parts = params.contents.flatMap((c) => c.parts);
    const text = [params.system, JSON.stringify(params.schema ?? {}), ...parts.map((p) => p.text ?? '')];
    const booking = await budget?.reserve({
      // A token is at least one byte, so this cannot be too low.
      input:
        Buffer.byteLength(text.join('\n')) +
        parts.filter((p) => p.inlineData).length * MAX_IMAGE_TOKENS +
        EXTRA_INPUT_TOKENS,
      output: maxOutputTokens,
    });

    let response: Response;
    let data: GeminiResponse;
    try {
      response = await fetchImpl(`${GEMINI_BASE_URL}/${encodeURIComponent(modelId)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: params.system }] },
          contents: params.contents,
          // Overrides the project's own logging setting. Google's abuse monitoring still applies.
          store: false,
          // No temperature or top_p: this model ignores them, and later ones may reject them.
          generationConfig: {
            maxOutputTokens,
            thinkingConfig: { thinkingLevel: 'MINIMAL' },
            responseFormat: {
              text: {
                mimeType: 'APPLICATION_JSON',
                ...(params.schema ? { schema: params.schema } : {}),
              },
            },
          },
        }),
        // A redirect could carry the key and the photo to another host.
        redirect: 'error',
        signal: params.signal,
      });
      // Google does not bill 4xx and 5xx answers. Without an answer nobody knows, so a
      // timeout or a network error keeps the full reservation.
      // https://ai.google.dev/gemini-api/docs/billing#am-i-charged-for-failed-requests
      if (!response.ok) await booking?.correct({ input: 0, output: 0 });
      // An error body can quote the request. It is read only for the quota's name.
      if (response.status === 429) {
        const body: unknown = await response.json().catch(() => null);
        throw new ModelProviderError(isDailyQuota(body) ? 'quota_used_up' : 'rate_limited', 429);
      }
      if (!response.ok) {
        throw new ModelProviderError(reasonForStatus(response.status), response.status);
      }
      data = (await response.json()) as GeminiResponse;
    } catch (err) {
      if (err instanceof ModelProviderError) throw err;
      if (params.signal.aborted) throw new ModelProviderError('timeout');
      throw new ModelProviderError(err instanceof SyntaxError ? 'empty_answer' : 'network');
    }
    const usage = readUsage(data);
    if (usage) await booking?.correct(usage);
    return readAnswer(data);
  };

  return {
    service: {
      name: 'Google Gemini',
      // Names no place: the paid terms allow caching "in any country in which Google or its
      // agents maintain facilities". https://ai.google.dev/gemini-api/terms#data-use-paid
      // The 55 days are from https://ai.google.dev/gemini-api/docs/usage-policies
      dataNotice:
        'Google says it keeps this for 55 days to check for misuse, and does not use what is sent on its paid tier to improve its products. For adults (18+) only.',
    },
    converse: (input: ModelTextInput) =>
      generate({
        system: input.system.map((s) => s.text).join('\n\n'),
        contents: input.messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: m.content.map((c) => ({ text: c.text })),
        })),
        maxAnswerTokens: input.maxTokens,
        schema: input.responseSchema,
        signal: AbortSignal.timeout(input.timeoutMs),
      }),
    vision: {
      describePhoto: (input: PhotoVisionInput) =>
        generate({
          system: input.systemPrompt,
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: input.image.mimeType, data: input.image.base64 } },
                { text: input.userText },
              ],
            },
          ],
          maxAnswerTokens: input.maxTokens,
          schema: PHOTO_DETAILS_SCHEMA,
          signal: input.signal,
        }),
    },
  };
}
