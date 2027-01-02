import type { BedrockClientLike } from './bedrockAdapter';
import { createGeminiClient } from './geminiClient';

/**
 * The AI for this deployment, or null when it is off. Without a Gemini key it is off:
 * nothing falls through to another provider.
 */
export function createModelClient(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch
): BedrockClientLike | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return createGeminiClient({ apiKey, modelId: env.GEMINI_MODEL_ID?.trim(), fetchImpl });
}
