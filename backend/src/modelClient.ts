import { createDefaultBedrockClient, type BedrockClientLike } from './bedrockAdapter';
import { createQwenClient, usWorkspaceBaseUrl } from './qwenClient';

/**
 * The model provider for this deployment, or null when AI is off.
 *
 * MODEL_PROVIDER is "qwen" (the default) or "bedrock". Qwen runs only with a key, a US
 * workspace host, and the operator's confirmation that the workspace has the United
 * States scope: the host alone does not keep data in the US. Anything missing or
 * unknown means AI is off. There is no fallback to another region or provider.
 */
export async function createModelClient(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch
): Promise<BedrockClientLike | null> {
  const provider = (env.MODEL_PROVIDER || 'qwen').trim().toLowerCase();
  if (provider === 'bedrock') return createDefaultBedrockClient(env.AWS_REGION);
  if (provider !== 'qwen') return null;

  const apiKey = env.QWEN_API_KEY?.trim();
  const baseUrl = usWorkspaceBaseUrl(env.QWEN_BASE_URL);
  const hasUsScope = env.QWEN_WORKSPACE_SCOPE?.trim().toLowerCase() === 'us';
  if (!apiKey || !baseUrl || !hasUsScope) return null;
  return createQwenClient({
    apiKey,
    baseUrl,
    modelId: env.QWEN_MODEL_ID?.trim(),
    visionModelId: env.QWEN_VISION_MODEL_ID?.trim(),
    fetchImpl,
  });
}
