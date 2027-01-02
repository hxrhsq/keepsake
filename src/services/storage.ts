import type { KeepsakeStory } from '../types/keepsake';
import { labelKnownDemo } from './demoLabel';

const STORAGE_KEY = 'keepsake.saved_stories.v1';

export interface StorageMutationResult {
  stories: KeepsakeStory[];
  persisted: boolean;
  error?: string;
}

export function loadSavedStories(): KeepsakeStory[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as KeepsakeStory[]).map(labelKnownDemo);
  } catch {
    return [];
  }
}

export function persistSavedStories(stories: KeepsakeStory[]): {
  persisted: boolean;
  error?: string;
} {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stories));
    return { persisted: true };
  } catch {
    return {
      persisted: false,
      error:
        'Your browser storage is full or unavailable, so this story is kept for your current session only. Try removing an older photo or story to free space.',
    };
  }
}

/**
 * The collection as shown, plus what another tab stored meanwhile. The shown one can hold stories
 * that did not fit in browser storage, so storage alone is not enough.
 */
function withStoredStories(shown: KeepsakeStory[]): KeepsakeStory[] {
  const stored = new Map(loadSavedStories().map((s) => [s.id, s]));
  const shownIds = new Set(shown.map((s) => s.id));
  return [
    ...shown.map((s) => {
      const other = stored.get(s.id);
      return other && other.updatedAt > s.updatedAt ? other : s;
    }),
    ...[...stored.values()].filter((s) => !shownIds.has(s.id)),
  ];
}

/** Saves a story. It counts as not synced until the cloud has this version. */
export function upsertStoryInCollection(
  shown: KeepsakeStory[],
  story: KeepsakeStory
): StorageMutationResult {
  const current = withStoredStories(shown);
  const saved: KeepsakeStory = { ...story, cloudSyncedAt: undefined };
  const stories = current.some((s) => s.id === story.id)
    ? current.map((s) => (s.id === story.id ? saved : s))
    : [saved, ...current];
  return { stories, ...persistSavedStories(stories) };
}

export function deleteStoryFromCollection(
  shown: KeepsakeStory[],
  storyId: string
): StorageMutationResult {
  const without = (list: KeepsakeStory[]) => list.filter((s) => s.id !== storyId);
  const stories = without(withStoredStories(shown));
  const result = persistSavedStories(stories);
  // When the rest does not fit, the deleted story must still leave the storage.
  if (!result.persisted) persistSavedStories(without(loadSavedStories()));
  return { stories, ...result };
}

/** Does the card show something else than the saved story? Sync data and photo links do not count. */
export function hasUnsavedChanges(card: KeepsakeStory | null, stories: KeepsakeStory[]): boolean {
  const saved = card && stories.find((s) => s.id === card.id);
  if (!saved) return false;
  const content = (s: KeepsakeStory) =>
    JSON.stringify({ ...s, imageUrl: undefined, cloudImageKey: undefined, cloudSyncedAt: undefined });
  return content(card) !== content(saved);
}

export function formatEditorialDate(isoDate: string): string {
  try {
    const date = new Date(isoDate);
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
  } catch {
    return isoDate;
  }
}
