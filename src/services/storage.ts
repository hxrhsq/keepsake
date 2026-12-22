import type { KeepsakeStory } from '../types/keepsake';

const STORAGE_KEY = 'keepsake.saved_stories.v1';

export function loadSavedStories(): KeepsakeStory[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as KeepsakeStory[];
  } catch {
    return [];
  }
}

export function persistSavedStories(stories: KeepsakeStory[]): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stories));
    return true;
  } catch {
    return false;
  }
}

export function upsertStoryInCollection(story: KeepsakeStory): KeepsakeStory[] {
  const current = loadSavedStories();
  const existingIdx = current.findIndex((s) => s.id === story.id);
  let next: KeepsakeStory[];
  if (existingIdx >= 0) {
    next = [...current];
    next[existingIdx] = story;
  } else {
    next = [story, ...current];
  }
  persistSavedStories(next);
  return next;
}

export function deleteStoryFromCollection(storyId: string): KeepsakeStory[] {
  const current = loadSavedStories();
  const next = current.filter((s) => s.id !== storyId);
  persistSavedStories(next);
  return next;
}

export function formatEditorialDate(isoDate: string): string {
  try {
    const date = new Date(isoDate);
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
  } catch {
    return isoDate;
  }
}
