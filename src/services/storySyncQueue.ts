import type { KeepsakeStory } from '../types/keepsake';
import type { CloudSaveResult } from './cloudSync';

export type StorySyncFields = Pick<KeepsakeStory, 'cloudImageKey' | 'cloudSyncedAt'>;

interface StorySync {
  saveStory(story: KeepsakeStory): Promise<CloudSaveResult>;
  deleteStory(storyId: string): Promise<boolean>;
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

/**
 * Sends one request per story at a time, in order, and skips versions that were
 * replaced while waiting. A slow early save can therefore not overwrite a newer one in
 * the cloud, nor bring back a story that was deleted after it started.
 */
export function createStorySyncQueue(
  sync: StorySync,
  onSynced: (storyId: string, fields: StorySyncFields) => void
): { save: (story: KeepsakeStory) => Promise<void>; remove: (storyId: string) => Promise<void> } {
  const waiting = new Map<string, KeepsakeStory>();
  const imageKeys = new Map<string, string>();
  const tails = new Map<string, Promise<void>>();

  const enqueue = (storyId: string, job: () => Promise<void>): Promise<void> => {
    const tail = (tails.get(storyId) ?? Promise.resolve()).then(job).catch(() => {});
    tails.set(storyId, tail);
    return tail;
  };

  return {
    save(story) {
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
          cloudSyncedAt: result.cloudSyncedAt,
        });
      });
    },
    remove(storyId) {
      waiting.delete(storyId);
      return enqueue(storyId, async () => {
        await sync.deleteStory(storyId);
      });
    },
  };
}
