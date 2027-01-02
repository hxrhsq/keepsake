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

export function upsertStoryInCollection(story: KeepsakeStory): StorageMutationResult {
  const current = loadSavedStories();
  const existingIdx = current.findIndex((s) => s.id === story.id);
  let next: KeepsakeStory[];
  if (existingIdx >= 0) {
    next = [...current];
    next[existingIdx] = story;
  } else {
    next = [story, ...current];
  }
  const result = persistSavedStories(next);
  return {
    stories: next,
    persisted: result.persisted,
    error: result.error,
  };
}

export function deleteStoryFromCollection(storyId: string): StorageMutationResult {
  const current = loadSavedStories();
  const next = current.filter((s) => s.id !== storyId);
  const result = persistSavedStories(next);
  return {
    stories: next,
    persisted: result.persisted,
    error: result.error,
  };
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
