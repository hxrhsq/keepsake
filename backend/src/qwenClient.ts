import type {
  BedrockClientLike,
  BedrockConverseInput,
  PhotoVisionInput,
} from './bedrockAdapter';
import { ModelProviderError, type ModelFailureReason } from './modelProviderError';

/**
 * Alibaba Cloud Qwen, in the US (Virginia) region only, behind the same interface as
 * Bedrock. See docs/AWS_DEPLOYMENT.md for the workspace setting this depends on.
 */
export const DEFAULT_QWEN_MODEL_ID = 'qwen3.8-flash';

/** Two calls, the most any text route makes, must fit the browser's 15 second limit. */
export const QWEN_TEXT_TIMEOUT_MS = 7_000;

/**
 * Added to each answer's own limit. Alibaba warns that a tight limit cuts JSON off
 * mid-answer; this bounds the cost and still leaves ordinary answers room to finish.
 * https://www.alibabacloud.com/help/en/model-studio/json-mode
 */
const ANSWER_HEADROOM_TOKENS = 2_048;
/** Caps image tokens (one per 32x32 pixels), whatever size of image a caller sends. */
const MAX_VISION_PIXELS = 1024 * 1024;

/**
 * Returns the base URL if it is a US (Virginia) workspace host, otherwise null.
 *
 * An allowlist: every other host, in any region, is refused. The shared
 * dashscope-us.aliyuncs.com host is refused too, because it accepts keys from every
 * workspace, including ones whose inference may run in China.
 * https://www.alibabacloud.com/help/en/model-studio/usa-virginia-global
 */
export function usWorkspaceBaseUrl(input: string | undefined): string | null {
  const value = (input ?? '').trim().replace(/\/$/, '');
  const match =
    /^https:\/\/([a-z0-9][a-z0-9-]{1,62})\.us-east-1\.maas\.aliyuncs\.com\/compatible-mode\/v1$/.exec(value);
  return match && match[1] !== 'trial' ? value : null;
}

interface ChatCompletion {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
}

export interface QwenClientOptions {
  apiKey: string;
  /** Must come from usWorkspaceBaseUrl. */
  baseUrl: string;
  modelId?: string;
  visionModelId?: string;
  fetchImpl?: typeof fetch;
  textTimeoutMs?: number;
}

/** Reads only the provider's error code, never its message, which can quote the request. */
async function reasonForFailure(response: Response): Promise<ModelFailureReason> {
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
    error?: { code?: unknown };
  } | null;
  const code = String(body?.error?.code ?? body?.code ?? '').toLowerCase();
  if (/data_?inspection_?failed/.test(code)) return 'content_blocked';
  if (code === 'arrearage') return 'key_or_billing';
  if (response.status === 429) return 'rate_limited';
  if (response.status === 401 || response.status === 403) return 'key_or_billing';
  return response.status >= 500 ? 'provider_unavailable' : 'request_rejected';
}

/** Returns the complete answer text, or throws: a partial answer is never passed on. */
function readAnswer(data: ChatCompletion): string {
  const choice = data.choices?.[0];
  if (!choice) throw new ModelProviderError('empty_answer');
  if (choice.finish_reason === 'length') throw new ModelProviderError('truncated');
  if (choice.finish_reason === 'content_filter') throw new ModelProviderError('content_blocked');
  if (choice.finish_reason !== 'stop') throw new ModelProviderError('stopped_early');
  const answer = choice.message?.content?.trim();
  if (!answer) throw new ModelProviderError('empty_answer');
  return answer;
}

export function createQwenClient(options: QwenClientOptions): BedrockClientLike {
  const baseUrl = usWorkspaceBaseUrl(options.baseUrl);
  if (!baseUrl) throw new Error('The Qwen base URL is not a US (Virginia) workspace host.');
  const { apiKey } = options;
  const modelId = options.modelId || DEFAULT_QWEN_MODEL_ID;
  const visionModelId = options.visionModelId || DEFAULT_QWEN_MODEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;
  const textTimeoutMs = options.textTimeoutMs ?? QWEN_TEXT_TIMEOUT_MS;

  const complete = async (payload: Record<string, unknown>, signal: AbortSignal) => {
    try {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          ...payload,
          // On by default for this model; slower, and billed as output.
          // https://www.alibabacloud.com/help/en/model-studio/deep-thinking
          enable_thinking: false,
        }),
        // Following a redirect could carry the photo to a host outside the allowlist.
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        throw new ModelProviderError(await reasonForFailure(response), response.status);
      }
      return readAnswer((await response.json()) as ChatCompletion);
    } catch (err) {
      if (err instanceof ModelProviderError) throw err;
      if (signal.aborted) throw new ModelProviderError('timeout');
      throw new ModelProviderError(err instanceof SyntaxError ? 'empty_answer' : 'network');
    }
  };

  return {
    service: {
      name: 'Alibaba Cloud Qwen',
      // Attributed, because the documentation says this and the contract does not promise
      // it; see docs/AWS_DEPLOYMENT.md. Right only for a workspace with the United States
      // scope, which createModelClient requires the operator to confirm.
      // https://www.alibabacloud.com/help/en/model-studio/data-retention-policy
      // https://www.alibabacloud.com/help/en/model-studio/privacy-notice
      dataNotice:
        'Alibaba Cloud says it processes this in the United States, normally keeps it for up to 30 days, and does not train models on it. For adults (18+) only.',
    },
    converse: (input: BedrockConverseInput) =>
      complete(
        {
          model: modelId,
          messages: [
            ...input.system.map((s) => ({ role: 'system', content: s.text })),
            ...input.messages.map((m) => ({
              role: m.role,
              content: m.content.map((c) => c.text).join('\n'),
            })),
          ],
          response_format: input.responseSchema
            ? {
                type: 'json_schema',
                json_schema: { name: 'answer', strict: true, schema: input.responseSchema },
              }
            : { type: 'json_object' },
          max_completion_tokens: input.inferenceConfig.maxTokens + ANSWER_HEADROOM_TOKENS,
          temperature: input.inferenceConfig.temperature,
        },
        AbortSignal.timeout(textTimeoutMs)
      ),
    vision: {
      describePhoto: (input: PhotoVisionInput) =>
        complete(
          {
            model: visionModelId,
            messages: [
              { role: 'system', content: input.systemPrompt },
              {
                role: 'user',
                content: [
                  {
                    type: 'image_url',
                    image_url: {
                      url: `data:${input.image.mimeType};base64,${input.image.base64}`,
                    },
                    max_pixels: MAX_VISION_PIXELS,
                  },
                  { type: 'text', text: input.userText },
                ],
              },
            ],
            // A schema is not enforced when the request has an image, so ask for plain JSON.
            response_format: { type: 'json_object' },
            max_completion_tokens: input.maxTokens + ANSWER_HEADROOM_TOKENS,
            temperature: 0,
          },
          input.signal
        ),
    },
  };
}
