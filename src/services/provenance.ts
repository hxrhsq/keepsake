import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  FactCategory,
  KeepsakeStory,
  TraceableFact,
} from '../types/keepsake';
import { buildTurnIndex, normalizeFactValue } from './factConfirmation';

export interface ProvenanceFact {
  value: string;
  excerpt: string;
  sourceMessageId: string;
  turnNumber: number | null;
  category: FactCategory;
  confidence: 'confirmed' | 'uncertain';
}

export interface ProvenanceSegment {
  text: string;
  fact?: ProvenanceFact;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Collects every traceable fact of a story record for provenance display, resolving
 * each fact's source message to the owner's answer number.
 */
export function collectProvenanceFacts(
  record: ConfirmedMemoryRecord | undefined,
  messages: ConversationMessage[]
): ProvenanceFact[] {
  if (!record) return [];
  const turnIndex = buildTurnIndex(messages);
  const seen = new Set<string>();
  const facts: ProvenanceFact[] = [];

  const push = (category: FactCategory, fact: TraceableFact) => {
    const norm = normalizeFactValue(fact.value);
    if (!norm || norm.length < 2 || seen.has(norm)) return;
    seen.add(norm);
    facts.push({
      value: fact.value,
      excerpt: fact.excerpt,
      sourceMessageId: fact.sourceMessageId,
      turnNumber: turnIndex.get(fact.sourceMessageId) ?? null,
      category,
      confidence: fact.confidence,
    });
  };

  for (const fact of record.confirmedPeople) push('person', fact);
  for (const fact of record.confirmedRelationships) push('relationship', fact);
  for (const fact of record.confirmedLocations) push('place', fact);
  for (const fact of record.confirmedEvents) push('event', fact);
  for (const fact of record.confirmedDates) push('date', fact);
  for (const fact of record.userConfirmedDetails ?? []) push('user-confirmed', fact);
  for (const fact of record.uncertainDetails) push('uncertain', fact);

  return facts;
}

export function collectStoryProvenanceFacts(story: KeepsakeStory): ProvenanceFact[] {
  return collectProvenanceFacts(story.memoryRecord, story.conversation ?? []);
}

/**
 * Splits text into plain and provenance-tagged segments. Longer fact values win over
 * shorter overlapping ones, and matches never break inside a word.
 */
export function segmentTextWithProvenance(
  text: string,
  facts: ProvenanceFact[]
): ProvenanceSegment[] {
  if (!text) return [{ text }];

  const candidates = facts
    .map((fact) => ({ fact, value: fact.value.trim() }))
    .filter((candidate) => candidate.value.length >= 2)
    .sort((a, b) => b.value.length - a.value.length);

  if (candidates.length === 0) return [{ text }];

  const alternation = candidates.map((candidate) => escapeRegExp(candidate.value)).join('|');
  const regex = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, 'giu');

  const segments: ProvenanceSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push({ text: text.slice(cursor, start) });
    const matched = match[0];
    const fact = candidates.find(
      (candidate) => candidate.value.toLowerCase() === matched.toLowerCase()
    )?.fact;
    segments.push(fact ? { text: matched, fact } : { text: matched });
    cursor = start + matched.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });

  return segments.length > 0 ? segments : [{ text }];
}
