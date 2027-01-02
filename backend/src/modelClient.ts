import { createDefaultBedrockClient, type BedrockClientLike } from './bedrockAdapter';
import { createGeminiClient } from './geminiClient';

/**
 * The model provider for this deployment, or null when AI is off.
 *
 * MODEL_PROVIDER is "gemini" (the default) or "bedrock". Gemini without a key, or a
 * provider this version does not know, means AI is off. Nothing falls through to
 * another provider, so user data cannot go somewhere the operator did not choose.
 */
export async function createModelClient(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch
): Promise<BedrockClientLike | null> {
  const provider = (env.MODEL_PROVIDER || 'gemini').trim().toLowerCase();
  if (provider === 'bedrock') return createDefaultBedrockClient(env.AWS_REGION);
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (provider !== 'gemini' || !apiKey) return null;
  return createGeminiClient({ apiKey, modelId: env.GEMINI_MODEL_ID?.trim(), fetchImpl });
}
