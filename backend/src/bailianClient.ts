import type {
  BedrockClientLike,
  BedrockConverseInput,
  PhotoVisionInput,
} from './bedrockAdapter';

/**
 * Alibaba Cloud Bailian (DashScope) fallback client.
 *
 * Implements the same single-method `converse` interface as the Bedrock
 * client, so BedrockStoryModelAdapter, the Lambda handler and the
 * 3-scenario eval script work unchanged. Used when Bedrock model access
 * is unavailable (allowlisting pending); selected via MODEL_PROVIDER.
 *
 * The API key comes from the DASHSCOPE_API_KEY environment variable
 * (Lambda env / SAM NoEcho parameter). It is never read from the repo,
 * never logged, and never sent anywhere except the DashScope endpoint.
 */

export const DEFAULT_BAILIAN_MODEL_ID = 'qwen-plus';
/**
 * Qwen vision model, configured separately because the text model cannot read images.
 * Available in China (Beijing), the region behind DEFAULT_BAILIAN_BASE_URL:
 * https://help.aliyun.com/zh/model-studio/qwen3-vl-plus
 */
export const DEFAULT_BAILIAN_VISION_MODEL_ID = 'qwen3-vl-plus';
/** Caps image tokens (one per 32x32 pixels), whatever size of image a caller sends. */
const MAX_VISION_PIXELS = 1024 * 1024;
export const DEFAULT_BAILIAN_BASE_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1';

/** Model Studio's China (Beijing) hosts: https://help.aliyun.com/zh/model-studio/regions */
const BEIJING_HOST = /^https:\/\/(?:dashscope|[\w-]+\.cn-beijing\.maas)\.aliyuncs\.com(?:\/|$)/;

export interface BailianClientOptions {
  apiKey?: string;
  modelId?: string;
  /** Set to "off" to turn photo analysis off. */
  visionModelId?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

export function createBailianClient(options: BailianClientOptions = {}): BedrockClientLike {
  const apiKey = options.apiKey ?? process.env.DASHSCOPE_API_KEY;
  const modelId =
    options.modelId ?? process.env.BAILIAN_MODEL_ID ?? DEFAULT_BAILIAN_MODEL_ID;
  const visionModelId =
    options.visionModelId ||
    process.env.BAILIAN_VISION_MODEL_ID ||
    DEFAULT_BAILIAN_VISION_MODEL_ID;
  const baseUrl = (options.baseUrl ?? process.env.BAILIAN_BASE_URL ?? DEFAULT_BAILIAN_BASE_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  const complete = async (payload: unknown, signal?: AbortSignal): Promise<string> => {
    if (!apiKey) {
      throw new Error(
        'DASHSCOPE_API_KEY is not configured; cannot use the Bailian model provider.'
      );
    }
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal,
    });
    const data = (await response.json().catch(() => ({}))) as ChatCompletionResponse;
    if (!response.ok) {
      throw new Error(
        `Bailian request failed (${response.status}): ${data.error?.message ?? 'unknown error'}`
      );
    }
    return (data.choices?.[0]?.message?.content ?? '').trim();
  };

  const canSeePhotos = Boolean(apiKey) && visionModelId !== 'off';

  return {
    async converse(input: BedrockConverseInput): Promise<string> {
      const messages = [
        ...input.system.map((s) => ({ role: 'system' as const, content: s.text })),
        ...input.messages.map((m) => ({
          role: m.role,
          content: m.content.map((c) => c.text).join('\n'),
        })),
      ];
      return complete({
        // The adapter passes its configured modelId through; for Bailian
        // the env-configured Qwen model wins unless caller set a qwen id.
        model: input.modelId?.startsWith('qwen') ? input.modelId : modelId,
        messages,
        max_tokens: input.inferenceConfig.maxTokens,
        temperature: input.inferenceConfig.temperature,
      });
    },
    service: {
      name: 'Alibaba Cloud Qwen',
      location: BEIJING_HOST.test(baseUrl) ? 'mainland China (Beijing)' : undefined,
    },
    vision: canSeePhotos
      ? {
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
                response_format: { type: 'json_object' },
                // Thinking is slow, and its tokens are billed as output.
                enable_thinking: false,
                max_tokens: input.maxTokens,
                temperature: 0,
              },
              input.signal
            ),
        }
      : undefined,
  };
}
