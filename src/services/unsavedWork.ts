import { EXAMPLE_STORY } from '../data/exampleStory';
import type { ConversationMessage, KeepsakeStory, OwnerChoice } from '../types/keepsake';
import { settleStatements, type OwnerWords } from './beforeWeWrite';
import { hasSameContent } from './storage';

/**
 * What the owner would lose by going on to another object or card, or by closing the page:
 * - 'changes': the card differs from its saved version
 * - 'new-card': the card was never saved
 * - 'answers': the interview has answers that no card contains yet
 * - 'choices': the owner settled sentences differently than the card does
 */
export type UnsavedWork = 'changes' | 'new-card' | 'answers' | 'choices';

/**
 * Did the owner leave out, reword or bring back something since the card was written? Compares
 * what would be used, so a click on Keep that changes nothing does not count.
 */
export function hasNewChoices(
  words: OwnerWords,
  choices: OwnerChoice[] | undefined,
  card: KeepsakeStory | null
): boolean {
  const inCard = card?.ownerChoices ?? [];
  if (!choices || choices === inCard) return false;
  const used = (list: OwnerChoice[]) =>
    JSON.stringify(settleStatements(words, list, card).map((s) => [s.id, s.text]));
  return used(choices) !== used(inCard);
}

export function findUnsavedWork(
  card: KeepsakeStory | null,
  messages: ConversationMessage[],
  savedStories: KeepsakeStory[],
  hasChoices = false
): UnsavedWork | null {
  const saved = card && savedStories.find((s) => s.id === card.id);
  if (saved && !hasSameContent(card, saved)) return 'changes';
  // The example is always there to open again, until the owner changes it.
  if (card && !saved && !hasSameContent(card, EXAMPLE_STORY)) return 'new-card';

  const inCard = new Set((card?.conversation ?? []).map((m) => m.id));
  if (messages.some((m) => m.sender === 'person' && !inCard.has(m.id))) return 'answers';
  return hasChoices ? 'choices' : null;
}
