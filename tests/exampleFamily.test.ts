import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLE_FAMILY_STORY } from '../src/data/exampleFamilyStory';
import { EXAMPLE_OBJECT, EXAMPLE_STORY, EXAMPLE_STORY_PROVENANCE_LINES } from '../src/data/exampleStory';
import { buildExampleStory, EXAMPLE_VISITOR_ID, exampleStore, parseVisitorMemory } from '../src/services/exampleFamily';
import { isFictionalExample } from '../src/services/familyArchive';
import { parseFamilyRoute } from '../src/services/familyRoute';
import { splitIntoLines } from '../src/services/storyLines';
import type { KeepsakeStory } from '../src/types/keepsake';

/** Just enough of localStorage; `isFull` makes writes fail the way a full browser does. */
function fakeBrowser() {
  const items = new Map<string, string>();
  const state = { isFull: false };
  const localStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (state.isFull) throw new DOMException('full', 'QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  return { items, state, localStorage };
}

describe('the example family story', () => {
  const storyLines = [
    ...splitIntoLines(EXAMPLE_FAMILY_STORY.introduction),
    ...splitIntoLines(EXAMPLE_FAMILY_STORY.body),
  ];

  it('tells the same story as the example card, without the source labels', () => {
    expect(EXAMPLE_FAMILY_STORY.title).toBe(EXAMPLE_STORY.title);
    expect(EXAMPLE_FAMILY_STORY.imageUrl).toBe(EXAMPLE_OBJECT.imageUrl);
    expect(EXAMPLE_FAMILY_STORY.body.split('\n\n')).toEqual(EXAMPLE_STORY_PROVENANCE_LINES.map((l) => l.text));
    expect(EXAMPLE_FAMILY_STORY.body).not.toContain('[');
  });

  it('pins only whole lines of the story, as the database requires of real memories', () => {
    const quotes = EXAMPLE_FAMILY_STORY.contributions.flatMap((c) => c.quotedLine ?? []);
    expect(quotes).toHaveLength(2);
    for (const quote of quotes) expect(storyLines).toContain(quote);
  });

  it('has a named member behind every memory, and no memory in the owner’s name', () => {
    const members = new Map(EXAMPLE_FAMILY_STORY.members.map((m) => [m.userId, m.displayName]));
    for (const c of EXAMPLE_FAMILY_STORY.contributions) {
      expect(members.has(c.authorId)).toBe(true);
      expect(c.authorId).not.toBe(EXAMPLE_FAMILY_STORY.ownerId);
    }
    expect(new Set(members.values()).size).toBe(members.size);
    expect([...members.values()]).not.toContain(EXAMPLE_FAMILY_STORY.ownerName);
  });

  it('gives every voice an adult’s age, because the site is for adults only', () => {
    const memories = Object.fromEntries(EXAMPLE_FAMILY_STORY.contributions.map((c) => [c.authorId, c.body]));
    expect(memories['example-helen']).toContain('For sixty years');
    expect(memories['example-helen']).toContain('Nora is forty-five now');
    expect(memories['example-frank']).toContain('at seventy-one');
    expect(memories['example-ines']).toContain('I’m forty-two now');
    expect(EXAMPLE_FAMILY_STORY.ownerName).toBe('Nora');
    expect(EXAMPLE_FAMILY_STORY.contributions).toHaveLength(3);
  });

  it('opens from its own link, with no account and no backend', () => {
    expect(parseFamilyRoute('#family/example')).toEqual({ kind: 'example' });
  });

  it('has no invites and no owner’s view for the visitor', () => {
    const story = buildExampleStory(null);
    expect(story.ownerId).not.toBe(EXAMPLE_VISITOR_ID);
    expect(story.invites).toEqual([]);
    expect(story.members.filter((m) => m.userId === EXAMPLE_VISITOR_ID)).toHaveLength(1);
  });
});

describe('a visitor’s memory on the example', () => {
  const browser = fakeBrowser();
  const request = vi.fn(() => Promise.reject(new Error('no request expected')));

  beforeEach(() => {
    browser.items.clear();
    browser.state.isFull = false;
    request.mockClear();
    vi.stubGlobal('window', { localStorage: browser.localStorage });
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('XMLHttpRequest', request);
    vi.stubGlobal('WebSocket', request);
    vi.stubGlobal('navigator', { sendBeacon: request });
  });
  afterEach(() => vi.unstubAllGlobals());

  const mine = async () => (await exampleStore.load()).contributions.filter((c) => c.authorId === EXAMPLE_VISITOR_ID);

  it('is kept exactly as typed, edited and deleted, without a single request', async () => {
    const words = '  He was MINE.\n\n\tOnly for a week 🐻  ';
    await exampleStore.saveMemory(null, words, EXAMPLE_STORY_PROVENANCE_LINES[0].text);
    const [saved] = await mine();
    expect(saved.body).toBe(words);
    expect(saved.quotedLine).toBe(EXAMPLE_STORY_PROVENANCE_LINES[0].text);

    await exampleStore.saveMemory(saved, 'Two weeks.', null);
    const [edited, ...rest] = await mine();
    expect(rest).toEqual([]);
    expect(edited).toMatchObject({ body: 'Two weeks.', quotedLine: null, createdAt: saved.createdAt });

    await exampleStore.deleteMemory(edited.id);
    expect(await mine()).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('leaves the invented memories and the visitor’s own saved stories alone', async () => {
    browser.items.set('keepsake.saved_stories.v1', '[]');
    await exampleStore.saveMemory(null, 'Hello', null);
    const story = await exampleStore.load();
    expect(story.contributions.slice(0, 3)).toEqual(EXAMPLE_FAMILY_STORY.contributions);
    expect(browser.items.get('keepsake.saved_stories.v1')).toBe('[]');
    expect(browser.items.size).toBe(2);
  });

  it('says so when the browser couldn’t keep it', async () => {
    browser.state.isFull = true;
    await expect(exampleStore.saveMemory(null, 'Hello', null)).rejects.toMatchObject({ code: 'not_kept' });
  });

  it('ignores stored data it can’t read', () => {
    for (const bad of [null, '', 'x', '[]', '{}', '{"body":"  "}', '{"body":"a"}', '{"body":1,"createdAt":"a","updatedAt":"b"}']) {
      expect(parseVisitorMemory(bad)).toBeNull();
    }
  });
});

describe('keeping the example out of the real archive', () => {
  const ownStory: KeepsakeStory = {
    ...EXAMPLE_STORY,
    id: 'story-1',
    objectId: 'childhood-toy',
    conversation: [{ id: 'msg-1', sender: 'person', text: 'Mine.', timestamp: EXAMPLE_STORY.createdAt }],
    isDemo: undefined,
  };

  it('recognizes the bear, the family story and the earlier sewing machine by any of their ids', () => {
    for (const change of [
      { id: EXAMPLE_STORY.id },
      { id: EXAMPLE_FAMILY_STORY.localId },
      { id: 'example-story-rose-singer' },
      { objectId: 'demo-teddy-bear' },
      { objectId: 'demo-singer-sewing-machine' },
      { conversation: EXAMPLE_STORY.conversation },
    ]) {
      expect(isFictionalExample({ ...ownStory, ...change })).toBe(true);
    }
  });

  it('lets a person keep a story about their own teddy bear', () => {
    expect(isFictionalExample(ownStory)).toBe(false);
  });
});
