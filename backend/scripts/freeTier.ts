/**
 * Real AI on a free-tier key, for invented content on this computer only.
 *
 * Nothing under backend/scripts is part of the Lambda, and the public build of the site
 * refuses a backend that says it is on the free tier (src/services/aiService.ts). So this
 * cannot be switched on for visitors by any setting.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createGeminiClient } from '../src/geminiClient';
import { createLambdaHandler } from '../src/handler';
import { spendingDay } from '../src/spendLimit';
import type { ModelClient } from '../src/storyModelAdapter';
import type { AiServiceInfo } from '../../src/services/aiService';
import { serveLocally, type LocalServer } from './localServer';

/** True on the free tier: https://ai.google.dev/gemini-api/terms#data-use-unpaid */
export const FREE_TIER_NOTICE =
  'Free tier: Google may use what is sent to improve its products, and people may read it. Use invented content only. For adults (18+) only.';

interface Usage {
  /** Pacific time, where Google's daily quotas reset at midnight. */
  day: string;
  calls: number;
  isUsedUp: boolean;
}

/** Counts the day's calls in a small file, so that a restart does not forget them. */
export function createCallCounter(file: string, now: () => Date = () => new Date()) {
  const read = (): Usage => {
    const fresh: Usage = { day: spendingDay(now()), calls: 0, isUsedUp: false };
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<Usage>;
      return stored.day === fresh.day && Number.isInteger(stored.calls)
        ? { ...fresh, calls: stored.calls as number, isUsedUp: stored.isUsedUp === true }
        : fresh;
    } catch {
      return fresh;
    }
  };
  const write = (usage: Usage) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(usage));
  };
  return {
    read,
    addCall: () => write({ ...read(), calls: read().calls + 1 }),
    markUsedUp: () => write({ ...read(), isUsedUp: true }),
  };
}

export type CallCounter = ReturnType<typeof createCallCounter>;

/** What Google answers when a daily quota is used up, as far as the client reads it. */
const usedUpResponse = () =>
  new Response(
    JSON.stringify({ error: { details: [{ violations: [{ quotaId: 'LocalLimitPerDay' }] }] } }),
    { status: 429 }
  );

/**
 * Counts every request to Google before it is sent, photos and second tries included. After
 * Google has refused one for the day, or at the own limit, nothing more is sent that day.
 */
export function countCalls(
  fetchImpl: typeof fetch,
  counter: CallCounter,
  maxCalls = Infinity
): typeof fetch {
  return async (input, init) => {
    const { calls, isUsedUp } = counter.read();
    if (isUsedUp || calls >= maxCalls) return usedUpResponse();
    counter.addCall();
    const response = await fetchImpl(input, init);
    if (response.status === 429 && /per_?day/i.test(await response.clone().text())) {
      counter.markUsedUp();
    }
    return response;
  };
}

/** The local API on a free-tier key. The key stays in memory. */
export function startFreeTierApi(options: {
  apiKey: string;
  modelId?: string;
  port: number;
  /** The address of the local site, the only page that may use this. */
  siteOrigin: string;
  counter: CallCounter;
  maxCalls?: number;
  fetchImpl?: typeof fetch;
}): Promise<LocalServer> {
  const { apiKey, modelId, port, siteOrigin, counter, maxCalls } = options;
  const gemini = createGeminiClient({
    apiKey,
    modelId,
    fetchImpl: countCalls(options.fetchImpl ?? fetch, counter, maxCalls),
  });
  const service: Omit<AiServiceInfo, 'seesPhotos'> = {
    name: 'Google Gemini',
    dataNotice: FREE_TIER_NOTICE,
    freeTier: true,
  };
  const client: ModelClient = { ...gemini, service };
  return serveLocally({
    handle: createLambdaHandler({ getClient: async () => client, getStorage: async () => null }),
    port,
    allowedOrigin: siteOrigin,
    routes: { '/local-ai': () => ({ callsToday: counter.read().calls }) },
  });
}
