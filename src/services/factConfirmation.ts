import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  FactCategory,
  FactDecisions,
  TraceableFact,
} from '../types/keepsake';
import { splitSentences, stripPossessive, textContainsPhrase } from './evidence';

export const EMPTY_FACT_DECISIONS: FactDecisions = { excluded: [], upgraded: [] };

/** Canonical comparison key for a fact value (accent-free, lower-case, no leading article/possessive). */
export function normalizeFactValue(value: string): string {
  return stripPossessive(value).replace(/\s+/g, ' ').trim();
}

export interface FactConfirmationItem {
  key: string;
  category: FactCategory;
  value: string;
  excerpt: string;
  sourceMessageId: string;
  /** 1-based index of the owner's answer this fact came from (null if not in this conversation). */
  turnNumber: number | null;
  confidence: 'confirmed' | 'uncertain';
  included: boolean;
  upgradedByUser: boolean;
}

const FACT_BUCKETS: Array<{
  category: FactCategory;
  pick: (record: ConfirmedMemoryRecord) => TraceableFact[];
}> = [
  { category: 'person', pick: (r) => r.confirmedPeople },
  { category: 'relationship', pick: (r) => r.confirmedRelationships },
  { category: 'place', pick: (r) => r.confirmedLocations },
  { category: 'event', pick: (r) => r.confirmedEvents },
  { category: 'date', pick: (r) => r.confirmedDates },
  { category: 'user-confirmed', pick: (r) => r.userConfirmedDetails ?? [] },
  { category: 'uncertain', pick: (r) => r.uncertainDetails },
];

/** Maps each owner message id to its 1-based answer number. */
export function buildTurnIndex(messages: ConversationMessage[]): Map<string, number> {
  const index = new Map<string, number>();
  let turn = 0;
  for (const message of messages) {
    if (message.sender !== 'person') continue;
    turn += 1;
    index.set(message.id, turn);
  }
  return index;
}

/**
 * Flattens a Stage A record into the reviewable fact list shown at the confirmation
 * gate, applying the owner's previous decisions (exclusions and certainty upgrades).
 */
export function buildFactConfirmationItems(
  record: ConfirmedMemoryRecord,
  messages: ConversationMessage[],
  decisions: FactDecisions = EMPTY_FACT_DECISIONS
): FactConfirmationItem[] {
  const turnIndex = buildTurnIndex(messages);
  const excluded = new Set(decisions.excluded.map(normalizeFactValue));
  const upgraded = new Set(decisions.upgraded.map(normalizeFactValue));
  const seen = new Set<string>();
  const items: FactConfirmationItem[] = [];

  for (const bucket of FACT_BUCKETS) {
    for (const fact of bucket.pick(record)) {
      const norm = normalizeFactValue(fact.value);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);

      const upgradedByUser = bucket.category === 'user-confirmed' || upgraded.has(norm);
      items.push({
        key: `${bucket.category}:${norm}`,
        category: bucket.category === 'uncertain' && upgradedByUser ? 'user-confirmed' : bucket.category,
        value: fact.value,
        excerpt: fact.excerpt,
        sourceMessageId: fact.sourceMessageId,
        turnNumber: turnIndex.get(fact.sourceMessageId) ?? null,
        confidence: upgradedByUser ? 'confirmed' : fact.confidence,
        included: !excluded.has(norm),
        upgradedByUser,
      });
    }
  }

  return items;
}

function filterExcludedFacts(
  facts: TraceableFact[],
  excluded: Set<string>,
  removed: string[]
): TraceableFact[] {
  const kept: TraceableFact[] = [];
  for (const fact of facts) {
    if (excluded.has(normalizeFactValue(fact.value))) {
      removed.push(fact.value);
      continue;
    }
    kept.push(fact);
  }
  return kept;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Removes an excluded value (plus an optional leading preposition, so "in Portland"
 * does not leave a dangling "in") while keeping the rest of the sentence usable.
 */
function redactExcludedValues(sentence: string, values: string[]): string {
  let out = sentence;
  for (const rawValue of values) {
    const escaped = escapeRegExp(rawValue.trim());
    if (!escaped) continue;
    const pattern = new RegExp(
      `(?:\\b(?:in|at|to|from|near|around|by|of|on)\\s+)?(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
      'giu'
    );
    out = out.replace(pattern, '');
  }
  return out
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim();
}

/**
 * Keeps every sentence of a verbatim statement except the parts that mention an
 * excluded value: those phrases are redacted, and a sentence that becomes too thin
 * to stand on its own is dropped entirely.
 */
function stripExcludedSentences(
  statements: Array<{ messageId: string; text: string }>,
  values: string[]
): Array<{ messageId: string; text: string }> {
  if (values.length === 0) return statements;
  const out: Array<{ messageId: string; text: string }> = [];
  for (const statement of statements) {
    const kept: string[] = [];
    for (const sentence of splitSentences(statement.text)) {
      const mentionsExcluded = values.some(
        (value) => value && textContainsPhrase(sentence, value)
      );
      if (!mentionsExcluded) {
        kept.push(sentence);
        continue;
      }
      const redacted = redactExcludedValues(sentence, values);
      const wordCount = redacted.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 3) kept.push(redacted);
    }
    if (kept.length === 0) continue;
    const text = kept.join(' ');
    out.push(text === statement.text ? statement : { ...statement, text });
  }
  return out;
}

/**
 * Applies the owner's gate decisions to a Stage A record:
 * - excluded values are removed from every bucket and from the verbatim statements,
 *   and recorded in `verificationNotes.userExcluded` so the story verifier can reject them;
 * - values the owner vouched for move from `uncertainDetails` to `userConfirmedDetails`.
 */
export function applyFactDecisions(
  record: ConfirmedMemoryRecord,
  decisions: FactDecisions
): ConfirmedMemoryRecord {
  const excluded = new Set(decisions.excluded.map(normalizeFactValue).filter(Boolean));
  const upgraded = new Set(decisions.upgraded.map(normalizeFactValue).filter(Boolean));
  if (excluded.size === 0 && upgraded.size === 0) return record;

  const removed: string[] = [];
  const upgradedFacts: TraceableFact[] = [];
  const remainingUncertain: TraceableFact[] = [];

  for (const fact of record.uncertainDetails) {
    const norm = normalizeFactValue(fact.value);
    if (excluded.has(norm)) {
      removed.push(fact.value);
      continue;
    }
    if (upgraded.has(norm)) {
      upgradedFacts.push({ ...fact, confidence: 'confirmed' });
      continue;
    }
    remainingUncertain.push(fact);
  }

  const existingUserConfirmed = (record.userConfirmedDetails ?? []).filter((fact) => {
    if (excluded.has(normalizeFactValue(fact.value))) {
      removed.push(fact.value);
      return false;
    }
    return true;
  });

  const userConfirmedDetails = [...existingUserConfirmed];
  for (const fact of upgradedFacts) {
    if (userConfirmedDetails.some((f) => normalizeFactValue(f.value) === normalizeFactValue(fact.value))) {
      continue;
    }
    userConfirmedDetails.push(fact);
  }

  const exclusionMatchers = Array.from(new Set([...removed, ...decisions.excluded]));

  return {
    ...record,
    confirmedPeople: filterExcludedFacts(record.confirmedPeople, excluded, removed),
    confirmedRelationships: filterExcludedFacts(record.confirmedRelationships, excluded, removed),
    confirmedLocations: filterExcludedFacts(record.confirmedLocations, excluded, removed),
    confirmedEvents: filterExcludedFacts(record.confirmedEvents, excluded, removed),
    confirmedDates: filterExcludedFacts(record.confirmedDates, excluded, removed),
    uncertainDetails: remainingUncertain,
    userConfirmedDetails,
    userCorrections: record.userCorrections.filter(
      (correction) => !excluded.has(normalizeFactValue(correction.correctedValue))
    ),
    directStatements: stripExcludedSentences(record.directStatements, exclusionMatchers),
    verificationNotes: {
      droppedUnverified: record.verificationNotes?.droppedUnverified ?? [],
      demotedToUncertain: record.verificationNotes?.demotedToUncertain ?? [],
      userExcluded: Array.from(
        new Set([...(record.verificationNotes?.userExcluded ?? []), ...removed])
      ),
      userConfirmedAt: record.verificationNotes?.userConfirmedAt,
    },
  };
}

/** Stamps the record with the moment the owner explicitly confirmed the fact list. */
export function markFactsConfirmed(
  record: ConfirmedMemoryRecord,
  confirmedAt: string
): ConfirmedMemoryRecord {
  return {
    ...record,
    verificationNotes: {
      droppedUnverified: record.verificationNotes?.droppedUnverified ?? [],
      demotedToUncertain: record.verificationNotes?.demotedToUncertain ?? [],
      userExcluded: record.verificationNotes?.userExcluded,
      userConfirmedAt: confirmedAt,
    },
  };
}

/** True when the owner explicitly confirmed this record's fact list at the gate. */
export function hasOwnerFactConfirmation(record: ConfirmedMemoryRecord | undefined): boolean {
  return Boolean(record?.verificationNotes?.userConfirmedAt);
}
