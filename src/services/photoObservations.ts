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
 * detail. Asking about a detail is fine. Stricter than the general guard on purpose:
 * the cost of a false alarm is one reply written without the photo.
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
    if (!isClaim || !aboutDetail) continue;

    if (MEMORY_CLAIM.test(sentence) && tokens.some((t) => detailTokens.has(t) && !userTokens.has(t))) {
      return true;
    }
    if (HISTORY_CLAIM.test(sentence)) {
      const added = tokens.filter((t) => !detailTokens.has(t));
      const unsourced = added.filter((t) => !userTokens.has(t));
      if (userTokens.size === 0 || unsourced.length > added.length / 2) return true;
    }
  }
  return false;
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
  const ownerTokens = new Set(
    contentTokens(
      [
        ownerText,
        ...record.directStatements.map((s) => s.text),
        ...record.userCorrections.map((c) => c.rawText),
      ].join('\n')
    )
  );
  const sentences = splitSentences([story.title, story.introduction, story.body].join('\n')).map(
    (s) => new Set(contentTokens(s))
  );
  for (const observation of observations ?? []) {
    const onlyInPhoto = Array.from(new Set(contentTokens(observation.detail))).filter(
      (t) => !ownerTokens.has(t)
    );
    if (onlyInPhoto.length === 0) continue;
    const needed = Math.min(2, onlyInPhoto.length);
    if (sentences.some((s) => onlyInPhoto.filter((t) => s.has(t)).length >= needed)) {
      return observation;
    }
  }
  return null;
}

export const WITHDRAWN_MESSAGE =
  'I thought I saw something in my photo, but I had it wrong. Never mind that one.';
export const WITHDRAWN_QUESTION =
  'I misread my photo there, so never mind that question.\n\nWhat would you like to tell me about us instead?';

/**
 * Takes back what the object said about a dismissed detail, so the wrong detail is
 * gone from the transcript that later prompts, stories and saves are built from.
 * The owner's own messages are never changed.
 */
export function withdrawDismissedDetail(
  messages: ConversationMessage[],
  dismissed: PhotoObservation,
  remaining: PhotoObservation[],
  objectName: string
): ConversationMessage[] {
  const nameTokens = new Set(contentTokens(objectName));
  const all = contentTokens(dismissed.detail).filter((t) => !nameTokens.has(t));
  const shared = new Set(remaining.flatMap((o) => contentTokens(o.detail)));
  const distinctive = all.filter((t) => !shared.has(t));
  const detailTokens = distinctive.length > 0 ? distinctive : all;

  const saidByOwner = new Set<string>();
  let changed = false;
  const next = messages.map((msg, index) => {
    if (msg.sender === 'person') {
      for (const token of contentTokens(msg.text)) saidByOwner.add(token);
      return msg;
    }
    const spoken = new Set(contentTokens(msg.text));
    // A word the owner had already used is theirs, not the photo's.
    if (!detailTokens.some((t) => spoken.has(t) && !saidByOwner.has(t))) return msg;
    changed = true;
    return {
      ...msg,
      text: index === messages.length - 1 ? WITHDRAWN_QUESTION : WITHDRAWN_MESSAGE,
    };
  });
  return changed ? next : messages;
}
