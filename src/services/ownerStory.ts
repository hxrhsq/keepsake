/**
 * What Keepsake says when the AI gave no usable answer. Nothing here is written by an AI,
 * and both the backend and the browser use it, so the user reads the same honest words.
 */
import type { ConversationMessage, StructuredStorySynthesisOutput } from '../types/keepsake';
import { withIndefiniteArticle } from './contextualSimulator';
import { extractConfirmedMemoryRecord } from './memoryExtractor';
import { textContainsPhrase } from './evidence';

export const STANDARD_OPENING = 'Hello. I have a question for you, whenever you are ready.\n\nHow did I come to be yours?';

/** Safe after any answer, including a sad one. Asked in this order, each once. */
export const STANDARD_QUESTIONS = [
  'What else would you like to tell me about that?',
  'Who or what should not be left out of this story?',
  'Where do you keep me these days?',
  'Is there anything you would like to add before you make your card?',
];

export const STANDARD_QUESTION_NOTICE =
  'The AI gave no usable answer this time, so this is a standard question and not written by AI. Your conversation is safe, and your next answer goes to the AI again.';
export const AI_BUSY_NOTICE =
  'The AI is busy right now, so this is a standard question and not written by AI. Your conversation is safe, and your next answer goes to the AI again.';
/** These three end AI for the rest of the visit: asking again would fail the same way. */
export const AI_USED_UP_NOTICE =
  'Keepsake has used up its AI for today, so simple built-in questions take over. Your story is still yours to finish.';
/** The limit is per address, which a household or an office shares. */
export const VISITOR_LIMIT_NOTICE =
  'Your connection has reached today’s AI limit, so simple built-in questions take over. Your story is still yours to finish.';
export const AI_UNAVAILABLE_NOTICE =
  'Keepsake’s AI is not available right now, so simple built-in questions take over. Your story is still yours to finish.';
export const OWN_SENTENCES_NOTICE =
  'AI did not write this card. It holds your own sentences, in the order you said them.';

export function standardQuestion(messages: ConversationMessage[]): string {
  const asked = messages.filter((m) => m.sender === 'object').map((m) => m.text);
  return (
    STANDARD_QUESTIONS.find((question) => !asked.some((text) => text.includes(question))) ??
    STANDARD_QUESTIONS[STANDARD_QUESTIONS.length - 1]
  );
}

const ownerMessages = (messages: ConversationMessage[]) =>
  messages.filter((m) => m.sender === 'person' && m.text.trim());

export function ownerTextOf(messages: ConversationMessage[]): string {
  return ownerMessages(messages)
    .map((m) => m.text)
    .join('\n');
}

/** "An old camera." It only repeats the object's name, so it cannot be wrong. */
export function introductionFor(objectName: string): string {
  const phrase = withIndefiniteArticle(objectName);
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}.`;
}

/** The people and places the owner named that a card's own text mentions. */
export function peopleAndPlacesIn(
  text: string,
  messages: ConversationMessage[]
): { people: string[]; places: string[] } {
  const record = extractConfirmedMemoryRecord(ownerMessages(messages));
  const mentioned = (facts: Array<{ value: string }>) =>
    facts.map((f) => f.value).filter((v) => textContainsPhrase(text, v.replace(/^my\s+/i, '')));
  return {
    people: mentioned(record.confirmedPeople),
    places: mentioned(record.confirmedLocations),
  };
}

/** A card made of the owner's sentences, unchanged and in order. */
export function ownSentencesStory(
  objectName: string,
  messages: ConversationMessage[]
): StructuredStorySynthesisOutput {
  const body = ownerMessages(messages)
    .map((m) => m.text.trim())
    .join('\n\n');
  return {
    title: objectName,
    introduction: introductionFor(objectName),
    body,
    ...peopleAndPlacesIn(body, messages),
  };
}
