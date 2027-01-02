import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askHidden, type KeyboardInput } from '../backend/scripts/askHidden';
import {
  countCalls,
  createCallCounter,
  FREE_TIER_NOTICE,
  startFreeTierApi,
} from '../backend/scripts/freeTier';
import type { LocalServer } from '../backend/scripts/localServer';
import { describeLocalAi } from '../src/services/localAi';
import { parseAiServiceStatus } from '../src/services/aiService';

const KEY = 'test-key-not-real';
const SITE = 'http://127.0.0.1:5173';
const OPENING = { reply: 'Where did we meet?' };

/** A stand-in for Google. No test here reaches the real one. */
const answer = (body: unknown = OPENING) =>
  new Response(
    JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(body) }] } }],
    })
  );
const dailyQuota = () =>
  new Response(
    JSON.stringify({
      error: {
        details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }],
      },
    }),
    { status: 429 }
  );

let folder: string;
let file: string;
let api: LocalServer | undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'keepsake-local-ai-'));
  file = join(folder, 'state', 'calls.json');
});
afterEach(() => {
  api?.server.close();
  api = undefined;
  rmSync(folder, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function start(fetchImpl: typeof fetch, maxCalls?: number) {
  const counter = createCallCounter(file);
  api = await startFreeTierApi({
    apiKey: KEY, port: 0, siteOrigin: SITE, counter, maxCalls, fetchImpl,
  });
  const { url } = api;
  return {
    counter,
    url,
    opening: () =>
      fetch(`${url}/opening`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE },
        body: JSON.stringify({ object: { name: 'Blue Mug', archetype: 'mug' } }),
      }),
  };
}

describe('Counting calls', () => {
  it('counts every request before it is sent, also the ones that fail', async () => {
    const counter = createCallCounter(file);
    const seen: number[] = [];
    const google = vi.fn(async () => {
      seen.push(counter.read().calls);
      if (seen.length === 2) throw new TypeError('network');
      return answer();
    });
    const call = countCalls(google as unknown as typeof fetch, counter);
    await call('https://example.test');
    await expect(call('https://example.test')).rejects.toThrow('network');
    await call('https://example.test');
    expect(seen).toEqual([1, 2, 3]);
  });

  it('survives a restart and starts again at midnight Pacific time', () => {
    let now = new Date('2027-01-03T07:59:59Z');
    createCallCounter(file, () => now).addCall();
    expect(createCallCounter(file, () => now).read().calls).toBe(1);
    now = new Date('2027-01-03T08:00:00Z');
    expect(createCallCounter(file, () => now).read().calls).toBe(0);
  });

  it('stops for the day once Google says the quota is used up', async () => {
    const counter = createCallCounter(file);
    const google = vi.fn(async () => dailyQuota());
    await countCalls(google as unknown as typeof fetch, counter)('https://example.test');
    // Another program start on the same day.
    const again = countCalls(google as unknown as typeof fetch, createCallCounter(file));
    expect((await again('https://example.test')).status).toBe(429);
    expect(google).toHaveBeenCalledTimes(1);
    expect(counter.read().calls).toBe(1);
  });

  it('does not stop for the day after a busy minute', async () => {
    const counter = createCallCounter(file);
    const google = vi.fn(async () => new Response('{}', { status: 429 }));
    const call = countCalls(google as unknown as typeof fetch, counter);
    await call('https://example.test');
    await call('https://example.test');
    expect(google).toHaveBeenCalledTimes(2);
  });
});

describe('The local API', () => {
  it('listens on 127.0.0.1 only, and names the free tier', async () => {
    const { url } = await start(vi.fn(async () => answer()) as unknown as typeof fetch);
    expect(api?.server.address()).toMatchObject({ address: '127.0.0.1' });
    const service = await (await fetch(`${url}/ai-service`)).json();
    expect(service).toMatchObject({ name: 'Google Gemini', freeTier: true, seesPhotos: true });
    expect(service.dataNotice).toBe(FREE_TIER_NOTICE);
    expect(FREE_TIER_NOTICE).not.toMatch(/paid|does not use/i);
  });

  it('sends one request to Google, counts it, and writes the key nowhere', async () => {
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')];
    const google = vi.fn(async () => answer());
    const { opening, url } = await start(google as unknown as typeof fetch);
    expect((await opening()).status).toBe(200);
    expect(await (await fetch(`${url}/local-ai`)).json()).toEqual({
      callsToday: 1,
    });
    expect(google).toHaveBeenCalledTimes(1);
    for (const [address] of google.mock.calls as unknown as Array<[string]>) {
      expect(address).not.toContain(KEY);
    }
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(KEY);
    for (const name of readdirSync(join(folder, 'state'))) {
      expect(readFileSync(join(folder, 'state', name), 'utf8')).not.toContain(KEY);
    }
  });

  it('calls nobody after its own limit, and says the quota is used up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const google = vi.fn(async () => answer());
    const { opening, counter } = await start(google as unknown as typeof fetch, 1);
    counter.addCall();
    const body = await (await opening()).text();
    expect(google).not.toHaveBeenCalled();
    expect(body).toContain('quota_used_up');
  });

  it('has a limit without being asked for one', () => {
    const source = readFileSync('backend/scripts/local-ai.ts', 'utf8');
    expect(source).toMatch(/const DEFAULT_MAX_CALLS = 200;/);
    expect(source).toMatch(/limit === undefined \? DEFAULT_MAX_CALLS/);
  });

  it('is not the only local server that refuses other websites: dev:api does too', () => {
    const source = readFileSync('backend/scripts/local-api.ts', 'utf8');
    expect(source).toMatch(/serveLocally\(\{ handle, port, allowedOrigin \}\)/);
  });

  it('refuses other websites', async () => {
    const google = vi.fn(async () => answer());
    const { url } = await start(google as unknown as typeof fetch);
    const response = await fetch(`${url}/opening`, {
      method: 'POST',
      headers: { Origin: 'https://example.com' },
      body: '{}',
    });
    expect(response.status).toBe(403);
    expect(google).not.toHaveBeenCalled();
  });
});

describe('The free tier stays on this computer', () => {
  const freeTier = {
    available: true, name: 'Google Gemini', dataNotice: FREE_TIER_NOTICE, seesPhotos: true, freeTier: true,
  };

  it('is refused by the site unless the local mode allows it', () => {
    expect(parseAiServiceStatus(freeTier)).toBeNull();
    expect(parseAiServiceStatus(freeTier, { allowFreeTier: false })).toBeNull();
    expect(parseAiServiceStatus(freeTier, { allowFreeTier: true })).toMatchObject({ freeTier: true });
  });

  it('is allowed only behind the flag that is always off in a build', () => {
    const engine = readFileSync('src/services/aiEngine.ts', 'utf8');
    expect(engine).toMatch(/allowFreeTier:\s*import\.meta\.env\.DEV && /);
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app).toMatch(/import\.meta\.env\.DEV && import\.meta\.env\.VITE_KEEPSAKE_LOCAL_AI/);
  });

  it('is not part of the Lambda', () => {
    for (const name of readdirSync('backend/src')) {
      const source = readFileSync(join('backend/src', name), 'utf8');
      expect(source, name).not.toMatch(/freeTier|scripts\//);
    }
  });

  it('says what the page must say', () => {
    expect(describeLocalAi(7)).toBe('Free tier: use invented content only. Calls used today: 7.');
  });
});

describe('Asking for the key', () => {
  function keyboard(isTTY = true) {
    let listener: ((chunk: string) => void) | null = null;
    const raw: boolean[] = [];
    const input: KeyboardInput = {
      isTTY,
      setRawMode: (isRaw) => raw.push(isRaw),
      on: (_event, fn) => (listener = fn),
      off: () => (listener = null),
      resume: () => {},
      pause: () => {},
    };
    return { input, raw, type: (text: string) => listener?.(text) };
  }

  it('shows nothing of what is typed or pasted', async () => {
    const { input, raw, type } = keyboard();
    let shown = '';
    const asked = askHidden('Key: ', input, { write: (text) => (shown += text) });
    type('abX');
    type('\u007f');
    type('cd\r');
    expect(await asked).toBe('abcd');
    expect(shown).toBe('Key: \n');
    expect(raw).toEqual([true, false]);
  });

  it('refuses a key that is not typed', async () => {
    await expect(askHidden('Key: ', keyboard(false).input)).rejects.toThrow('terminal window');
  });
});
