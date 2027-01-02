/**
 * Puts the owner's own words next to each sentence of a story card.
 *
 * It shows what to compare and never decides that a sentence is right (see ownerWords.ts).
 * Worked out again each time a card is shown, so stories saved earlier work unchanged.
 */

import type { KeepsakeStory, PhotoObservation, StorySentenceTrace } from '../types/keepsake';
import { STOPWORDS, normalizeForEvidence } from './evidence';
import {
  closestStatement,
  listOwnerStatements,
  namesSeveralPeople,
  type CheckReason,
  type ClosestStatement,
  type OwnerStatement,
} from './ownerWords';
import { splitStorySentences } from './sentenceSplitter';

export interface TracedSentence {
  trace: StorySentenceTrace;
  /** The quote to show: the owner's words, or the photo detail when `photo` is set. */
  closest: ClosestStatement | null;
  photo?: PhotoObservation;
  /** True when the owner should be asked to check this sentence. */
  needsCheck: boolean;
  /** The line only names the object, so there is nothing to compare. */
  isObjectName: boolean;
}

export interface TracedBlock {
  kind: 'introduction' | 'paragraph';
  sentences: TracedSentence[];
}

export interface TracedStory {
  blocks: TracedBlock[];
  checkCount: number;
  editedCount: number;
  hasConversation: boolean;
  /** The card was edited before Keepsake kept the earlier text, so those edits cannot be told apart. */
  hasUnknownEdits: boolean;
}

interface TraceOptions {
  /** Compare with this message only. Used by the example card, whose lines name their message. */
  messageId?: string;
  /** What the sentence before this one was compared with; null if it was edited or had no quote. */
  previous?: ClosestStatement | null;
}

const PRONOUN = /\b(?:he|him|his|she|her|hers|they|them|their)\b/i;

/** Returns a function that compares one sentence at a time. */
export function createSentenceTracer(story: KeepsakeStory): (sentence: string, options?: TraceOptions) => TracedSentence {
  const objectName = story.textBeforeEdits?.objectName || story.objectName || '';
  const everySentence = listOwnerStatements(story.conversation ?? []);
  const isSettled = story.ownerStatements !== undefined;
  const statements = story.ownerStatements ?? everySentence;
  const hasSeveralPeople = namesSeveralPeople([...everySentence, ...statements]);
  const position = new Map(everySentence.map((s, i) => [s.id, i]));
  /** The story goes from one quote to the next as the owner did, so "she" is still the same person. */
  const follows = (current: ClosestStatement, previous: ClosestStatement | null) => {
    const [now, before] = [position.get(current.statement.id), position.get(previous?.statement.id ?? '')];
    return now !== undefined && before !== undefined && (now === before || now === before + 1);
  };
  const photos = (story.photoObservations ?? []).filter((p) => p.status !== 'dismissed' && p.detail?.trim());
  const photoStatements = photos.map((p): OwnerStatement => ({ id: p.id, source: 'note', text: p.detail, reasons: [] }));
  const nameOnly = (text: string) => normalizeForEvidence(text).replace(/^(?:a|an|the|my|this)\s+/, '');

  return (sentence, { messageId, previous = null } = {}) => {
    const make = (
      kind: StorySentenceTrace['kind'],
      closest: ClosestStatement | null,
      rest: Partial<TracedSentence> = {}
    ): TracedSentence => ({
      trace: {
        sentence,
        sourceMessageIds: kind === 'said' && closest?.statement.messageId ? [closest.statement.messageId] : [],
        photoObservationIds: rest.photo ? [rest.photo.id] : [],
        kind,
      },
      closest,
      needsCheck: !closest || closest.reasons.length > 0,
      isObjectName: false,
      ...rest,
    });

    if (nameOnly(sentence) && nameOnly(sentence) === nameOnly(objectName)) {
      return make('unsupported', null, { needsCheck: false, isObjectName: true });
    }
    const own = closestStatement(
      sentence,
      messageId ? statements.filter((s) => s.messageId === messageId) : statements,
      objectName,
      { isSettled }
    );
    if (!own || own.newWords.length > 0) {
      const seen = closestStatement(sentence, photoStatements, objectName);
      // Only a sentence whose every meaningful word is in the detail is about the photo.
      if (seen && seen.newWords.every((word) => STOPWORDS.has(word))) {
        return make('photo', seen, { photo: photos.find((p) => p.id === seen.statement.id) });
      }
    }
    if (own && hasSeveralPeople && PRONOUN.test(sentence) && !own.reasons.includes('several') && !follows(own, previous)) {
      return make('said', { ...own, reasons: [...own.reasons, 'several' satisfies CheckReason] });
    }
    return make(own ? 'said' : 'unsupported', own);
  };
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const allSentences = (...texts: Array<string | undefined>) =>
  texts.flatMap((text) => splitStorySentences(text ?? '').map((s) => s.text));

/** Finds sentences the owner changed, moved or repeated, by lining both versions up in order. */
function findEdited(original: string[], current: string[]): Set<number> {
  const same = (i: number, j: number) => squash(original[i]) === squash(current[j]);
  const common = Array.from({ length: original.length + 1 }, () => new Array<number>(current.length + 1).fill(0));
  for (let i = original.length - 1; i >= 0; i--) {
    for (let j = current.length - 1; j >= 0; j--) {
      common[i][j] = same(i, j) ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const edited = new Set(current.keys());
  for (let i = 0, j = 0; i < original.length && j < current.length; ) {
    if (same(i, j)) {
      edited.delete(j++);
      i++;
    } else if (common[i + 1][j] >= common[i][j + 1]) i++;
    else j++;
  }
  return edited;
}

/** Compares the introduction and every paragraph of a card, in reading order. */
export function traceStory(story: KeepsakeStory): TracedStory {
  const trace = createSentenceTracer(story);
  const texts: Array<{ kind: TracedBlock['kind']; text: string; messageId?: string }> = [
    { kind: 'introduction', text: story.introduction ?? '' },
  ];
  if (!story.hasManualEdits && story.provenanceLines?.length) {
    for (const line of story.provenanceLines) {
      texts.push({ kind: 'paragraph', text: line.text, messageId: line.sourceMessageId });
    }
  } else {
    for (const text of (story.body ?? '').split(/\n{2,}/)) texts.push({ kind: 'paragraph', text });
  }

  const before = story.textBeforeEdits;
  const edited = before
    ? findEdited(allSentences(before.introduction, before.body), texts.flatMap((t) => allSentences(t.text)))
    : new Set<number>();

  let index = -1;
  let previous: ClosestStatement | null = null;
  const blocks = texts
    .map(({ kind, text, messageId }): TracedBlock => ({
      kind,
      sentences: allSentences(text).map((sentence) => {
        index++;
        if (!edited.has(index)) {
          const traced = trace(sentence, { messageId, previous });
          previous = traced.closest;
          return traced;
        }
        previous = null;
        return {
          trace: { sentence, sourceMessageIds: [], photoObservationIds: [], kind: 'edited' },
          closest: null,
          needsCheck: false,
          isObjectName: false,
        };
      }),
    }))
    .filter((block) => block.sentences.length > 0);

  const all = blocks.flatMap((block) => block.sentences);
  return {
    blocks,
    checkCount: all.filter((s) => s.needsCheck).length,
    editedCount: edited.size,
    hasConversation: Boolean(story.ownerStatements?.length) || (story.conversation ?? []).some((m) => m.sender === 'person'),
    hasUnknownEdits: Boolean(story.hasManualEdits && (!before || before.hadEarlierEdits)),
  };
}

/** Keeps the text from before the first edit, so edited sentences can be recognised later. */
export function rememberTextBeforeEdits(story: KeepsakeStory): KeepsakeStory['textBeforeEdits'] {
  if (story.textBeforeEdits) return story.textBeforeEdits;
  return {
    objectName: story.objectName ?? '',
    introduction: story.introduction ?? '',
    body: story.body ?? '',
    ...(story.hasManualEdits ? { hadEarlierEdits: true } : {}),
  };
}
