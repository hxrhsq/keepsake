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
import { hasHedge } from './evidence';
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

const listSentences = (words: OwnerWords) => listOwnerStatements(words.messages, words.note);

export interface ReviewSentence {
  statement: OwnerStatement;
  /** The owner's choice, or undefined while they have not touched it. */
  action?: OwnerChoice['action'];
  /** The owner's new wording, when they edited it. */
  edited?: string;
  /** Short reasons to look at it. Empty means nothing was noticed, not that it is right. */
  notes: string[];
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

function describeReasons(statement: OwnerStatement): string[] {
  // A later sentence can also mark this one. Say so, instead of calling a sure sentence unsure.
  const own = rewordStatement(statement, statement.text).reasons;
  const notes: string[] = [];
  if (own.includes('doubt')) {
    notes.push(
      hasHedge(statement.text)
        ? 'You sounded unsure.'
        : 'This may be a guess, a wish or something you heard.'
    );
  }
  if (own.includes('correction')) notes.push('You may be correcting something here.');
  if (own.includes('negation')) notes.push('This may say that something did not happen.');
  if (own.includes('several')) notes.push('More than one person, place or date here.');

  const later = statement.reasons.filter((r) => !own.includes(r));
  if (later.includes('correction')) notes.push('You may have corrected this later.');
  else if (later.length > 0) notes.push('Something you said later may change this.');
  return notes;
}

/** Every sentence the owner said, in order, with their choice so far and the reasons to look. */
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
  return statements.map((statement) => {
    const { choice, isStale = false } = matched.get(statement.id) ?? {};
    const notes = describeReasons(statement);
    if (isStale) notes.unshift('This answer changed after you last looked.');
    else if (seen && !seen.has(statement.id)) notes.unshift('New since your last card.');
    return { statement, action: choice?.action, edited: choice?.edited, notes };
  });
}

/**
 * Records one choice. New wording that is empty or unchanged is not an edit, so it counts as
 * keeping the sentence. Without an action the sentence goes back to untouched.
 */
export function chooseForSentence(
  words: OwnerWords,
  choices: OwnerChoice[],
  statement: OwnerStatement,
  action: OwnerChoice['action'] | undefined,
  newWording = ''
): OwnerChoice[] {
  const replaced = matchChoices(listSentences(words), choices).get(statement.id)?.choice;
  const others = choices.filter((c) => c !== replaced && c.statementId !== statement.id);
  if (!action) return others;

  const edited = newWording.trim();
  const isEdit = action === 'edit' && edited !== '' && edited !== statement.text;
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

/** The sentences the story may use, in order, as the owner settled them. */
export function settleStatements(
  words: OwnerWords,
  choices: OwnerChoice[]
): OwnerStatement[] {
  return listReviewSentences(words, choices).flatMap(({ statement, action, edited }) => {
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
  const settled = settleStatements(words, choices);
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
      ownerChoices: choices,
      ...(note ? { ownerNote: note } : {}),
      ...(previousStory?.isDemo
        ? { isDemo: true, demoDisclosure: previousStory.demoDisclosure }
        : {}),
    },
  };
}
