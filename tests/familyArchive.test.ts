import { describe, expect, it } from 'vitest';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from '../src/data/exampleStory';
import {
  asReplacementFor,
  asSeparateCard,
  buildSnapshot,
  classifyImageUrl,
  compareBrowserCopy,
  countPeople,
  isFamilyArchiveConfigured,
  isFictionalExample,
  joinNames,
  readAllPages,
  restoreStory,
  saveStoryToArchive,
  splitIntoLines,
  toArchiveError,
  UNREACHABLE_MESSAGE,
} from '../src/services/familyArchive';
import { buildInviteUrl, parseFamilyRoute, parseInviteToken } from '../src/services/familyRoute';
import type { KeepsakeStory } from '../src/types/keepsake';

const TOKEN = 'ab'.repeat(32);
const STORY_ID = '0b2f8f0e-5d0c-4f0e-9a51-0f4f6a1c2d3e';

const story: KeepsakeStory = {
  id: 'story-1',
  objectId: 'old-camera',
  objectName: 'Old camera',
  imageUrl: 'data:image/jpeg;base64,AAAA',
  title: 'The camera from Big Sur',
  introduction: 'It went everywhere.',
  body: 'It rained the whole week. I kept it under my coat.\n\nMy brother laughed.',
  people: ['My brother'],
  places: ['Big Sur'],
  createdAt: '2027-01-01T10:00:00.000Z',
  updatedAt: '2027-01-01T11:00:00.000Z',
  conversation: [{ id: 'm1', sender: 'person', text: 'It rained.', timestamp: '2027-01-01T10:00:00.000Z' }],
  engineMode: 'contextual-simulation',
  cloudImageKey: 'photos/anonymous-client-id/photo.jpg',
  cloudSyncedAt: '2027-01-01T11:00:00.000Z',
};

describe('family archive links', () => {
  it('reads an invite token only from the part of the URL that is never sent to a server', () => {
    const url = new URL(buildInviteUrl(TOKEN, { origin: 'https://keepsake.example', pathname: '/' }));
    expect(url.search).toBe('');
    expect(url.pathname).toBe('/');
    expect(parseInviteToken(url.hash)).toBe(TOKEN);
  });

  it('ignores anything that is not a whole token', () => {
    for (const hash of ['', '#invite=', '#invite=abc', `#invite=${TOKEN}0`, `#family/${TOKEN}`]) {
      expect(parseInviteToken(hash)).toBeNull();
    }
  });

  it('opens the archive, a story or a password reset, and nothing for other URLs', () => {
    expect(parseFamilyRoute('')).toBeNull();
    expect(parseFamilyRoute('#about')).toBeNull();
    expect(parseFamilyRoute('#family')).toEqual({ kind: 'home' });
    expect(parseFamilyRoute('#invite=broken')).toEqual({ kind: 'home' });
    expect(parseFamilyRoute(`#family/${STORY_ID}`)).toEqual({ kind: 'story', storyId: STORY_ID });
    expect(parseFamilyRoute('#family/not-an-id')).toEqual({ kind: 'home' });
    expect(parseFamilyRoute('', '?family=reset&token=abc')).toEqual({ kind: 'reset', token: 'abc' });
    expect(parseFamilyRoute('', '?token=abc')).toBeNull();
  });
});

describe('moving a story between the browser and the archive', () => {
  it('keeps the interview but leaves out the picture and the browser’s S3 key', () => {
    const snapshot = buildSnapshot(story) as Record<string, unknown>;
    expect(snapshot.conversation).toEqual(story.conversation);
    expect(JSON.stringify(snapshot)).not.toContain('anonymous-client-id');
    expect(snapshot).not.toHaveProperty('imageUrl');
    expect(snapshot).not.toHaveProperty('cloudSyncedAt');
  });

  it('gives the same story back on another device', () => {
    const back = restoreStory(buildSnapshot(story), story.id, story.imageUrl);
    expect(back).toEqual({ ...story, cloudImageKey: undefined, cloudSyncedAt: undefined });
  });

  it('stores site pictures as a path and copies everything else', () => {
    expect(classifyImageUrl('/images/objects/old-camera.jpg')).toBe('stock');
    expect(classifyImageUrl('data:image/png;base64,AAAA')).toBe('copy');
    expect(classifyImageUrl('https://bucket.s3.amazonaws.com/photos/x.jpg?X-Amz-Signature=1')).toBe('copy');
    expect(classifyImageUrl('/images/../secret.jpg')).toBe('none');
    expect(classifyImageUrl('javascript:alert(1)')).toBe('none');
  });
});

describe('a browser card and an archive copy that differ', () => {
  const archived = restoreStory(buildSnapshot(story), story.id, 'data:image/jpeg;base64,SMALLER');
  const edited: KeepsakeStory = { ...story, body: 'Version B.', updatedAt: '2027-01-02T09:00:00.000Z' };

  it('sees which one is newer, whichever way the database writes the time', () => {
    expect(compareBrowserCopy(undefined, story.updatedAt)).toBe('none');
    expect(compareBrowserCopy(story, '2027-01-01T11:00:00+00:00')).toBe('same');
    expect(compareBrowserCopy(edited, '2027-01-01T11:00:00+00:00')).toBe('browser-newer');
    expect(compareBrowserCopy(story, '2027-01-02T09:00:00+00:00')).toBe('archive-newer');
  });

  it('opens the archive version beside a newer card, never over it', () => {
    const separate = asSeparateCard(archived);
    expect(separate.body).toBe(story.body);
    const collection = new Map([edited, separate].map((s) => [s.id, s]));
    expect(collection.size).toBe(2);
    expect(collection.get(story.id)).toEqual(edited);
  });

  it('keeps the browser’s own photo when the owner replaces an older card', () => {
    const replacement = asReplacementFor(story, archived);
    expect(replacement.id).toBe(story.id);
    expect(replacement.imageUrl).toBe(story.imageUrl);
    expect(replacement.cloudImageKey).toBe(story.cloudImageKey);
  });
});

describe('the fictional example', () => {
  const account = { id: 'u1', name: 'Visitor', email: 'visitor@example.com' };
  const recompiled: KeepsakeStory = { ...story, id: EXAMPLE_STORY.id, objectId: EXAMPLE_OBJECT.id };

  it('is recognized after its card loses the demo flag', () => {
    expect(isFictionalExample(EXAMPLE_STORY)).toBe(true);
    expect(isFictionalExample(recompiled)).toBe(true);
    expect(isFictionalExample({ ...story, id: EXAMPLE_STORY.id })).toBe(true);
    expect(isFictionalExample({ ...story, objectId: EXAMPLE_OBJECT.id })).toBe(true);
    expect(isFictionalExample({ ...story, conversation: EXAMPLE_STORY.conversation })).toBe(true);
  });

  it('does not catch a real story about the same kind of object', () => {
    expect(isFictionalExample(story)).toBe(false);
    expect(isFictionalExample({ ...story, objectName: EXAMPLE_OBJECT.name })).toBe(false);
  });

  it('is refused before anything is sent', async () => {
    await expect(saveStoryToArchive(recompiled, account, null)).rejects.toMatchObject({ code: 'fictional_example' });
  });
});

describe('a long archive', () => {
  const ids = Array.from({ length: 450 }, (_, i) => ({ id: String(i).padStart(4, '0') }));
  const pageFrom = (rows: Array<{ id: string }>) => async (after: string | null, size: number) =>
    rows.filter((row) => after === null || row.id > after).slice(0, size);

  it('is read to the end, each story once', async () => {
    expect(await readAllPages(pageFrom(ids), (row) => row.id)).toEqual(ids);
  });

  it('stops when the last page is exactly full or there is nothing', async () => {
    expect(await readAllPages(pageFrom(ids.slice(0, 400)), (row) => row.id)).toHaveLength(400);
    expect(await readAllPages(pageFrom([]), (row) => row.id)).toEqual([]);
  });
});

describe('words on the page', () => {
  it('offers lines that are exact pieces of the story', () => {
    const lines = splitIntoLines(story.body);
    expect(lines).toEqual(['It rained the whole week.', 'I kept it under my coat.', 'My brother laughed.']);
    for (const line of lines) expect(story.body).toContain(line);
  });

  it('names everyone who remembers the object', () => {
    expect(joinNames(['Dad'])).toBe('Dad');
    expect(joinNames(['Dad', 'Mei'])).toBe('Dad and Mei');
    expect(joinNames(['Dad', 'Mei', 'Jun'])).toBe('Dad, Mei and Jun');
    expect(countPeople(1)).toBe('One person remembers it.');
    expect(countPeople(3)).toBe('Three people remember it.');
    expect(countPeople(14)).toBe('14 people remember it.');
  });

  it('turns backend errors into plain sentences and never shows the raw message', () => {
    expect(toArchiveError({ code: 'INVALID_EMAIL_OR_PASSWORD' }, 401).message).toContain('don’t match');
    expect(toArchiveError({ code: 'P0001', message: 'archive_full' }, 400).code).toBe('archive_full');
    expect(toArchiveError({ message: 'Failed to fetch' }, 0).message).toBe(UNREACHABLE_MESSAGE);
    expect(toArchiveError({ code: 'XX000', message: 'relation 12345 is broken' }, 500).message).not.toContain('12345');
  });
});

describe('a site without a backend', () => {
  it('keeps the archive out of sight', () => {
    expect(isFamilyArchiveConfigured).toBe(false);
  });
});
