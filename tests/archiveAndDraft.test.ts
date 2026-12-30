import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_FORMAT,
  buildArchive,
  buildStoryMarkdown,
  createCollectionZip,
  dataUrlToBytes,
  parseArchiveJson,
  readStoriesFromArchiveFile,
  sanitizeImportedStory,
  storySlug,
} from '../src/services/archiveExport';
import { isValidInterviewDraft } from '../src/services/draftStore';
import { loadSavedStories, mergeImportedStories } from '../src/services/storage';
import type { KeepsakeStory } from '../src/types/keepsake';

const BASE_STORY: KeepsakeStory = {
  id: 'story-alpha',
  objectId: 'obj-1',
  objectName: 'Pocket Watch',
  imageUrl: '/images/pocket-watch.jpg',
  title: 'The watch that kept time',
  introduction: 'A watch with a story.',
  body: 'My dad gave me this watch in Portland in 2015.',
  people: ['My dad'],
  places: ['Portland'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  conversation: [
    { id: 'p1', sender: 'person', text: 'My dad gave me this watch in Portland in 2015.', timestamp: '2026-01-01T00:01:00.000Z' },
  ],
  engineMode: 'contextual-simulation',
  hasManualEdits: false,
  memoryRecord: {
    confirmedPeople: [
      {
        value: 'My dad',
        excerpt: 'My dad gave me this watch in Portland in 2015.',
        sourceMessageId: 'p1',
        confidence: 'confirmed',
      },
    ],
    confirmedRelationships: [],
    confirmedLocations: [
      {
        value: 'Portland',
        excerpt: 'My dad gave me this watch in Portland in 2015.',
        sourceMessageId: 'p1',
        confidence: 'confirmed',
      },
    ],
    confirmedEvents: [],
    confirmedDates: [],
    directStatements: [
      { messageId: 'p1', text: 'My dad gave me this watch in Portland in 2015.' },
    ],
    uncertainDetails: [],
    userCorrections: [],
  },
};

function stubMemoryLocalStorage() {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    removeItem: (k: string) => {
      data.delete(k);
    },
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
  vi.stubGlobal('window', { localStorage: storage });
  return storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Feature 3 · Archive export', () => {
  it('builds readable Markdown that carries the source of each fact', () => {
    const markdown = buildStoryMarkdown(BASE_STORY);

    expect(markdown).toContain('# The watch that kept time');
    expect(markdown).toContain('My dad gave me this watch in Portland in 2015.');
    expect(markdown).toContain('## Where these details came from');
    expect(markdown).toContain('**My dad**');
    expect(markdown).toContain('your answer #1');
  });

  it('round-trips through the archive envelope', () => {
    const archive = buildArchive([BASE_STORY]);
    expect(archive.format).toBe(ARCHIVE_FORMAT);

    const parsed = parseArchiveJson(JSON.parse(JSON.stringify(archive)));
    expect(parsed).toHaveLength(1);
    expect(parsed?.[0].id).toBe('story-alpha');
    expect(parsed?.[0].conversation).toHaveLength(1);
  });

  it('strips cloud-sync fields and expiring remote URLs on import', () => {
    const imported = sanitizeImportedStory({
      ...BASE_STORY,
      imageUrl: 'https://s3.example.com/presigned?sig=1',
      cloudImageKey: 'client-abc/photos/story-alpha.jpg',
      cloudImageDataSignature: 'abc123',
      cloudSyncedAt: '2026-01-03T00:00:00.000Z',
    });

    expect(imported).not.toBeNull();
    expect(imported?.imageUrl).toBe('');
    expect(imported?.cloudImageKey).toBeUndefined();
    expect(imported?.cloudImageDataSignature).toBeUndefined();
    expect(imported?.cloudSyncedAt).toBeUndefined();
  });

  it('rejects malformed stories and archives', () => {
    expect(sanitizeImportedStory({ title: 'no body' })).toBeNull();
    expect(sanitizeImportedStory(null)).toBeNull();
    expect(parseArchiveJson({ format: ARCHIVE_FORMAT, stories: 'nope' })).toBeNull();
    expect(parseArchiveJson({ format: ARCHIVE_FORMAT, stories: [{ title: 'x' }] })).toBeNull();
  });

  it('keeps only safe image URLs and generates an id when the id is unsafe', () => {
    const kept = sanitizeImportedStory({
      ...BASE_STORY,
      imageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    });
    expect(kept?.imageUrl.startsWith('data:image/jpeg;base64,')).toBe(true);

    const unsafeId = sanitizeImportedStory({ ...BASE_STORY, id: '../etc/passwd' });
    expect(unsafeId?.id).toMatch(/^story-/);
  });

  it('decodes data-URL photos for the zip bundle', () => {
    const decoded = dataUrlToBytes('data:image/png;base64,iVBORw0KGgo=');
    expect(decoded?.extension).toBe('png');
    expect(decoded?.bytes.length).toBeGreaterThan(0);
    expect(dataUrlToBytes('https://example.com/a.png')).toBeNull();
  });

  it('slugifies file names safely', () => {
    expect(storySlug({ ...BASE_STORY, objectName: 'My Dad’s Watch!', title: 'A/B test' })).toBe(
      'my-dad-s-watch-a-b-test'
    );
  });

  it('round-trips a zip archive and reads JSON backups', async () => {
    const zip = createCollectionZip([
      BASE_STORY,
      { ...BASE_STORY, id: 'story-beta', title: 'Second story' },
    ]);
    const bytes = await zip.generateAsync({ type: 'uint8array' });

    const fromZip = await readStoriesFromArchiveFile(
      new File([bytes], 'keepsake-archive.zip')
    );
    expect(fromZip.map((story) => story.id).sort()).toEqual(['story-alpha', 'story-beta']);

    const fromJson = await readStoriesFromArchiveFile(
      new File([JSON.stringify(buildArchive([BASE_STORY]))], 'backup.json')
    );
    expect(fromJson).toHaveLength(1);
    expect(fromJson[0].title).toBe('The watch that kept time');
  });

  it('rejects files that are not Keepsake archives', async () => {
    await expect(
      readStoriesFromArchiveFile(new File(['definitely not a zip'], 'broken.zip'))
    ).rejects.toThrow();
    await expect(
      readStoriesFromArchiveFile(new File(['{ not json'], 'broken.json'))
    ).rejects.toThrow();
  });
});

describe('Feature 3 · Archive import merge', () => {
  it('adds new stories, replaces only newer ones and skips older imports', () => {
    stubMemoryLocalStorage();
    const local: KeepsakeStory = {
      ...BASE_STORY,
      id: 'story-alpha',
      title: 'Local newer title',
      updatedAt: '2026-02-01T00:00:00.000Z',
    };
    const merge1 = mergeImportedStories([local]);
    expect(merge1.imported).toBe(1);

    const olderImport = mergeImportedStories([
      { ...BASE_STORY, title: 'Old backup title', updatedAt: '2026-01-05T00:00:00.000Z' },
    ]);
    expect(olderImport.skipped).toBe(1);
    expect(loadSavedStories()[0].title).toBe('Local newer title');

    const newerImport = mergeImportedStories([
      { ...BASE_STORY, title: 'Restored newer title', updatedAt: '2026-03-01T00:00:00.000Z' },
      { ...BASE_STORY, id: 'story-beta', title: 'Second story', updatedAt: '2026-03-01T00:00:00.000Z' },
    ]);
    expect(newerImport.updated).toBe(1);
    expect(newerImport.imported).toBe(1);

    const titles = loadSavedStories().map((s) => s.title);
    expect(titles).toContain('Restored newer title');
    expect(titles).toContain('Second story');
  });
});

describe('Feature 3 · Draft recovery validation', () => {
  it('accepts a well-formed draft and rejects broken ones', () => {
    const draft = {
      object: { id: 'obj-1', name: 'Pocket Watch' },
      messages: [
        { id: 'm1', sender: 'object', text: 'Where did I come from?', timestamp: '2026-01-01T00:00:00.000Z' },
      ],
      activeStory: null,
      factDecisions: { excluded: [], upgraded: [] },
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    expect(isValidInterviewDraft(draft)).toBe(true);
    expect(isValidInterviewDraft({ ...draft, messages: [] })).toBe(false);
    expect(isValidInterviewDraft({ ...draft, object: { id: 'obj-1' } })).toBe(false);
    expect(
      isValidInterviewDraft({
        ...draft,
        messages: [{ id: 'm1', sender: 'robot', text: 'hi' }],
      })
    ).toBe(false);
    expect(isValidInterviewDraft(null)).toBe(false);
  });
});
