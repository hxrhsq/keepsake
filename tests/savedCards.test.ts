import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { validateStorySaveRequest } from '../backend/src/validation';
import { BeforeWeWritePage } from '../src/components/BeforeWeWritePage';
import { StoryCardPage } from '../src/components/StoryCardPage';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  chooseForSentence,
  listReviewSentences,
  REPLACE_EDITS_NOTICE,
  writeReviewedStory,
} from '../src/services/beforeWeWrite';
import { CloudStorySync, type CloudSaveResult } from '../src/services/cloudSync';
import { checkStory } from '../src/services/modelValidation';
import { closestStatement, listOwnerStatements, rewordStatement } from '../src/services/ownerWords';
import {
  deleteStoryFromCollection,
  hasUnsavedChanges,
  loadSavedStories,
  upsertStoryInCollection,
} from '../src/services/storage';
import { createStorySyncQueue, mergeCloudList, mergeSyncFields } from '../src/services/storySyncQueue';
import { traceStory } from '../src/services/storyTrace';
import type { ConversationMessage, KeepsakeObject, KeepsakeStory, OwnerChoice } from '../src/types/keepsake';

const CAMERA = { ...SAMPLE_OBJECTS[0], name: 'Camera' };
const CLIENT_ID = 'client-1234567890-abcdef';

const answers = (...texts: string[]): ConversationMessage[] => [
  { id: 'o1', sender: 'object', text: 'Who are you?', timestamp: '2027-01-01T00:00:00.000Z' },
  ...texts.map((text, i) => ({ id: `u${i + 1}`, sender: 'person' as const, text, timestamp: '2027-01-01T00:00:00.000Z' })),
];

/** Keep everything except the sentences named here. */
function settle(messages: ConversationMessage[], changes: Record<string, string | null>): OwnerChoice[] {
  return Object.entries(changes).reduce<OwnerChoice[]>((choices, [text, wording]) => {
    const found = listReviewSentences({ messages }, choices).find((s) => s.statement.text === text);
    if (!found) throw new Error(`No sentence "${text}"`);
    return chooseForSentence({ messages }, choices, found.statement, wording === null ? 'leave-out' : 'edit', wording ?? '');
  }, []);
}

async function write(
  messages: ConversationMessage[],
  choices: OwnerChoice[] = [],
  previousStory: KeepsakeStory | null = null,
  object: KeepsakeObject = CAMERA
): Promise<KeepsakeStory> {
  const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
  const { data } = await writeReviewedStory(engine, { object, messages, choices, previousStory });
  return { ...data, id: previousStory?.id ?? 'story-1', createdAt: '2027-01-01', updatedAt: previousStory ? '2027-01-02' : '2027-01-01' };
}

const sentencesOf = (story: KeepsakeStory) => traceStory(story).blocks.flatMap((b) => b.sentences);

describe('Quotes', () => {
  it('quotes the edited sentence, not one that denies it (review 2)', async () => {
    const messages = answers('I never said I sold it.', 'I kept it.');
    const story = await write(messages, settle(messages, { 'I kept it.': 'I sold it.' }));
    const sold = sentencesOf(story).find((s) => s.trace.sentence === 'I sold it.');
    expect(sold?.closest?.statement).toMatchObject({ source: 'edited', text: 'I sold it.' });
  });

  it('finds a whole sentence inside new wording with several sentences', () => {
    const [denial, kept] = listOwnerStatements(answers('I never said I sold it.', 'I kept it.'));
    const edited = rewordStatement(kept, 'It was a hard year. I sold it.');
    expect(closestStatement('I sold it.', [denial, edited], 'Camera')?.statement).toBe(edited);
  });

  it('prefers the owner’s edit over the same words elsewhere, and a statement over a question', () => {
    const [question, plain, other] = listOwnerStatements(answers('I sold it?', 'I sold it.', 'I kept it.'));
    const edited = rewordStatement(other, 'I sold it.');
    expect(closestStatement('I sold it.', [question, plain, edited], 'Camera')?.statement).toBe(edited);
    expect(closestStatement('I sold it.', [question, plain], 'Camera')?.statement).toBe(plain);
  });

  it('survives ordinary words that JavaScript objects also know (review 5)', async () => {
    const text = 'My father was a constructor.';
    const messages = answers(text);
    const story = await write(messages);
    expect(sentencesOf(story).some((s) => s.closest?.statement.text === text)).toBe(true);
    expect(checkStory({ title: 'Camera', body: text }, { messages, objectName: 'Camera' }).value?.body).toBe(text);
    // Nobody said this, but "constructor" must still be read as a word and not as a number.
    expect(checkStory({ title: 'Camera', body: 'A constructor.' }, { messages: answers('I sold it.'), objectName: 'Camera' }).problems?.map((p) => p.kind)).toEqual(['unsupported_sentence']);
    const html = renderToStaticMarkup(
      createElement(BeforeWeWritePage, {
        object: CAMERA, messages, choices: [], previousStory: null, isWriting: false, notice: null,
        onChangeChoices: () => {}, onWriteStory: () => {}, onBack: () => {},
      })
    );
    expect(html).toContain(text);
  });

  it('splits an answer and its story into the same sentences (review 10)', () => {
    for (const [text, parts] of [
      ['My mom bought it. my dad sold it.', ['My mom bought it.', 'my dad sold it.']],
      ['We met at 7.30 a.m. on a Sunday. it rained.', ['We met at 7.30 a.m. on a Sunday.', 'it rained.']],
      ['I waited... and waited. Then he came.', ['I waited... and waited.', 'Then he came.']],
    ] as const) {
      const messages = answers(text);
      const story = { objectName: 'Camera', introduction: '', body: text, conversation: messages } as KeepsakeStory;
      expect(listReviewSentences({ messages }, []).map((s) => s.statement.text)).toEqual(parts);
      expect(sentencesOf(story).map((s) => s.closest?.statement.text)).toEqual(parts);
    }
  });
});

describe('Writing a card again', () => {
  it('keeps the photo of a card restored from the cloud (review 4)', async () => {
    const key = `photos/${CLIENT_ID}/123e4567-e89b-42d3-a456-426614174000.jpg`;
    const messages = answers('My dad bought you.');
    const imageUrl = 'https://bucket.example/presigned?signature=abc';
    const restored: KeepsakeStory = { ...(await write(messages)), imageUrl, cloudImageKey: key, cloudSyncedAt: 't1' };
    const again = await write(messages, [], restored, { ...CAMERA, imageUrl });
    expect(again.cloudSyncedAt).toBeUndefined();

    let body: Record<string, unknown> = {};
    const sync = new CloudStorySync({
      apiBaseUrl: 'https://api.example',
      clientId: CLIENT_ID,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ storyId: 'story-1', cloudSyncedAt: 't2' }));
      }) as unknown as typeof fetch,
    });
    // A new visit: the queue does not know the key from before.
    await createStorySyncQueue(sync, () => {}).save(again);
    expect(validateStorySaveRequest(body).story.cloudImageKey).toBe(key);
  });

  it('keeps a new object name, and says so before edits are replaced (review 11)', async () => {
    const messages = answers('My dad bought you.');
    const edited: KeepsakeStory = { ...(await write(messages)), objectName: 'Paris Camera', hasManualEdits: true };
    const again = await write(messages, [], edited, { ...CAMERA, name: 'Paris Camera' });
    expect(again).toMatchObject({ objectName: 'Paris Camera', hasManualEdits: false });
    expect(REPLACE_EDITS_NOTICE).toMatch(/keeps the name/);
  });
});

describe('My Keepsakes', () => {
  const store = new Map<string, string>();
  let quota = Infinity;
  beforeEach(() => {
    store.clear();
    quota = Infinity;
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (value.length > quota) throw new DOMException('full', 'QuotaExceededError');
          store.set(key, value);
        },
      },
    });
    return () => vi.unstubAllGlobals();
  });

  const story = (id: string, body = `Story ${id}.`, more: Partial<KeepsakeStory> = {}): KeepsakeStory =>
    ({ id, body, title: id, people: [], places: [], conversation: [], createdAt: '1', updatedAt: '1', ...more }) as unknown as KeepsakeStory;
  const ids = (list: KeepsakeStory[]) => list.map((s) => s.id);

  it('notices that a card written again differs from the saved one (review 6)', async () => {
    const messages = answers('I bought it in Paris. I took it home.');
    const first = await write(messages);
    const saved = upsertStoryInCollection([], first).stories;
    expect(hasUnsavedChanges(first, saved)).toBe(false);

    const again = await write(messages, settle(messages, { 'I bought it in Paris.': null }), saved[0]);
    expect(hasUnsavedChanges(again, saved)).toBe(true);
    expect(hasUnsavedChanges(again, upsertStoryInCollection(saved, again).stories)).toBe(false);

    const render = (unsaved: boolean) =>
      renderToStaticMarkup(
        createElement(StoryCardPage, {
          story: again, isSavedInCollection: true, hasUnsavedChanges: unsaved,
          onUpdateStory: () => {}, onSaveToCollection: () => {}, onDeleteFromCollection: () => {},
          onReturnToConversation: () => {}, onGoToCollection: () => {},
        })
      );
    expect(render(true)).toContain('Changes not saved yet');
    expect(render(true)).not.toContain('In My Keepsakes');
    expect(render(false)).toContain('In My Keepsakes');
  });

  it('does not ask after a reload, a sync or a renewed photo link, nor for a card never saved', () => {
    upsertStoryInCollection([], story('a', 'Text.', { hasManualEdits: undefined, imageUrl: 'https://old' }));
    const saved = loadSavedStories();
    expect(hasUnsavedChanges(saved[0], mergeSyncFields(saved, 'a', { cloudSyncedAt: 't', cloudImageKey: 'k' })!)).toBe(false);
    expect(hasUnsavedChanges(saved[0], [{ ...saved[0], imageUrl: 'https://new' }])).toBe(false);
    expect(hasUnsavedChanges(story('b'), saved)).toBe(false);
    expect(hasUnsavedChanges(null, saved)).toBe(false);
  });

  it('keeps every story of this visit when the storage is full (review 15)', () => {
    const before = upsertStoryInCollection([], story('old')).stories;
    quota = JSON.stringify(before).length;
    const first = upsertStoryInCollection(before, story('first'));
    expect(first.persisted).toBe(false);
    const second = upsertStoryInCollection(first.stories, story('second'));
    expect(ids(second.stories)).toEqual(['second', 'first', 'old']);
    expect(ids(loadSavedStories())).toEqual(['old']);

    // Once there is room, all of them are stored.
    quota = Infinity;
    expect(ids(upsertStoryInCollection(second.stories, story('third')).stories)).toEqual(ids(loadSavedStories()));
    expect(loadSavedStories()).toHaveLength(4);
  });

  it('removes a deleted story from a full storage too', () => {
    const before = upsertStoryInCollection([], story('private')).stories;
    quota = JSON.stringify(before).length;
    const shown = upsertStoryInCollection(before, story('big', 'x'.repeat(500))).stories;
    expect(ids(deleteStoryFromCollection(shown, 'private').stories)).toEqual(['big']);
    expect(loadSavedStories()).toEqual([]);
  });

  it('keeps what another tab saved meanwhile', () => {
    const shown = upsertStoryInCollection([], story('a')).stories;
    upsertStoryInCollection(shown, story('other-tab'));
    expect(ids(upsertStoryInCollection(shown, story('b')).stories)).toEqual(['b', 'a', 'other-tab']);
  });

  describe('with the cloud (review 9)', () => {
    const later = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => (resolve = r));
      return { promise, resolve };
    };
    const queueWith = (saveStory: (s: KeepsakeStory) => Promise<CloudSaveResult>, onSynced = (_id: string, _f: object) => {}) =>
      createStorySyncQueue({ saveStory, deleteStory: async () => true }, onSynced);

    it('a late list does not bring back a deleted story', async () => {
      const list = later<KeepsakeStory[]>();
      const queue = queueWith(async () => ({ synced: true }));
      const local = [story('a'), story('b')];
      const left = deleteStoryFromCollection(local, 'a').stories;
      await queue.remove('a');
      list.resolve([story('a'), story('b'), story('c')]);
      expect(ids(mergeCloudList(left, await list.promise, queue.isRemoved)!)).toEqual(['b', 'c']);
    });

    it('a story counts as synced only while the cloud has this version', async () => {
      let stories = upsertStoryInCollection([], story('a')).stories;
      let works = true;
      const queue = queueWith(
        async () => (works ? { synced: true, cloudSyncedAt: 't1' } : { synced: false }),
        (id, fields) => { stories = mergeSyncFields(stories, id, fields) ?? stories; }
      );
      await queue.save(stories[0]);
      expect(stories[0].cloudSyncedAt).toBe('t1');

      works = false;
      stories = upsertStoryInCollection(stories, { ...stories[0], body: 'New.' }).stories;
      expect(stories[0].cloudSyncedAt).toBeUndefined();
      await queue.save(stories[0]);
      expect(stories[0].cloudSyncedAt).toBeUndefined();
    });

    it('an older save that ends late does not mark a newer version as synced', async () => {
      const first = later<CloudSaveResult>();
      let calls = 0;
      const reported: object[] = [];
      const queue = queueWith(
        async () => (++calls === 1 ? first.promise : { synced: false }),
        (_id, fields) => reported.push(fields)
      );
      const one = queue.save(story('a'));
      await Promise.resolve();
      const two = queue.save(story('a', 'New.'));
      first.resolve({ synced: true, cloudImageKey: 'k', cloudSyncedAt: 't1' });
      await Promise.all([one, two]);
      expect(reported).toEqual([{ cloudImageKey: 'k', cloudSyncedAt: undefined }]);
    });
  });
});
