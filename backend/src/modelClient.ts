import type { ModelClient } from './storyModelAdapter';
import { createGeminiClient } from './geminiClient';

/**
 * The AI for this deployment, or null when it is off. It is on only with a Gemini key and
 * the operator's confirmation that the key is on the paid tier: the API does not say, and
 * the app tells visitors that Google does not use their words to improve its products.
 */
export function createModelClient(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch
): ModelClient | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey || env.GEMINI_PAID_TIER_CONFIRMED !== 'yes') return null;
  return createGeminiClient({ apiKey, modelId: env.GEMINI_MODEL_ID?.trim(), fetchImpl });
}
