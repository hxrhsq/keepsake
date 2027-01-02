/**
 * What Keepsake says when the AI gave no usable answer. Nothing here is written by an AI,
 * and both the backend and the browser use it, so the user reads the same honest words.
 */
import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  StructuredStorySynthesisOutput,
} from '../types/keepsake';
import { contentTokens, hasHedge, textContainsPhrase } from './evidence';
import {
  extractConfirmedMemoryRecord,
  extractPeopleFromText,
  extractPlacesFromText,
  isNonAnswerOrDecline,
} from './memoryExtractor';
import { listOwnerStatements, rewordStatement } from './ownerWords';
import { retellForObject, withIndefiniteArticle } from './retelling';

export const STANDARD_OPENING = 'Hello. I have a question for you, whenever you are ready.\n\nHow did I come to be yours?';

/** Safe after any answer, including a sad one. Asked in this order, each once. */
export const STANDARD_QUESTIONS = [
  'What else would you like to tell me about that?',
  'Who or what should not be left out of this story?',
  'Where do you keep me these days?',
  'Is there anything you would like to add before you write your story?',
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

const FILLER = new Set(['though', 'exactly', 'certain']);

/** "I'm not sure, though." leaves the sentence before it in doubt. "I'm not sure when." does not. */
const doubtsSentenceBefore = (text: string) =>
  (hasHedge(text) || isNonAnswerOrDecline(text)) &&
  contentTokens(text).every((t) => FILLER.has(t)) &&
  !/\b(?:when|where|who|why|how|what|which)\b/i.test(text);

const CORRECTS = /^(?:oh,?\s+)?(?:actually|sorry|correction|i mean|i meant|no|nope|wait|scratch that)\b/i;

/**
 * The people and places that a card's own text mentions and the owner named plainly: in a
 * sentence without doubt or denial, and not denied or corrected elsewhere. An empty list is
 * fine; "I never went to Paris" must not put Paris on the card.
 */
export function peopleAndPlacesIn(
  text: string,
  messages: ConversationMessage[]
): { people: string[]; places: string[] } {
  const sentences = listOwnerStatements(messages).map((statement) => {
    const signs = rewordStatement(statement, statement.text).reasons;
    return { ...statement, isDenial: signs.includes('negation'), isDoubt: signs.includes('doubt') };
  });
  const named = (
    factsOf: (record: ConfirmedMemoryRecord) => Array<{ value: string }>,
    find: (sentence: string) => string[]
  ) => {
    const values = sentences.flatMap((sentence, i) => {
      const next = sentences[i + 1];
      const isInDoubt =
        sentence.isDoubt ||
        (next?.messageId === sentence.messageId && doubtsSentenceBefore(next.text));
      // "Actually it was my uncle" may replace anyone named before.
      const isCorrected = sentences
        .slice(i + 1)
        .some((later) => CORRECTS.test(later.text) && find(later.text).length > 0);
      if (sentence.isDenial || isInDoubt || isCorrected) return [];
      const said: ConversationMessage = { id: sentence.id, sender: 'person', text: sentence.text, timestamp: '' };
      return factsOf(extractConfirmedMemoryRecord([said])).map((fact) => fact.value);
    });
    return [...new Set(values)].filter((value) => {
      const name = value.replace(/^my\s+/i, '');
      return (
        textContainsPhrase(text, name) &&
        !sentences.some((s) => s.isDenial && textContainsPhrase(s.text, name))
      );
    });
  };
  return {
    people: named((record) => record.confirmedPeople, extractPeopleFromText),
    places: named((record) => record.confirmedLocations, extractPlacesFromText),
  };
}

const SHORT_PARAGRAPH_CHARS = 160;

/** Puts short answers that follow each other into one paragraph, so the card reads as a text. */
function joinShortAnswers(answers: string[]): string[] {
  const paragraphs: string[] = [];
  for (const answer of answers) {
    const last = paragraphs.length - 1;
    if (last >= 0 && paragraphs[last].length + answer.length < SHORT_PARAGRAPH_CHARS) {
      paragraphs[last] += ` ${answer}`;
    } else {
      paragraphs.push(answer);
    }
  }
  return paragraphs;
}

/**
 * A card made of the owner's sentences, all of them and in order. With `retell`, the ones said
 * to the object are told about it instead; see retelling.ts. Otherwise they stay unchanged.
 */
export function ownSentencesStory(
  objectName: string,
  messages: ConversationMessage[],
  { retell = false }: { retell?: boolean } = {}
): StructuredStorySynthesisOutput {
  const answers = ownerMessages(messages).map((m) => m.text.trim());
  const body = (
    retell ? joinShortAnswers(answers.map((text) => retellForObject(text, objectName))) : answers
  ).join('\n\n');
  return {
    title: objectName,
    introduction: introductionFor(objectName),
    body,
    ...peopleAndPlacesIn(body, messages),
  };
}
