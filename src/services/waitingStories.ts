import type { KeepsakeStory } from '../types/keepsake';

/**
 * Adds a story that finished while the owner was elsewhere. Every object keeps its own, so a
 * second one does not push out the first. Only a newer version of the same card replaces it.
 * That is safe because of `newestVersionOf`: a version can only be written from the one before.
 */
export function addWaitingStory(waiting: KeepsakeStory[], story: KeepsakeStory): KeepsakeStory[] {
  return [...waiting.filter((s) => s.id !== story.id), story];
}

/**
 * Which version of a card opens: the one that waits, never an older one. Otherwise the owner could
 * add to both, and one would replace the other with its answers. Null while it is being written.
 */
export function newestVersionOf(
  card: KeepsakeStory,
  waiting: KeepsakeStory[],
  writingIds: string[]
): KeepsakeStory | null {
  if (writingIds.includes(card.id)) return null;
  return waiting.find((s) => s.id === card.id) ?? card;
}

/** Sync data may differ: it is added to a card without changing what the card says. */
export function isSameVersion(a: KeepsakeStory, b: KeepsakeStory | null): boolean {
  return a.id === b?.id && a.updatedAt === b.updatedAt;
}
