import type { BedrockClientLike, BedrockConverseInput } from './bedrockAdapter';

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
export const DEFAULT_BAILIAN_BASE_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1';

export interface BailianClientOptions {
  apiKey?: string;
  modelId?: string;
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
  const baseUrl = (options.baseUrl ?? process.env.BAILIAN_BASE_URL ?? DEFAULT_BAILIAN_BASE_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async converse(input: BedrockConverseInput): Promise<string> {
      if (!apiKey) {
        throw new Error(
          'DASHSCOPE_API_KEY is not configured; cannot use the Bailian model provider.'
        );
      }
      const messages = [
        ...input.system.map((s) => ({ role: 'system' as const, content: s.text })),
        ...input.messages.map((m) => ({
          role: m.role,
          content: m.content.map((c) => c.text).join('\n'),
        })),
      ];
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          // The adapter passes its configured modelId through; for Bailian
          // the env-configured Qwen model wins unless caller set a qwen id.
          model: input.modelId?.startsWith('qwen') ? input.modelId : modelId,
          messages,
          max_tokens: input.inferenceConfig.maxTokens,
          temperature: input.inferenceConfig.temperature,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as ChatCompletionResponse;
      if (!response.ok) {
        throw new Error(
          `Bailian request failed (${response.status}): ${data.error?.message ?? 'unknown error'}`
        );
      }
      return (data.choices?.[0]?.message?.content ?? '').trim();
    },
  };
}
