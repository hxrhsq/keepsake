import type { KeepsakeStory } from '../types/keepsake';

/**
 * Adds a story that finished while the owner was elsewhere. Every object keeps its own, so a
 * second one does not push out the first. Only a newer version of the same card replaces it.
 */
export function addWaitingStory(waiting: KeepsakeStory[], story: KeepsakeStory): KeepsakeStory[] {
  return [...waiting.filter((s) => s.id !== story.id), story];
}

/** Sync data may differ: it is added to a card without changing what the card says. */
export function isSameVersion(a: KeepsakeStory, b: KeepsakeStory | null): boolean {
  return a.id === b?.id && a.updatedAt === b.updatedAt;
}
