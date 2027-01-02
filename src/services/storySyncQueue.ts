import type { KeepsakeStory } from '../types/keepsake';
import type { CloudSaveResult } from './cloudSync';

export type StorySyncFields = Pick<KeepsakeStory, 'cloudImageKey' | 'cloudSyncedAt'>;

interface StorySync {
  saveStory(story: KeepsakeStory): Promise<CloudSaveResult>;
  deleteStory(storyId: string): Promise<boolean>;
}

/**
 * Adds stories from the cloud list that are not here yet, and renews photo links. Null when
 * nothing changes. Local versions are never replaced, and deleted stories stay deleted.
 */
export function mergeCloudList(
  local: KeepsakeStory[],
  remoteStories: KeepsakeStory[],
  isRemoved: (storyId: string) => boolean
): KeepsakeStory[] | null {
  const byId = new Map(local.map((s) => [s.id, s]));
  let changed = false;
  for (const remote of remoteStories) {
    if (isRemoved(remote.id)) continue;
    const existing = byId.get(remote.id);
    if (!existing) {
      byId.set(remote.id, remote);
      changed = true;
    } else if (
      remote.cloudImageKey &&
      remote.imageUrl &&
      existing.imageUrl !== remote.imageUrl &&
      !/^data:/.test(existing.imageUrl)
    ) {
      byId.set(remote.id, { ...existing, imageUrl: remote.imageUrl, cloudImageKey: remote.cloudImageKey });
      changed = true;
    }
  }
  if (!changed) return null;
  return Array.from(byId.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Adds sync fields to the story as it is now. Null when it no longer exists. */
export function mergeSyncFields(
  stories: KeepsakeStory[],
  storyId: string,
  fields: StorySyncFields
): KeepsakeStory[] | null {
  if (!stories.some((s) => s.id === storyId)) return null;
  return stories.map((s) => (s.id === storyId ? { ...s, ...fields } : s));
}

/** Remembers deletes across visits. See `pendingDeletes` in storage.ts. */
interface PendingDeletes {
  load(): string[];
  add(storyId: string): void;
  remove(storyId: string): void;
}

/**
 * Sends one request per story at a time, in order, and skips versions that were
 * replaced while waiting. A slow early save can therefore not overwrite a newer one in
 * the cloud, nor bring back a story that was deleted after it started. `cloudSyncedAt` is
 * reported only for the newest version, so a story has it only while the cloud has that version.
 */
export function createStorySyncQueue(
  sync: StorySync,
  onSynced: (storyId: string, fields: StorySyncFields) => void,
  pending: PendingDeletes = { load: () => [], add: () => {}, remove: () => {} }
): {
  save: (story: KeepsakeStory) => Promise<void>;
  remove: (storyId: string) => Promise<void>;
  /** Tries again what an earlier visit could not delete. */
  retryDeletes: () => Promise<void>;
  /** Deleted, now or on an earlier visit. The cloud list can still contain it. */
  isRemoved: (storyId: string) => boolean;
} {
  const waiting = new Map<string, KeepsakeStory>();
  const removed = new Set<string>(pending.load());
  const imageKeys = new Map<string, string>();
  const tails = new Map<string, Promise<void>>();

  const enqueue = (storyId: string, job: () => Promise<void>): Promise<void> => {
    const tail = (tails.get(storyId) ?? Promise.resolve()).then(job).catch(() => {});
    tails.set(storyId, tail);
    return tail;
  };

  const remove = (storyId: string): Promise<void> => {
    waiting.delete(storyId);
    removed.add(storyId);
    pending.add(storyId);
    return enqueue(storyId, async () => {
      if (await sync.deleteStory(storyId)) pending.remove(storyId);
    });
  };

  return {
    save(story) {
      removed.delete(story.id);
      pending.remove(story.id);
      waiting.set(story.id, story);
      return enqueue(story.id, async () => {
        const latest = waiting.get(story.id);
        if (!latest) return;
        waiting.delete(story.id);
        const cloudImageKey = latest.cloudImageKey ?? imageKeys.get(story.id);
        const result = await sync.saveStory({ ...latest, cloudImageKey });
        if (!result.synced) return;
        if (result.cloudImageKey) imageKeys.set(story.id, result.cloudImageKey);
        onSynced(story.id, {
          cloudImageKey: result.cloudImageKey ?? cloudImageKey,
          cloudSyncedAt: waiting.has(story.id) ? undefined : result.cloudSyncedAt,
        });
      });
    },
    remove,
    async retryDeletes() {
      await Promise.all(pending.load().map(remove));
    },
    isRemoved: (storyId) => removed.has(storyId),
  };
}
