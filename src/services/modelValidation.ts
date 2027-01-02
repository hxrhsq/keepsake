import type {
  ConversationMessage,
  PhotoObservation,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
} from '../types/keepsake';
import {
  findInventionsInReply,
  findInventionsInStory,
  findSentencesUnlikeOwner,
  isTitleFromOwner,
  type Invention,
  type UnlikeOwner,
} from './answerCheck';
import { introductionFor, ownerTextOf, peopleAndPlacesIn } from './ownerStory';
import { claimsHistoryFromPhoto, parsePhotoObservations, photoSourcesOf } from './photoObservations';

/** Why an answer was not used. `value` is for the correction sent to the model only. */
export interface AnswerProblem {
  kind: Invention['kind'] | UnlikeOwner['kind'] | 'malformed' | 'photo_claim';
  value?: string;
}

export type CheckedAnswer<T> = { value: T } | { problems: AnswerProblem[] };

const MALFORMED: { problems: AnswerProblem[] } = { problems: [{ kind: 'malformed' }] };

/**
 * Safely parses raw model text into a JSON object, stripping markdown fences
 * or surrounding commentary if present. Returns null if malformed.
 */
export function extractJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip ```json ... ``` fences if model emitted them
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(unfenced);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback: locate outermost JSON object slice
    const firstBrace = unfenced.indexOf('{');
    const lastBrace = unfenced.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(unfenced.slice(firstBrace, lastBrace + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }

  return null;
}

/**
 * Validates the vision model's JSON. Keeps only details the model marked as certain
 * and that describe something visible; returns null when the output is malformed.
 */
export function validatePhotoVisionOutput(raw: unknown): PhotoObservation[] | null {
  const obj = extractJsonObject(raw);
  if (!obj || !Array.isArray(obj.details)) return null;
  const certain = obj.details.filter(
    (d): d is { detail: unknown } =>
      Boolean(d) && typeof d === 'object' && (d as { certain?: unknown }).certain === true
  );
  return parsePhotoObservations(certain.map((d) => ({ detail: d.detail }))) ?? null;
}

/**
 * Checks what the object says. Only clear inventions are rejected; see answerCheck.ts.
 *
 * `photoObservations` are the details the model was given. The strict photo rules are
 * for the backend, which knows that; the browser cannot tell when a retry left them out.
 */
export function checkInterviewReply(
  raw: unknown,
  context: {
    ownerText: string;
    objectName: string;
    ownerNote?: string;
    photoObservations?: PhotoObservation[];
    applyPhotoRules?: boolean;
  }
): CheckedAnswer<StructuredConversationResponse> {
  const { ownerText, objectName, ownerNote = '', photoObservations = [] } = context;
  const obj = extractJsonObject(raw);
  const reply = typeof obj?.reply === 'string' ? obj.reply.trim() : '';
  if (reply.length < 4 || reply.length > 2000) return MALFORMED;

  const known = [objectName, ownerNote, ...photoObservations.map((o) => o.detail)].join('\n');
  const problems: AnswerProblem[] = findInventionsInReply(reply, ownerText, known);
  if (
    context.applyPhotoRules &&
    photoObservations.length > 0 &&
    claimsHistoryFromPhoto(reply, photoObservations, ownerText, objectName)
  ) {
    problems.push({ kind: 'photo_claim' });
  }
  if (problems.length > 0) return { problems };
  return {
    value: {
      reply,
      ...(photoObservations.length > 0
        ? {
            photo_detail_ids: photoSourcesOf({
              text: reply,
              declared: obj?.photo_detail_ids,
              offered: photoObservations,
              ownerTranscript: ownerText,
              objectName,
            }),
          }
        : {}),
    },
  };
}

/**
 * Checks a story written from the owner's messages. A clear invention in the body is a
 * rejection, and so is a sentence that is too far from theirs. A title is not worth another try: one with new words becomes the object's name.
 */
export function checkStory(
  raw: unknown,
  context: { messages: ConversationMessage[]; objectName: string; ownerNote?: string }
): CheckedAnswer<StructuredStorySynthesisOutput> {
  const { messages, objectName, ownerNote = '' } = context;
  const obj = extractJsonObject(raw);
  const body = typeof obj?.body === 'string' ? obj.body.trim() : '';
  if (body.length < 4 || body.length > 20_000) return MALFORMED;

  const ownerText = ownerTextOf(messages);
  const known = `${objectName}\n${ownerNote}`;
  const problems: AnswerProblem[] = [
    ...findInventionsInStory(body, ownerText, known),
    ...findSentencesUnlikeOwner(body, messages, objectName),
  ];
  if (problems.length > 0) return { problems };

  const title = typeof obj?.title === 'string' ? obj.title.trim() : '';
  const safeTitle =
    title && title.length <= 120 && isTitleFromOwner(title, ownerText, known) ? title : objectName;
  return {
    value: {
      title: safeTitle,
      introduction: introductionFor(objectName),
      body,
      ...peopleAndPlacesIn(`${safeTitle}\n${body}`, messages),
    },
  };
}
