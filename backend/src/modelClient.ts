import type { ModelClient } from './storyModelAdapter';
import {
  createGeminiClient,
  DEFAULT_GEMINI_MODEL_ID,
  GEMINI_PRICES,
} from './geminiClient';
import { createCallBudget, type SpendStore, type TokenPrices } from './spendLimit';

type Env = Record<string, string | undefined>;

const positiveNumber = (value: string | undefined): number | null => {
  const number = Number(value?.trim() || NaN);
  return Number.isFinite(number) && number > 0 ? number : null;
};

/**
 * Prices follow the model, so that changing it cannot leave the daily limit counting the
 * wrong money. An unknown model needs both prices in the settings.
 */
function pricesFor(modelId: string, env: Env): TokenPrices | null {
  const input = positiveNumber(env.GEMINI_INPUT_PRICE);
  const output = positiveNumber(env.GEMINI_OUTPUT_PRICE);
  if (input && output) return { input, output };
  return GEMINI_PRICES.get(modelId) ?? null;
}

/**
 * The AI for one visitor's request, or null when AI is off. It is on only with
 * - a Gemini key,
 * - the operator's confirmation that the key is on the paid tier: the API does not say, and
 *   the app tells visitors that Google does not use their words to improve its products,
 * - a daily limit in dollars, and the counter and prices that it needs.
 */
export function createModelClient(
  env: Env,
  context: { store?: SpendStore; visitorAddress?: string; fetchImpl?: typeof fetch; now?: () => Date }
): ModelClient | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey || env.GEMINI_PAID_TIER_CONFIRMED !== 'yes') return null;
  const modelId = env.GEMINI_MODEL_ID?.trim() || DEFAULT_GEMINI_MODEL_ID;
  const dailyLimitUsd = positiveNumber(env.AI_DAILY_LIMIT_USD);
  const prices = pricesFor(modelId, env);
  if (!context.store || !dailyLimitUsd || !prices) return null;
  return createGeminiClient({
    apiKey,
    modelId,
    fetchImpl: context.fetchImpl,
    budget: createCallBudget({
      store: context.store,
      dailyLimitUsd,
      prices,
      visitor: { address: context.visitorAddress || 'unknown', secret: apiKey },
      now: context.now,
    }),
  });
}
