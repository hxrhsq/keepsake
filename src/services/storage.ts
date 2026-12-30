import type { KeepsakeStory } from '../types/keepsake';

const STORAGE_KEY = 'keepsake.saved_stories.v1';
const TOMBSTONE_STORAGE_KEY = 'keepsake.deleted_tombstones.v1';
const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface StorageMutationResult {
  stories: KeepsakeStory[];
  persisted: boolean;
  error?: string;
}

export interface StorySyncMetadataFields {
  cloudImageKey?: string;
  cloudImageDataSignature?: string;
  cloudSyncedAt?: string;
}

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
 * Local deletion tombstones (storyId -> ISO deletedAt). Prevent a story whose
 * cloud delete failed (e.g. offline) from being resurrected by startup sync.
 */
export function loadDeletionTombstones(
  nowMs: number = Date.now()
): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(TOMBSTONE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || !id) continue;
      const ts = Date.parse(value);
      if (!Number.isFinite(ts)) continue;
      if (nowMs - ts > TOMBSTONE_RETENTION_MS) continue;
      result[id] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function saveDeletionTombstones(tombstones: Record<string, string>): void {
  try {
    window.localStorage.setItem(TOMBSTONE_STORAGE_KEY, JSON.stringify(tombstones));
  } catch {
    // Tombstones are best-effort cache hardening; sync retries still run.
  }
}

function clearDeletionTombstone(storyId: string): void {
  try {
    const tombstones = loadDeletionTombstones();
    if (!(storyId in tombstones)) return;
    delete tombstones[storyId];
    saveDeletionTombstones(tombstones);
  } catch {
    // Ignore storage errors.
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
  clearDeletionTombstone(story.id);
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
  const tombstones = loadDeletionTombstones();
  tombstones[storyId] = new Date().toISOString();
  saveDeletionTombstones(tombstones);
  const result = persistSavedStories(next);
  return {
    stories: next,
    persisted: result.persisted,
    error: result.error,
  };
}

/**
 * Patches ONLY cloud-sync metadata onto the current persisted story (read fresh
 * from localStorage), never replacing body/title with a stale async snapshot.
 * If the story has since been deleted locally, this is a no-op (no resurrection).
 */
export function mergeStorySyncMetadata(
  storyId: string,
  fields: StorySyncMetadataFields
): StorageMutationResult {
  const current = loadSavedStories();
  const idx = current.findIndex((s) => s.id === storyId);
  if (idx < 0) {
    return { stories: current, persisted: true };
  }
  const existing = current[idx];
  const existingSyncedAt = existing.cloudSyncedAt ? Date.parse(existing.cloudSyncedAt) : NaN;
  const incomingSyncedAt = fields.cloudSyncedAt ? Date.parse(fields.cloudSyncedAt) : NaN;
  const isStaleSync =
    Number.isFinite(existingSyncedAt) &&
    Number.isFinite(incomingSyncedAt) &&
    incomingSyncedAt < existingSyncedAt;
  const nextFields: StorySyncMetadataFields = isStaleSync ? {} : fields;
  const next = [...current];
  next[idx] = { ...existing, ...nextFields };
  const result = persistSavedStories(next);
  return {
    stories: next,
    persisted: result.persisted,
    error: result.error,
  };
}

export interface ImportMergeResult extends StorageMutationResult {
  imported: number;
  updated: number;
  skipped: number;
}

/**
 * Merges stories restored from an archive file. An imported story replaces a local
 * one only when it is strictly newer (updatedAt), so importing an old backup never
 * silently overwrites newer local edits. Imported ids also clear their tombstone.
 */
export function mergeImportedStories(imported: KeepsakeStory[]): ImportMergeResult {
  const current = loadSavedStories();
  const next = [...current];
  const tombstones = loadDeletionTombstones();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const story of imported) {
    const idx = next.findIndex((s) => s.id === story.id);
    if (idx < 0) {
      next.unshift(story);
      delete tombstones[story.id];
      added += 1;
      continue;
    }

    const existingTs = Date.parse(next[idx].updatedAt);
    const incomingTs = Date.parse(story.updatedAt);
    const incomingIsNewer =
      Number.isFinite(incomingTs) && (!Number.isFinite(existingTs) || incomingTs > existingTs);
    if (incomingIsNewer) {
      next[idx] = story;
      delete tombstones[story.id];
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  saveDeletionTombstones(tombstones);
  const result = persistSavedStories(next);
  return {
    stories: next,
    persisted: result.persisted,
    error: result.error,
    imported: added,
    updated,
    skipped,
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
