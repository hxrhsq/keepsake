import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { isNamedService, parseAiServiceStatus } from '../src/services/aiService';
import type { ConversationMessage, KeepsakeObject } from '../src/types/keepsake';

const SECRET = 'marigold';
const object: KeepsakeObject = {
  ...SAMPLE_OBJECTS[0],
  name: `Camera ${SECRET}`,
  userDescription: `A note about ${SECRET}.`,
};
const messages: ConversationMessage[] = [
  { id: 'u1', sender: 'person', text: `It smelled of ${SECRET}.`, timestamp: '' },
];
const NAMED = {
  available: true,
  name: 'Google Gemini',
  dataNotice: 'Kept for 55 days.',
  seesPhotos: true,
};

/** The engine with a backend that answers /ai-service as given, in order, then repeats the last. */
function engineWith(...statuses: Array<() => Response | Promise<Response>>) {
  const posts: Array<{ path: string; body: string }> = [];
  let asked = 0;
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/ai-service') {
      asked += 1;
      return statuses[Math.min(asked, statuses.length) - 1]();
    }
    posts.push({ path, body: String(init?.body) });
    return new Response(JSON.stringify({ reply: 'Hello there. Where did you find me?' }));
  });
  const engine = new ResilientStoryEngine({
    apiBaseUrl: 'https://api.example.test',
    fetchImpl: fetchImpl as unknown as typeof fetch,
    simulatorDelayMs: 0,
    preparePhoto: async () => ({ mimeType: 'image/jpeg', data: 'AAAA' }),
  });
  /** What the app does: ask, show the notice of a named service, then start. */
  const interview = async () => {
    const status = await engine.getAiService();
    engine.startInterview(isNamedService(status) ? status : null);
    await engine.observePhoto(object);
    const opening = await engine.getOpeningGreeting(object);
    const reply = await engine.generateNextReply({ object, messages });
    const story = await engine.synthesizeStory({ object, messages });
    return { opening, reply, story };
  };
  return { engine, posts, interview, asked: () => asked };
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
/** What the backend on main answers to a GET it does not know. */
const OLD_BACKEND = json({ error: 'Method not allowed.' }, 405);

describe('Nothing is sent before the backend names Google Gemini', () => {
  it.each([
    ['the old backend, without the route', OLD_BACKEND],
    ['a 404', json({ error: 'Endpoint not found.' }, 404)],
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a throttled request', json({ message: 'Too Many Requests' }, 429)],
    ['a page that is not JSON', () => new Response('<html>')],
    ['another provider', json({ ...NAMED, name: 'Alibaba Cloud Qwen' })],
    ['a name without a data notice', json({ ...NAMED, dataNotice: '' })],
    ['a name without "available"', json({ ...NAMED, available: undefined })],
    ['AI that is off', json({ available: false })],
  ])('%s: local simulation, and no word leaves the browser', async (_name, status) => {
    const { posts, interview } = engineWith(status);
    const { opening, reply, story } = await interview();
    expect(posts).toEqual([]);
    for (const result of [opening, reply, story]) {
      expect(result.activeMode).toBe('contextual-simulation');
      expect(result.fallbackNotice).toBeUndefined();
    }
  });

  it('is not enough that the backend named it: the user must have been told', async () => {
    const { engine, posts } = engineWith(json(NAMED));
    await engine.getAiService();
    await engine.getOpeningGreeting(object);
    await engine.generateNextReply({ object, messages });
    await engine.observePhoto(object);
    expect(posts).toEqual([]);
  });

  it('asks again at the next interview after a failed request', async () => {
    const { posts, interview, asked } = engineWith(json({}, 500), json(NAMED));
    await interview();
    expect(posts).toEqual([]);
    const { reply } = await interview();
    expect(reply.activeMode).toBe('live-llm');
    expect(asked()).toBe(2);
    await interview();
    expect(asked()).toBe(2);
  });

  it('does not ask again once the backend said that AI is off', async () => {
    const { interview, asked } = engineWith(json({ available: false }), json(NAMED));
    await interview();
    await interview();
    expect(asked()).toBe(1);
  });

  it('sends one request when two places ask at the same time', async () => {
    const { engine, asked } = engineWith(json(NAMED));
    await Promise.all([engine.getAiService(), engine.getAiService()]);
    expect(asked()).toBe(1);
  });

  it('keeps an interview local that started without the notice, even when a name arrives later', async () => {
    const { engine, posts } = engineWith(json(NAMED));
    engine.startInterview(null);
    await engine.getAiService();
    await engine.generateNextReply({ object, messages });
    expect(posts).toEqual([]);
  });

  it('sends the words once the named service has been shown', async () => {
    const { posts, interview } = engineWith(json(NAMED));
    await interview();
    expect(posts.map((p) => p.path)).toEqual(['/photos/observe', '/opening', '/reply', '/story/synthesize']);
    // For an object of their own, the subtitle would repeat the note.
    for (const { body } of posts) expect(body).not.toContain('"subtitle"');
  });
});

describe('The answer of /ai-service', () => {
  it('counts only with the expected name and a data notice', () => {
    expect(parseAiServiceStatus(NAMED)).toEqual({
      name: 'Google Gemini',
      dataNotice: 'Kept for 55 days.',
      seesPhotos: true,
    });
    expect(parseAiServiceStatus({ available: false })).toBe('off');
    for (const raw of [null, undefined, 'x', [], {}, { available: true }]) {
      expect(parseAiServiceStatus(raw)).toBeNull();
    }
  });
});
