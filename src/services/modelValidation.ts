import type {
  ConfirmedMemoryRecord,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
  TraceableFact,
  UserCorrection,
} from '../types/keepsake';
import {
  allContentWordsPresent,
  contentTokens,
  hasHedge,
  isValueLocallyNegated,
  normalizeForEvidence,
  numbersIn,
  relationshipGroupsIn,
  splitEvidenceSegments,
  splitSentences,
  spokenNumberDigits,
  spokenNumberWordsIn,
  stripPossessive,
  textContainsPhrase,
} from './evidence';
import { extractCorrectionsFromMessage, isNonAnswerOrDecline } from './memoryExtractor';

const VALID_TONES = new Set([
  'warm',
  'nostalgic',
  'funny_ordinary',
  'bittersweet',
  'adventurous',
  'hesitant',
  'neutral',
]);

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

function sanitizeStringArray(input: unknown, maxItems = 12): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || clean.length > 80) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Checks if a model reply violates the object-memory guardrail.
 *
 * Any sentence in which the object claims a shared past ("I remember…",
 * "I recall…", "I'll never forget…", "we went/drove/flew/spent/visited/stayed…")
 * is treated as fabricated if it introduces a proper noun, a number/year, or a
 * relationship that the user never mentioned.
 */
export function containsFabricatedObjectMemoryClaim(
  reply: string,
  userTranscript: string,
  objectName = ''
): boolean {
  const claimCue =
    /\b(?:I\s+(?:still\s+|really\s+|clearly\s+)?(?:remember|recall)|I(?:'|\u2019)?ll\s+never\s+forget|I\s+will\s+never\s+forget|I\s+can\s+still\s+(?:see|hear|feel)|we\s+(?:went|drove|flew|spent|visited|stayed|traveled|travelled|walked|danced|sat))\b/i;
  const transcriptNorm = ` ${normalizeForEvidence(userTranscript)} `;
  const objectNorm = ` ${normalizeForEvidence(objectName)} `;
  const transcriptGroups = relationshipGroupsIn(userTranscript);
  const ignoredCaps = new Set(['I', "I'm", "I've", "I'd", "I'll", 'OK', 'Okay']);
  const sentenceStarterWords = new Set([
    'The', 'This', 'That', 'These', 'Those', 'A', 'An', 'It', 'We', 'You', 'He', 'She',
    'They', 'My', 'Our', 'His', 'Her', 'Their', 'In', 'On', 'At', 'When', 'Where', 'Why',
    'How', 'Who', 'What', 'If', 'After', 'Before', 'Once', 'Still', 'Even', 'Sometimes',
    'Years', 'Days', 'There', 'Here', 'From', 'With', 'For', 'Though', 'Because',
  ]);

  for (const sentence of splitSentences(reply)) {
    if (!claimCue.test(sentence)) continue;
    // A question ("Do you remember…?") or wondering is an invitation, not a claim.
    if (/\b(?:do|did|would|can|could)\s+you\s+(?:still\s+)?(?:remember|recall)\b/i.test(sentence)) continue;
    if (/\bI\s+wonder\b/i.test(sentence)) continue;

    const words =
      sentence
        .replace(/[\u2018\u2019]/g, "'")
        .match(/[\p{L}]+(?:'\p{L}+)*/gu) ?? [];
    for (let i = 0; i < words.length; i++) {
      const raw = words[i];
      if (!/^\p{Lu}/u.test(raw)) continue;
      const word = raw.replace(/'s$/i, '');
      if (ignoredCaps.has(raw) || ignoredCaps.has(word)) continue;
      if (i === 0 && sentenceStarterWords.has(word)) continue;
      const norm = normalizeForEvidence(word);
      if (!norm) continue;
      if (!transcriptNorm.includes(` ${norm} `) && !objectNorm.includes(` ${norm} `)) {
        return true;
      }
    }

    for (const num of numbersIn(sentence)) {
      if (!transcriptNorm.includes(` ${num} `) && !transcriptNorm.includes(` ${num}s `)) return true;
    }

    for (const spokenWord of spokenNumberWordsIn(sentence)) {
      const digits = spokenNumberDigits(spokenWord);
      if (
        !transcriptNorm.includes(` ${spokenWord} `) &&
        !(digits && transcriptNorm.includes(` ${digits} `))
      ) {
        return true;
      }
    }

    for (const group of relationshipGroupsIn(sentence)) {
      if (!transcriptGroups.has(group)) return true;
    }
  }
  return false;
}

function filterEntitiesToTranscript(values: string[], userTranscript: string): string[] {
  if (!userTranscript.trim()) return [];
  return values.filter((v) => allContentWordsPresent(v, userTranscript));
}

export function validateConversationModelOutput(
  raw: unknown,
  userTranscript = '',
  objectName = ''
): StructuredConversationResponse | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const reply = typeof obj.reply === 'string' ? obj.reply.trim() : '';
  if (!reply || reply.length < 4 || reply.length > 2000) {
    return null;
  }

  if (containsFabricatedObjectMemoryClaim(reply, userTranscript, objectName)) {
    return null;
  }

  const rawEntities =
    obj.detected_entities && typeof obj.detected_entities === 'object'
      ? (obj.detected_entities as Record<string, unknown>)
      : {};

  const rawTone = typeof obj.emotional_tone === 'string' ? obj.emotional_tone.trim().toLowerCase() : 'neutral';
  const emotionalTone = VALID_TONES.has(rawTone) ? rawTone : 'neutral';
  const suggestedFollowUp =
    typeof obj.suggested_follow_up === 'boolean' ? obj.suggested_follow_up : reply.includes('?');

  return {
    reply,
    // Entities are only kept when the user actually said them.
    detected_entities: {
      people: filterEntitiesToTranscript(sanitizeStringArray(rawEntities.people), userTranscript),
      places: filterEntitiesToTranscript(sanitizeStringArray(rawEntities.places), userTranscript),
      events: filterEntitiesToTranscript(sanitizeStringArray(rawEntities.events), userTranscript),
    },
    emotional_tone: emotionalTone,
    suggested_follow_up: suggestedFollowUp,
  };
}

/** Accepts either a Map of user messageId → text, or a list of messages. */
export type UserMessageEvidence = Map<string, string>;

export function buildUserMessageEvidence(
  messages: Array<{ id: string; sender: string; text: string }>
): UserMessageEvidence {
  const map = new Map<string, string>();
  for (const m of messages) {
    if (m.sender === 'person') map.set(m.id, m.text);
  }
  return map;
}

interface FactCheckContext {
  userMessages: UserMessageEvidence;
  supersededValues: string[];
  notes: { droppedUnverified: string[]; demotedToUncertain: string[] };
}

/** Local clauses of the source message that actually mention the value. */
function segmentsMentioning(source: string, value: string): string[] {
  const valueTokens = contentTokens(value);
  return splitEvidenceSegments(source).filter((s) => {
    if (textContainsPhrase(s, value)) return true;
    if (valueTokens.length === 0) return false;
    return allContentWordsPresent(value, s);
  });
}

/**
 * Keeps only facts that are provably present in the user message they cite.
 * Returns confirmed facts and any facts demoted to uncertain because the user
 * hedged ("maybe", "I think", "not sure", "around 2015"…).
 */
function verifyTraceableFacts(
  input: unknown,
  ctx: FactCheckContext,
  defaultConfidence: 'confirmed' | 'uncertain'
): { kept: TraceableFact[]; demoted: TraceableFact[] } {
  const kept: TraceableFact[] = [];
  const demoted: TraceableFact[] = [];
  if (!Array.isArray(input)) return { kept, demoted };
  const seen = new Set<string>();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const value = typeof rec.value === 'string' ? rec.value.trim() : '';
    if (!value || value.length > 160) continue;
    const sourceMessageId =
      typeof rec.sourceMessageId === 'string' ? rec.sourceMessageId.trim() : '';
    const source = ctx.userMessages.get(sourceMessageId);

    // 1. Must cite a real user message.
    if (source === undefined) {
      ctx.notes.droppedUnverified.push(value);
      continue;
    }

    // 2. The excerpt (if given) must be the user's actual words.
    const rawExcerpt = typeof rec.excerpt === 'string' ? rec.excerpt.trim() : '';
    if (rawExcerpt && !textContainsPhrase(source, rawExcerpt)) {
      ctx.notes.droppedUnverified.push(value);
      continue;
    }

    // 3. The value itself must be supported by the words of that message.
    if (!allContentWordsPresent(value, source)) {
      ctx.notes.droppedUnverified.push(value);
      continue;
    }

    const localSegments = segmentsMentioning(source, value);

    // 3b. Negated statements ("never gave me", "wasn't from") are not confirmed facts.
    if (isValueLocallyNegated(value, source)) {
      ctx.notes.droppedUnverified.push(value);
      continue;
    }

    const excerpt = rawExcerpt || localSegments[0] || value;

    // 4. Hedged statements are never confirmed facts. Scope the hedge check to
    // the local clause(s) mentioning this value, not an unrelated clause in the
    // same sentence or a broad model-supplied full-sentence excerpt.
    let confidence: 'confirmed' | 'uncertain' =
      rec.confidence === 'confirmed' || rec.confidence === 'uncertain'
        ? rec.confidence
        : defaultConfidence;
    if (defaultConfidence === 'uncertain') confidence = 'uncertain';
    const hedged =
      localSegments.length > 0
        ? localSegments.some((s) => hasHedge(s))
        : hasHedge(excerpt);
    const wasConfirmed = confidence === 'confirmed';
    if (hedged) confidence = 'uncertain';

    // 5. Values the user explicitly corrected away are never confirmed.
    if (confidence === 'confirmed') {
      const norm = stripPossessive(value);
      if (ctx.supersededValues.includes(norm)) {
        ctx.notes.droppedUnverified.push(value);
        continue;
      }
    }

    const dedupeKey = `${value.toLowerCase()}::${confidence}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const fact: TraceableFact = { value, sourceMessageId, excerpt, confidence };
    if (confidence === 'uncertain' && wasConfirmed) {
      ctx.notes.demotedToUncertain.push(value);
      demoted.push(fact);
    } else {
      kept.push(fact);
    }
  }

  return { kept, demoted };
}

function mergeUniqueFacts(target: TraceableFact[], extra: TraceableFact[]): void {
  for (const fact of extra) {
    if (!target.some((f) => f.value.toLowerCase() === fact.value.toLowerCase())) {
      target.push(fact);
    }
  }
}

/**
 * Validates a model-produced ConfirmedMemoryRecord against the user's own messages.
 * Every surviving fact is traceable: it cites a real user message, its excerpt is a
 * verbatim part of that message, and its value is made of words the user used.
 */
export function validateConfirmedMemoryRecord(
  raw: unknown,
  userMessages: UserMessageEvidence
): ConfirmedMemoryRecord | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const notes = { droppedUnverified: [] as string[], demotedToUncertain: [] as string[] };

  const directStatements: Array<{ messageId: string; text: string }> = [];
  if (Array.isArray(obj.directStatements)) {
    for (const item of obj.directStatements) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const messageId = typeof rec.messageId === 'string' ? rec.messageId.trim() : '';
      const text = typeof rec.text === 'string' ? rec.text.trim() : '';
      const source = userMessages.get(messageId);
      if (text && source !== undefined && textContainsPhrase(source, text)) {
        directStatements.push({ messageId, text });
      } else if (text) {
        notes.droppedUnverified.push(text.slice(0, 60));
      }
    }
  }
  if (directStatements.length === 0) {
    // Model paraphrased or invented statements: fall back to the user's verbatim words.
    for (const [messageId, text] of userMessages) {
      const trimmed = text.trim();
      if (trimmed && !isNonAnswerOrDecline(trimmed)) {
        directStatements.push({ messageId, text: trimmed });
      }
    }
  }

  const userCorrections: UserCorrection[] = [];
  if (Array.isArray(obj.userCorrections)) {
    for (const item of obj.userCorrections) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const sourceMessageId =
        typeof rec.sourceMessageId === 'string' ? rec.sourceMessageId.trim() : '';
      const correctedValue =
        typeof rec.correctedValue === 'string' ? rec.correctedValue.trim() : '';
      const rawReplaced =
        typeof rec.replacedValue === 'string' ? rec.replacedValue.trim() : undefined;
      const category =
        rec.category === 'person' ||
        rec.category === 'place' ||
        rec.category === 'date' ||
        rec.category === 'detail'
          ? rec.category
          : 'detail';
      const source = userMessages.get(sourceMessageId);
      if (!correctedValue || source === undefined) continue;
      if (!allContentWordsPresent(correctedValue, source)) {
        notes.droppedUnverified.push(correctedValue);
        continue;
      }
      // The replaced value must have been said by the user somewhere, otherwise ignore it.
      const allUserText = Array.from(userMessages.values()).join(' ');
      const replacedValue =
        rawReplaced && allContentWordsPresent(rawReplaced, allUserText) ? rawReplaced : undefined;
      userCorrections.push({
        sourceMessageId,
        replacedValue,
        correctedValue,
        category,
        rawText: source.trim(),
      });
    }
  }

  // Merge deterministic correction extraction over the user's actual messages so
  // a model that omits an explicit correction cannot leave stale values confirmed.
  for (const [messageId, text] of userMessages) {
    for (const localCorr of extractCorrectionsFromMessage({
      id: messageId,
      sender: 'person',
      text,
      timestamp: '',
    })) {
      const duplicate = userCorrections.some(
        (c) =>
          c.correctedValue.toLowerCase() === localCorr.correctedValue.toLowerCase() &&
          (c.replacedValue ?? '').toLowerCase() === (localCorr.replacedValue ?? '').toLowerCase()
      );
      if (!duplicate) userCorrections.push(localCorr);
    }
  }

  const correctedNorms = new Set(userCorrections.map((c) => stripPossessive(c.correctedValue)));
  const supersededValues = userCorrections
    .map((c) => (c.replacedValue ? stripPossessive(c.replacedValue) : ''))
    .filter((v) => v && !correctedNorms.has(v));

  const ctx: FactCheckContext = { userMessages, supersededValues, notes };

  const people = verifyTraceableFacts(obj.confirmedPeople, ctx, 'confirmed');
  const relationships = verifyTraceableFacts(obj.confirmedRelationships, ctx, 'confirmed');
  const locations = verifyTraceableFacts(obj.confirmedLocations, ctx, 'confirmed');
  const events = verifyTraceableFacts(obj.confirmedEvents, ctx, 'confirmed');
  const dates = verifyTraceableFacts(obj.confirmedDates, ctx, 'confirmed');
  const uncertain = verifyTraceableFacts(obj.uncertainDetails, ctx, 'uncertain');

  const uncertainDetails = [...uncertain.kept];
  for (const group of [people, relationships, locations, events, dates]) {
    mergeUniqueFacts(uncertainDetails, group.demoted);
  }

  return {
    confirmedPeople: people.kept,
    confirmedRelationships: relationships.kept,
    confirmedLocations: locations.kept,
    confirmedEvents: events.kept,
    confirmedDates: dates.kept,
    directStatements,
    uncertainDetails,
    userCorrections,
    verificationNotes: {
      droppedUnverified: Array.from(new Set(notes.droppedUnverified)),
      demotedToUncertain: Array.from(new Set(notes.demotedToUncertain)),
    },
  };
}

export function validateStorySynthesisOutput(
  raw: unknown,
  memoryRecord: ConfirmedMemoryRecord
): StructuredStorySynthesisOutput | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const introduction = typeof obj.introduction === 'string' ? obj.introduction.trim() : '';
  const body = typeof obj.body === 'string' ? obj.body.trim() : '';

  if (!title || !body || body.length < 10) {
    return null;
  }

  // Strictly constrain surfaced people & places tags to entities grounded in Stage A confirmed facts
  const allowedPeople = new Set(
    memoryRecord.confirmedPeople.map((p) => p.value.toLowerCase())
  );
  const allowedPlaces = new Set(
    memoryRecord.confirmedLocations.map((p) => p.value.toLowerCase())
  );

  const modelPeople = sanitizeStringArray(obj.people);
  const modelPlaces = sanitizeStringArray(obj.places);

  const groundedPeople =
    allowedPeople.size > 0
      ? modelPeople.filter((p) => allowedPeople.has(p.toLowerCase()))
      : [];
  const groundedPlaces =
    allowedPlaces.size > 0
      ? modelPlaces.filter((p) => allowedPlaces.has(p.toLowerCase()))
      : [];

  return {
    title,
    introduction,
    body,
    people:
      groundedPeople.length > 0
        ? groundedPeople
        : memoryRecord.confirmedPeople.map((f) => f.value),
    places:
      groundedPlaces.length > 0
        ? groundedPlaces
        : memoryRecord.confirmedLocations.map((f) => f.value),
  };
}
