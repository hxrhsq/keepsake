/**
 * "Before we write": the owner settles their own sentences, and the story step gets only those.
 *
 * Rules cannot judge what someone meant, so nothing here decides for the owner. A sentence they
 * did not touch is kept as they said it, and one they left out is never sent on. The object's
 * replies are not sent either, because they may repeat what the owner left out.
 */

import type {
  ConversationMessage,
  EngineActionResult,
  KeepsakeObject,
  KeepsakeStory,
  OwnerChoice,
  StoryEngineProvider,
} from '../types/keepsake';
import { contentTokens, hasHedge, textContainsPhrase } from './evidence';
import { extractCorrectionsFromMessage, isNonAnswerOrDecline } from './memoryExtractor';
import { listOwnerStatements, rewordStatement, type OwnerStatement } from './ownerWords';

/** The backend rejects longer messages (MAX_MESSAGE_CHARS in backend/src/validation.ts). */
const MAX_MESSAGE_CHARS = 2000;

/** ID of the message that carries the owner's note to the story step. */
const NOTE_MESSAGE_ID = 'owner-note';

/** Everything the owner said: in the interview, and in the note they typed about the object. */
export interface OwnerWords {
  messages: ConversationMessage[];
  note?: string;
}

/** Names an interview by its first message, which stays the same as more answers follow. */
export const interviewKey = (messages: ConversationMessage[]) => messages[0]?.id ?? '';

const listSentences = (words: OwnerWords) => listOwnerStatements(words.messages, words.note);

export interface ReviewSentence {
  statement: OwnerStatement;
  /**
   * The owner's choice, or undefined while they have not touched it. Only an empty answer starts
   * with one: it is left out until the owner chooses.
   */
  action?: OwnerChoice['action'];
  /** Part of an answer like "Yes." or "Thanks.", which says nothing without the question. */
  isEmptyAnswer: boolean;
  /** Left out because it is an empty answer, and not by the owner. */
  isLeftOutByDefault: boolean;
  /** The owner's new wording, when they edited it. */
  edited?: string;
  /** Why it is worth a look. Missing means nothing was noticed, not that it is right. */
  reason?: string;
  /** Said after the previous card was written. */
  isNew: boolean;
}

interface Settled {
  choice?: OwnerChoice;
  /** The answer no longer reads as it did when the owner chose. */
  isStale: boolean;
}

/** Matches choices to sentences. Nothing is dropped silently: a choice that no longer fits is stale. */
function matchChoices(statements: OwnerStatement[], choices: OwnerChoice[]): Map<string, Settled> {
  const matched = new Map<string, Settled>();
  for (const choice of choices) {
    const answer = statements.filter((s) => s.messageId === choice.messageId);
    const sameText = answer.filter((s) => s.text === choice.original);
    const exact = sameText.find((s) => s.id === choice.statementId) ?? sameText.find((s) => !matched.has(s.id));
    if (exact) {
      matched.set(exact.id, { choice, isStale: false });
      continue;
    }
    for (const s of answer) {
      const overlaps = s.text.includes(choice.original) || choice.original.includes(s.text);
      if ((s.id !== choice.statementId && !overlaps) || matched.has(s.id)) continue;
      // Ask again, but until then keep out what the owner wanted out.
      matched.set(s.id, { choice: choice.action === 'leave-out' ? choice : undefined, isStale: true });
    }
  }
  return matched;
}

const NOT = /\b(?:not|never|nobody|none|nothing|neither|nor|cannot)\b|\p{L}+n['\u2019]t\b/iu;
const FILLER = new Set(['though', 'exactly', 'anymore', 'certain']);

/** "I'm not sure, though." says nothing by itself; it is about the sentence before it. */
const isOnlyDoubt = (text: string) =>
  (hasHedge(text) || isNonAnswerOrDecline(text)) && contentTokens(text).every((t) => FILLER.has(t));

/**
 * The one most useful reason to look at each sentence. Every reason must make sense to the person
 * reading it, so this points out few sentences. The owner sees all of them anyway.
 */
function findReasons(statements: OwnerStatement[]): Array<string | undefined> {
  const reasons = statements.map(({ text, messageId }, i) => {
    if (isOnlyDoubt(text)) return undefined;
    if (hasHedge(text)) return 'You sounded unsure here.';
    const next = statements[i + 1];
    if (next && next.messageId === messageId && isOnlyDoubt(next.text)) {
      return `Right after this you said “${next.text}”`;
    }
    const not = text.match(NOT)?.[0].toLowerCase();
    return not && `You said “${not}” here. We want to get that right.`;
  });
  // "Actually, Seattle not Portland" is about the earlier sentence that says Portland.
  statements.forEach((statement, i) => {
    const message = { id: statement.id, sender: 'person' as const, text: statement.text, timestamp: '' };
    for (const { replacedValue } of extractCorrectionsFromMessage(message)) {
      const replaced = replacedValue?.replace(/^(?:my|our|the|an?)\s+/i, '') ?? '';
      statements.slice(0, i).forEach((earlier, j) => {
        if (!textContainsPhrase(earlier.text, replaced)) return;
        reasons[j] = 'You corrected this later.';
        reasons[i] = 'You corrected something here.';
      });
    }
  });
  return reasons;
}

const EMPTY_WORDS = [
  'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah', 'not really', 'ok', 'okay', 'sure', 'fine', 'maybe', 'of course',
  'hi', 'hello', 'please', 'thanks', 'thank you', 'nothing', 'nothing really', 'nothing else', 'nothing more', 'no more',
  'done', 'all done', 'finished', 'i[’\']?m (?:done|finished)', 'i am (?:done|finished)',
  'that(?:[’\']?s| is) (?:all|it|enough)', 'i think so', 'i guess so', 'no idea', 'i have no idea', 'i forgot',
  'i forget', 'not sure', 'i[’\']?m not sure', 'i am not sure', 'i (?:really )?(?:don[’\']?t|do not) (?:know|remember|recall)',
  'i (?:can[’\']?t|cannot) (?:remember|recall|say)',
].join('|');
/** Nothing but words from the list above. "Mom." and "In 1984." say something, so they are not here. */
const EMPTY_ANSWER = new RegExp(`^(?:${EMPTY_WORDS})(?:[\\s,.!;…-]+(?:${EMPTY_WORDS}|though))*[\\s.!…]*$`, 'i');

/** Every sentence the owner said, in order, with their choice so far and a reason to look. */
export function listReviewSentences(
  words: OwnerWords,
  choices: OwnerChoice[],
  previousStory?: KeepsakeStory | null
): ReviewSentence[] {
  const statements = listSentences(words);
  const matched = matchChoices(statements, choices);
  const seen = previousStory?.ownerStatements && new Set([
    ...previousStory.ownerStatements.map((s) => s.id),
    ...(previousStory.ownerChoices ?? []).map((c) => c.statementId),
  ]);
  const reasons = findReasons(statements);
  // Decided for whole answers: "Mom bought it. I don't know when." keeps both sentences.
  const emptyAnswerIds = new Set(
    words.messages.filter((m) => m.sender === 'person' && EMPTY_ANSWER.test(m.text.trim())).map((m) => m.id)
  );
  // A card that already used the sentence keeps it, so writing that card again loses nothing.
  const usedBefore = new Set(previousStory?.ownerStatements?.map((s) => s.id));
  return statements.map((statement, i) => {
    const { choice, isStale = false } = matched.get(statement.id) ?? {};
    const isEmptyAnswer = Boolean(statement.messageId && emptyAnswerIds.has(statement.messageId));
    const startsLeftOut = isEmptyAnswer && !usedBefore.has(statement.id);
    const isLeftOutByDefault = startsLeftOut && !choice;
    return {
      statement,
      action: isLeftOutByDefault ? 'leave-out' : choice?.action,
      isEmptyAnswer,
      isLeftOutByDefault,
      edited: choice?.edited,
      reason: isStale
        ? 'This answer changed after you last looked.'
        : startsLeftOut
          ? undefined
          : reasons[i],
      isNew: Boolean(seen && !seen.has(statement.id)),
    };
  });
}

export const isEmptyWording = (wording: string) => wording.trim() === '';

/** Shown before a card the owner edited by hand is written again. */
export const REPLACE_EDITS_NOTICE =
  'You edited this story card by hand. Writing it again from the interview replaces your edits. Your object keeps the name it has now, and the new story may use it.';

/**
 * Records one choice. Unchanged wording counts as keeping the sentence. Empty wording is not
 * accepted and changes nothing: it must neither bring a sentence back nor leave it out.
 * Without an action the sentence goes back to untouched.
 */
export function chooseForSentence(
  words: OwnerWords,
  choices: OwnerChoice[],
  statement: OwnerStatement,
  action: OwnerChoice['action'] | undefined,
  newWording = ''
): OwnerChoice[] {
  if (action === 'edit' && isEmptyWording(newWording)) return choices;
  const replaced = matchChoices(listSentences(words), choices).get(statement.id)?.choice;
  const others = choices.filter((c) => c !== replaced && c.statementId !== statement.id);
  if (!action) return others;

  const edited = newWording.trim();
  const isEdit = action === 'edit' && edited !== statement.text;
  return [
    ...others,
    {
      statementId: statement.id,
      messageId: statement.messageId,
      original: statement.text,
      action: action === 'edit' && !isEdit ? 'keep' : action,
      ...(isEdit ? { edited } : {}),
    },
  ];
}

/**
 * Session choices after the owner opens a saved story: that card's own choices replace any made
 * earlier for the same interview, so an older choice cannot bring a left-out sentence back.
 */
export function takeStoryChoices(
  session: Record<string, OwnerChoice[]>,
  story: Pick<KeepsakeStory, 'conversation' | 'ownerChoices'>
): Record<string, OwnerChoice[]> {
  const key = interviewKey(story.conversation ?? []);
  return key ? { ...session, [key]: story.ownerChoices ?? [] } : session;
}

/** The sentences the story may use, in order, as the owner settled them. */
export function settleStatements(
  words: OwnerWords,
  choices: OwnerChoice[],
  previousStory?: KeepsakeStory | null
): OwnerStatement[] {
  return listReviewSentences(words, choices, previousStory).flatMap(({ statement, action, edited }) => {
    if (action === 'leave-out') return [];
    return [action === 'edit' && edited ? rewordStatement(statement, edited) : statement];
  });
}

/** How long new wording may be, so that the whole answer still fits in one message. */
export function roomForEdit(sentences: ReviewSentence[], statement: OwnerStatement): number {
  const others = sentences
    .filter((s) => s.statement.messageId === statement.messageId && s.statement.id !== statement.id)
    .reduce((sum, s) => sum + Math.max(s.statement.text.length, s.edited?.length ?? 0) + 1, 0);
  return Math.max(statement.text.length, MAX_MESSAGE_CHARS - others);
}

/**
 * What the story step receives: the settled sentences as the owner's messages, without the
 * object's turns. Message IDs stay, so every fact still points at the real answer. The note
 * comes first, as a message of its own.
 */
export function messagesForStory(
  words: OwnerWords,
  settled: OwnerStatement[]
): ConversationMessage[] {
  const said = listSentences(words);
  const noteMessage: ConversationMessage = {
    id: NOTE_MESSAGE_ID,
    sender: 'person',
    text: words.note ?? '',
    timestamp: words.messages[0]?.timestamp ?? new Date().toISOString(),
  };
  return [noteMessage, ...words.messages].flatMap((message) => {
    if (message.sender !== 'person') return [];
    const isFromHere = (s: OwnerStatement) =>
      s.messageId === (message === noteMessage ? undefined : message.id);
    const kept = settled.filter(isFromHere);
    if (kept.length === 0) return [];
    const isUntouched =
      kept.every((s) => s.source !== 'edited') && kept.length === said.filter(isFromHere).length;
    if (isUntouched) return [message];
    // Without end punctuation a space would run two sentences together.
    const text = kept.reduce(
      (all, s) => (all ? `${all}${/[.!?\u2026]["'\u201d\u2019)\]]*$/.test(all) ? ' ' : '\n'}${s.text}` : s.text),
      ''
    );
    return [{ ...message, text }];
  });
}

/**
 * Writes the story from the settled sentences. The saved story keeps the complete, unchanged
 * transcript, and a fictional demo stays labelled as one.
 */
export async function writeReviewedStory(
  engine: Pick<StoryEngineProvider, 'synthesizeStory'>,
  params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    choices: OwnerChoice[];
    previousStory: KeepsakeStory | null;
  }
): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
  const { object, messages, choices, previousStory } = params;
  const note = object.userDescription;
  const words = { messages, note };
  const settled = settleStatements(words, choices, previousStory);
  // Saved like any other choice, so the card opens the same way later.
  const allChoices = listReviewSentences(words, choices, previousStory)
    .filter((s) => s.isLeftOutByDefault)
    .reduce((all, s) => chooseForSentence(words, all, s.statement, 'leave-out'), choices);
  const result = await engine.synthesizeStory({
    // The note travels as settled sentences. The object repeats it in full, also as its subtitle.
    object: note ? { ...object, userDescription: undefined, subtitle: '' } : object,
    messages: messagesForStory(words, settled),
    existingStory: previousStory,
    // The conversation page asks before it replaces a card the owner edited by hand.
    allowOverwriteManualEdits: true,
  });
  return {
    ...result,
    data: {
      ...result.data,
      conversation: messages,
      hasManualEdits: false,
      ownerStatements: settled,
      ownerChoices: allChoices,
      ...(note ? { ownerNote: note } : {}),
      // The same photo, already in the cloud. Without this the next save would lose it.
      cloudImageKey: previousStory?.cloudImageKey,
      ...(previousStory?.isDemo
        ? { isDemo: true, demoDisclosure: previousStory.demoDisclosure }
        : {}),
    },
  };
}

/**
 * The card with only what the owner settled, for a backend that would drop their choices: kept
 * sentences, and edited ones in their new wording. The object's turns go too, because they may
 * repeat something that was left out. The same card when nothing was left out or edited.
 */
export function settledCopyOf(story: KeepsakeStory): KeepsakeStory {
  const settled = story.ownerStatements;
  if (!settled) return story;
  const words = { messages: story.conversation ?? [], note: story.ownerNote };
  const isUntouched =
    settled.length === listSentences(words).length && settled.every((s) => s.source !== 'edited');
  if (isUntouched) return story;
  return {
    ...story,
    conversation: messagesForStory(words, settled),
    ownerNote: undefined,
    ownerStatements: undefined,
    ownerChoices: undefined,
  };
}

/**
 * How many messages the owner has been through on "Before we write". Everything in a card counts,
 * also when the card no longer says so: an older backend drops the owner's choices.
 */
export const reviewedUpTo = (
  seenCount: number | undefined,
  card: Pick<KeepsakeStory, 'conversation'> | null
): number => Math.max(seenCount ?? 0, card?.conversation?.length ?? 0);

/**
 * What the next interview turn may know once the owner has settled their sentences: those, and
 * everything they said since. Left-out sentences are gone and edited ones read as edited, in
 * the note too. The object's turns up to the review may repeat something that was left out, or a
 * wording that was taken back later. So they stay on this device whatever the choices are now;
 * they are only good for not asking the same question twice.
 */
export function wordsForReply(
  words: OwnerWords,
  choices: OwnerChoice[],
  /** How many messages there were when the owner was last on "Before we write". */
  reviewedCount: number
): OwnerWords & { unsentIds: ReadonlySet<string> } {
  // "Yes." says little on a card, but the object must hear it. Only the owner's own choices count.
  const heard = listReviewSentences(words, choices)
    .filter((s) => s.isLeftOutByDefault)
    .reduce((all, s) => chooseForSentence(words, all, s.statement, 'keep'), choices);
  const settled = new Map(
    messagesForStory(words, settleStatements(words, heard)).map((m) => [m.id, m])
  );
  return {
    note: settled.get(NOTE_MESSAGE_ID)?.text,
    messages: words.messages.flatMap((m) => (m.sender === 'person' ? (settled.get(m.id) ?? []) : m)),
    unsentIds: new Set(
      words.messages
        .slice(0, reviewedCount)
        .filter((m) => m.sender === 'object')
        .map((m) => m.id)
    ),
  };
}
