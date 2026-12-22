import type {
  ConfirmedMemoryRecord,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
  TraceableFact,
  UserCorrection,
} from '../types/keepsake';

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
 * Checks if a model reply violates the object-memory guardrail by claiming
 * "I remember when we went to <Place>" for a proper place never mentioned by the user.
 */
export function containsFabricatedObjectMemoryClaim(
  reply: string,
  userTranscript: string
): boolean {
  const claimRegex =
    /\bI\s+(?:still\s+)?remember\s+(?:the\s+(?:night|day|summer|winter|time|trip)\s+)?(?:we\s+(?:went|drove|flew|were|spent)\s+(?:to|in)\s+|when\s+we\s+(?:went|visited)\s+)([A-Z][a-z]{2,20}(?:\s+[A-Z][a-z]{2,20})?)/g;
  const lowerTranscript = userTranscript.toLowerCase();
  let match: RegExpExecArray | null;
  while ((match = claimRegex.exec(reply)) !== null) {
    const claimedPlace = match[1].trim().toLowerCase();
    if (claimedPlace && !lowerTranscript.includes(claimedPlace)) {
      return true;
    }
  }
  return false;
}

export function validateConversationModelOutput(
  raw: unknown,
  userTranscript = ''
): StructuredConversationResponse | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const reply = typeof obj.reply === 'string' ? obj.reply.trim() : '';
  if (!reply || reply.length < 4 || reply.length > 2000) {
    return null;
  }

  if (containsFabricatedObjectMemoryClaim(reply, userTranscript)) {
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
    detected_entities: {
      people: sanitizeStringArray(rawEntities.people),
      places: sanitizeStringArray(rawEntities.places),
      events: sanitizeStringArray(rawEntities.events),
    },
    emotional_tone: emotionalTone,
    suggested_follow_up: suggestedFollowUp,
  };
}

function sanitizeTraceableFacts(
  input: unknown,
  validMessageIds: Set<string>,
  defaultConfidence: 'confirmed' | 'uncertain'
): TraceableFact[] {
  if (!Array.isArray(input)) return [];
  const results: TraceableFact[] = [];
  const seen = new Set<string>();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const value = typeof rec.value === 'string' ? rec.value.trim() : '';
    const sourceMessageId =
      typeof rec.sourceMessageId === 'string' ? rec.sourceMessageId.trim() : '';
    const excerpt = typeof rec.excerpt === 'string' ? rec.excerpt.trim() : value;
    const confidence =
      rec.confidence === 'confirmed' || rec.confidence === 'uncertain'
        ? rec.confidence
        : defaultConfidence;

    if (!value) continue;
    if (validMessageIds.size > 0 && !validMessageIds.has(sourceMessageId)) {
      continue;
    }

    const dedupeKey = `${value.toLowerCase()}::${confidence}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      results.push({ value, sourceMessageId, excerpt, confidence });
    }
  }

  return results;
}

export function validateConfirmedMemoryRecord(
  raw: unknown,
  validMessageIds: Set<string>
): ConfirmedMemoryRecord | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const directStatements: Array<{ messageId: string; text: string }> = [];
  if (Array.isArray(obj.directStatements)) {
    for (const item of obj.directStatements) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const messageId = typeof rec.messageId === 'string' ? rec.messageId.trim() : '';
      const text = typeof rec.text === 'string' ? rec.text.trim() : '';
      if (text && (validMessageIds.size === 0 || validMessageIds.has(messageId))) {
        directStatements.push({ messageId, text });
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
      const replacedValue =
        typeof rec.replacedValue === 'string' ? rec.replacedValue.trim() : undefined;
      const rawText = typeof rec.rawText === 'string' ? rec.rawText.trim() : correctedValue;
      const category =
        rec.category === 'person' ||
        rec.category === 'place' ||
        rec.category === 'date' ||
        rec.category === 'detail'
          ? rec.category
          : 'detail';

      if (correctedValue && (validMessageIds.size === 0 || validMessageIds.has(sourceMessageId))) {
        userCorrections.push({
          sourceMessageId,
          replacedValue,
          correctedValue,
          category,
          rawText,
        });
      }
    }
  }

  return {
    confirmedPeople: sanitizeTraceableFacts(obj.confirmedPeople, validMessageIds, 'confirmed'),
    confirmedRelationships: sanitizeTraceableFacts(
      obj.confirmedRelationships,
      validMessageIds,
      'confirmed'
    ),
    confirmedLocations: sanitizeTraceableFacts(
      obj.confirmedLocations,
      validMessageIds,
      'confirmed'
    ),
    confirmedEvents: sanitizeTraceableFacts(obj.confirmedEvents, validMessageIds, 'confirmed'),
    confirmedDates: sanitizeTraceableFacts(obj.confirmedDates, validMessageIds, 'confirmed'),
    directStatements,
    uncertainDetails: sanitizeTraceableFacts(obj.uncertainDetails, validMessageIds, 'uncertain'),
    userCorrections,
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
