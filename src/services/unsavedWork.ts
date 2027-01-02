import { EXAMPLE_STORY } from '../data/exampleStory';
import type { ConversationMessage, KeepsakeStory } from '../types/keepsake';
import { hasSameContent } from './storage';

/**
 * What the owner would lose by going on to another object or card, or by closing the page:
 * - 'changes': the card differs from its saved version
 * - 'new-card': the card was never saved
 * - 'answers': the interview has answers that no card contains yet
 */
export type UnsavedWork = 'changes' | 'new-card' | 'answers';

export function findUnsavedWork(
  card: KeepsakeStory | null,
  messages: ConversationMessage[],
  savedStories: KeepsakeStory[]
): UnsavedWork | null {
  const saved = card && savedStories.find((s) => s.id === card.id);
  if (saved && !hasSameContent(card, saved)) return 'changes';
  // The example is always there to open again, until the owner changes it.
  if (card && !saved && !hasSameContent(card, EXAMPLE_STORY)) return 'new-card';

  const inCard = new Set((card?.conversation ?? []).map((m) => m.id));
  return messages.some((m) => m.sender === 'person' && !inCard.has(m.id)) ? 'answers' : null;
}
