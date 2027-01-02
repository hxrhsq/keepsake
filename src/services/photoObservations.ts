/**
 * Rules for details an AI model reports seeing in an object's photo.
 *
 * A photo detail is a visible description, never a memory and never something the
 * owner said. These checks are deterministic and run on the server and again in
 * the browser, whichever model provider produced the detail.
 */

import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  KeepsakeStory,
  PhotoObservation,
} from '../types/keepsake';
import {
  contentTokens,
  knownPlacesIn,
  numbersIn,
  relationshipGroupsIn,
  splitSentences,
  textContainsPhrase,
} from './evidence';

export const MAX_PHOTO_OBSERVATIONS = 4;
const MIN_DETAIL_CHARS = 4;
const MAX_DETAIL_CHARS = 120;

/** Guesses, causes, age, ownership and history: none of these is visible in a photo. */
const INFERENCE_CUE =
  /\b(?:because|due to|caused?|result of|from (?:use|wear|being|years|decades|age|a fall|heavy|frequent|long|repeated)|years?|decades?|century|centuries|old|older|aged?|antique|vintage|retro|era|histor\w*|heirloom|inherit\w*|hand(?:ed)?[- ]?(?:me[- ]?)?down|owner\w*|owned|belong\w*|gift\w*|bought|purchased|souvenir|loved|cherished|treasured|sentimental|memor(?:y|ies)|nostalgi\w*|well[- ]used|dropped|accident\w*|suggest\w*|indicat\w*|impl(?:y|ies|ying)|evidence of|signs? of|likely|probably|possibly|perhaps|maybe|might|may|could|appears?|seems?|seemingly|looks? (?:like|as)|resembl\w*|presumably|unclear)\b/i;

/** People and sensitive traits are out of scope, even when a photo shows them. */
const PERSON_OR_TRAIT =
  /\b(?:persons?|people|man|men|woman|women|boys?|girls?|child|children|kids?|baby|babies|toddlers?|adults?|couples?|family|families|portrait|selfie|he|him|his|she|her|hers|ethnic\w*|race|racial|religio\w*|gender|disab\w*|nationality)\b/i;

const PRIVATE_TEXT =
  /\S+@\S+\.\S+|\d(?:[\s().-]?\d){6,}|\b\d+\s+(?:\w+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd)\b/i;

/** Text read off the object is quoted; a year or place inside quotes is visible, not inferred. */
function withoutQuotedText(detail: string): string {
  return detail.replace(/"[^"]*"/g, ' ').replace(/(^|[\s(])'[^']+'(?=[\s.,;:!?)]|$)/g, '$1 ');
}

/** Returns a clean one-line visible description, or null when the text claims more than that. */
export function sanitizePhotoDetail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const detail = input
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,\s]+$/, '');
  if (detail.length < MIN_DETAIL_CHARS || detail.length > MAX_DETAIL_CHARS) return null;
  if (/[<>{}?]/.test(detail) || PRIVATE_TEXT.test(detail)) return null;
  if (contentTokens(detail).length === 0) return null;

  const described = withoutQuotedText(detail);
  if (INFERENCE_CUE.test(described) || PERSON_OR_TRAIT.test(described)) return null;
  if (/\b(?:1[6-9]|20)\d{2}s?\b/.test(described)) return null;
  if (relationshipGroupsIn(described).size > 0 || knownPlacesIn(described).length > 0) return null;
  return detail;
}

/** Validates observations from the network or storage. Returns undefined when none were supplied. */
export function parsePhotoObservations(input: unknown): PhotoObservation[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: PhotoObservation[] = [];
  const seen = new Set<string>();
  for (const item of input.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const detail = sanitizePhotoDetail(rec.detail);
    if (!detail || seen.has(detail.toLowerCase())) continue;
    seen.add(detail.toLowerCase());
    out.push({
      id:
        typeof rec.id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(rec.id)
          ? rec.id
          : `photo-${out.length + 1}`,
      detail,
      status: rec.status === 'confirmed' || rec.status === 'dismissed' ? rec.status : 'seen',
    });
    if (out.length >= MAX_PHOTO_OBSERVATIONS) break;
  }
  return out;
}

/** Everything the owner has not dismissed. The only list that may reach a prompt or a story. */
export function usablePhotoObservations(
  observations: PhotoObservation[] | undefined
): PhotoObservation[] {
  return (observations ?? []).filter((o) => o.status !== 'dismissed');
}

const HISTORY_CLAIM =
  /\b(?:because|due to|caused|came from|comes from|from (?:a|all|the|that|those|when|years|being)|since|after|when|years?|decades?|century|ago|old|aged|vintage|antique|dropped|fell|fallen|knocked|belonged|owned|gave|gift|bought|travel\w*|journeys?|trips?|adventures?|must have|been through|proof|survived)\b/i;
const MEMORY_CLAIM = /\b(?:remember|recall|never forget|can still (?:see|hear|feel))\b/i;
const NOT_A_CLAIM =
  /\?["'\u201d\u2019]?$|\bI\s+wonder\b|\b(?:don't|do not|can't|cannot|couldn't)\s+(?:know|tell|say|remember|recall)\b|\bno idea\b/i;
const SPELLED_YEAR_OR_COUNT =
  /\b(?:eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\b/gi;

/** A question that leaves the answer to the owner: "How did I get it?", "Do you know…?" */
const OPEN_QUESTION =
  /(?:^|[,;:\u2014-]\s*)(?:and |so |but )?(?:how|what|where|who|when|why|which|do you (?:know|remember)|can you tell)\b/i;
/** …unless it goes on to supply one: "What happened when you dropped me?" */
const PRESUPPOSES =
  /\b(?:when|after|because|since|while|during|from)\s+(?:you|we|he|she|they|i|it|my|your|our|his|her|a|an|the|that|someone)\b|\bhow did (?:you|we|he|she|they)\b/i;
const CREDITS_OWNER =
  /\byou(?:'ve| have)?\s+(?:already\s+|once\s+)?(?:told|said|mentioned|described|explained|showed)\b/i;

/** Capitalized words that read as names: mid-sentence, or a leading possessive ("Margaret's"). */
function namesIn(sentence: string): string[] {
  const words = sentence.replace(/[\u2018\u2019]/g, "'").split(/\s+/);
  const leading = /^["'(\u201c]*([A-Z][a-z]+)'s$/.exec(words[0] ?? '');
  const names = words
    .slice(1)
    .map((w) => w.replace(/^[^A-Za-z]+|[^A-Za-z']+$/g, '').replace(/'s?$/, ''))
    .filter((w) => /^[A-Z][a-z]+$/.test(w) && w !== 'Okay');
  if (leading && !/^(?:There|Here|It|That|This|What|Who|Where|How|When|Let|One|Nobody|Someone)$/.test(leading[1])) {
    names.push(leading[1]);
  }
  return names;
}

/**
 * True when a reply turns the photo into history: it states a cause, age, owner, name
 * or place that neither the owner nor the visible detail supplied, or "remembers" the
 * detail. Asking openly about a detail is fine; a question that supplies a cause, or
 * credits the owner with mentioning the detail, is not. Strict on purpose: the cost of a
 * false alarm is one reply written without the photo.
 */
export function claimsHistoryFromPhoto(
  reply: string,
  observations: PhotoObservation[],
  userTranscript: string,
  objectName: string
): boolean {
  const nameTokens = new Set(contentTokens(objectName));
  const detailText = observations.map((o) => o.detail).join(' ');
  const detailTokens = new Set(contentTokens(detailText).filter((t) => !nameTokens.has(t)));
  const userTokens = new Set(contentTokens(userTranscript));
  const sourced = `${detailText} ${userTranscript} ${objectName}`;
  const sourcedNumbers = new Set(numbersIn(sourced));
  const sourcedGroups = relationshipGroupsIn(sourced);
  let aboutDetail = false;

  for (const sentence of splitSentences(reply)) {
    const tokens = contentTokens(sentence).filter((t) => !nameTokens.has(t));
    const mentionsDetail = tokens.some((t) => detailTokens.has(t));
    // "That was…" right after a detail is still about the detail.
    aboutDetail = aboutDetail || mentionsDetail;
    const isClaim = !NOT_A_CLAIM.test(sentence);

    if (numbersIn(sentence).some((n) => !sourcedNumbers.has(n))) return true;
    if ((sentence.match(SPELLED_YEAR_OR_COUNT) ?? []).some((w) => !textContainsPhrase(sourced, w))) {
      return true;
    }
    if (knownPlacesIn(sentence).some((p) => !textContainsPhrase(sourced, p))) return true;
    if (namesIn(sentence).some((n) => !textContainsPhrase(sourced, n))) return true;
    if (isClaim || mentionsDetail) {
      for (const group of relationshipGroupsIn(sentence)) {
        if (!sourcedGroups.has(group)) return true;
      }
    }
    if (!aboutDetail) continue;
    const added = tokens.filter((t) => !detailTokens.has(t));
    const allFromOwner = added.length > 0 && added.every((t) => userTokens.has(t));
    const newToOwner = tokens.some((t) => detailTokens.has(t) && !userTokens.has(t));
    if (CREDITS_OWNER.test(sentence) && (newToOwner || !allFromOwner)) return true;
    const isQuestion = /\?["'\u201d\u2019]?$/.test(sentence);
    if (isQuestion && !allFromOwner && (!OPEN_QUESTION.test(sentence) || PRESUPPOSES.test(sentence))) {
      return true;
    }
    if (!isClaim) continue;

    if (MEMORY_CLAIM.test(sentence) && newToOwner) return true;
    if (HISTORY_CLAIM.test(sentence)) {
      const unsourced = added.filter((t) => !userTokens.has(t));
      if (userTokens.size === 0 || unsourced.length > added.length / 2) return true;
    }
  }
  return false;
}

/** Words that say where a mark is. One of these alone does not point to a detail. */
const POSITION_WORDS = new Set(
  contentTokens(
    'above across along around back below beside between bottom centre center corner edge front inner inside left lower middle near outer outside part rear right side surface top under underside upper'
  )
);

/** True when a sentence uses a detail's own words and the owner never used them. */
function statesPhotoDetail(
  sentence: string,
  observation: PhotoObservation,
  ownerTokens: Set<string>
): boolean {
  const spoken = new Set(contentTokens(sentence));
  const fromPhoto = Array.from(new Set(contentTokens(observation.detail))).filter(
    (t) => spoken.has(t) && !ownerTokens.has(t)
  );
  return fromPhoto.length >= 2 || fromPhoto.some((t) => !POSITION_WORDS.has(t));
}

function ownerTokensOf(record: ConfirmedMemoryRecord | undefined, ownerText: string): Set<string> {
  return new Set(
    contentTokens(
      [
        ownerText,
        ...(record?.directStatements ?? []).map((s) => s.text),
        ...(record?.userCorrections ?? []).map((c) => c.rawText),
      ].join('\n')
    )
  );
}

/**
 * Finds a photo detail that a story states although the owner never said it.
 * Photo details belong in `photoObservations`, labelled; the prose is the owner's.
 */
export function findPhotoDetailInStoryText(
  story: { title: string; introduction: string; body: string },
  record: ConfirmedMemoryRecord,
  observations: PhotoObservation[] | undefined,
  ownerText: string
): PhotoObservation | null {
  const ownerTokens = ownerTokensOf(record, ownerText);
  const sentences = splitSentences([story.title, story.introduction, story.body].join('\n'));
  return (
    (observations ?? []).find((o) => sentences.some((s) => statesPhotoDetail(s, o, ownerTokens))) ??
    null
  );
}

/**
 * Takes a dismissed detail out of an existing story. Sentences the app wrote are
 * dropped. Text the owner has edited is never changed; the sentences that still
 * mention the detail are returned so the owner can be asked to check them.
 */
export function removeDetailFromStory(
  story: KeepsakeStory,
  dismissed: PhotoObservation,
  ownerNote = ''
): { story: KeepsakeStory; toCheck: string[] } {
  const ownerTokens = ownerTokensOf(
    story.memoryRecord,
    [
      story.objectName,
      ...(story.ownerStatements
        ? story.ownerStatements.map((s) => s.text)
        : [ownerNote, ...story.conversation.filter((m) => m.sender === 'person').map((m) => m.text)]),
    ].join('\n')
  );
  const isAffected = (sentence: string) => statesPhotoDetail(sentence, dismissed, ownerTokens);
  if (story.hasManualEdits) {
    const text = [story.title, story.introduction, story.body].join('\n');
    return { story, toCheck: splitSentences(text).filter(isAffected) };
  }

  const clean = (text: string) =>
    text
      .split(/\n{2,}/)
      .map((paragraph) => splitSentences(paragraph).filter((s) => !isAffected(s)).join(' '))
      .filter(Boolean)
      .join('\n\n');
  const ownWords = (story.memoryRecord?.directStatements ?? []).map((s) => s.text).join('\n\n');
  return {
    story: {
      ...story,
      title: isAffected(story.title) ? story.objectName : story.title,
      introduction: clean(story.introduction),
      body: clean(story.body) || ownWords,
    },
    toCheck: [],
  };
}

/**
 * Which of the details on offer an object message is, or may be, based on.
 *
 * The model is asked to name them, but it can leave one out or paraphrase it. So its
 * answer only ever adds: a detail whose words appear counts too, and a question that
 * picks up nothing the owner said counts as possibly based on every detail on offer.
 */
export function photoSourcesOf(params: {
  text: string;
  declared: unknown;
  offered: PhotoObservation[];
  ownerTranscript: string;
  objectName: string;
}): string[] {
  const { offered } = params;
  if (offered.length === 0) return [];
  const ownerTokens = new Set(contentTokens(params.ownerTranscript));
  const nameTokens = new Set(contentTokens(params.objectName));
  const spoken = new Set(
    contentTokens(params.text).filter((t) => !ownerTokens.has(t) && !nameTokens.has(t))
  );
  const declared = new Set(Array.isArray(params.declared) ? params.declared : []);
  const named = offered.filter(
    (o) => declared.has(o.id) || contentTokens(o.detail).some((t) => spoken.has(t))
  );
  if (named.length > 0) return named.map((o) => o.id);

  const sentences = splitSentences(params.text);
  const questions = sentences.filter((s) => /\?["'\u201d\u2019]?$/.test(s));
  const isAboutOwnersWords = (s: string) => contentTokens(s).some((t) => ownerTokens.has(t));
  return (questions.length > 0 ? questions : sentences).every(isAboutOwnersWords)
    ? []
    : offered.map((o) => o.id);
}

export const WITHDRAWN_MESSAGE =
  'This may have been about a photo detail you removed, so I am taking it back.';
export const WITHDRAWN_QUESTION =
  'I misread my photo there, so never mind that question.\n\nWhat would you like to tell me about us instead?';

/**
 * Takes back every object message that was, or may have been, based on a dismissed
 * detail, so it is gone from the transcript that later prompts, stories and saves are
 * built from. The owner's own messages are never changed.
 */
export function withdrawDismissedDetail(
  messages: ConversationMessage[],
  dismissed: PhotoObservation,
  remaining: PhotoObservation[],
  objectName: string
): ConversationMessage[] {
  let ownerTranscript = '';
  let changed = false;
  const next = messages.map((msg, index) => {
    if (msg.sender === 'person') {
      ownerTranscript += `${msg.text}\n`;
      return msg;
    }
    // Messages saved before sources were recorded are judged by their words alone.
    const sources =
      msg.photoObservationIds ??
      photoSourcesOf({
        text: msg.text,
        declared: undefined,
        offered: [dismissed, ...remaining],
        ownerTranscript,
        objectName,
      });
    if (!sources.includes(dismissed.id)) return msg;
    changed = true;
    return {
      ...msg,
      text: index === messages.length - 1 ? WITHDRAWN_QUESTION : WITHDRAWN_MESSAGE,
      photoObservationIds: [],
    };
  });
  return changed ? next : messages;
}
