/**
 * Pure metric helpers for the local evaluation.
 *
 * Nothing here talks to the network, the DOM or the clock, so the whole module
 * can be unit-tested and re-run deterministically.
 */
import {
  allContentWordsPresent,
  textContainsPhrase,
} from '../src/services/evidence';
import { normalizeFactValue } from '../src/services/factConfirmation';
import type { ProvenanceSegment } from '../src/services/provenance';
import type { ConversationMessage } from '../src/types/keepsake';

/** The subset of a traceable fact the grounding checks need. */
export interface GroundedFactLike {
  value: string;
  excerpt: string;
  sourceMessageId: string;
}

export interface SetScore {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
  /** Gold values with no matching prediction. */
  missed: string[];
  /** Predictions with no matching gold value. */
  extra: string[];
  /** Matches where one side is a whole-word phrase of the other (no stemming). */
  strictMatches: number;
  /** Pairs that only matched leniently, formatted as `predicted ≠ gold`. */
  lenientOnly: string[];
}

/** Ratio that treats "nothing to check" as a pass. */
export function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 1 : numerator / denominator;
}

function f1Of(precision: number, recall: number): number {
  return precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
}

/**
 * Lenient entity comparison, using the same convention as the real-Bedrock
 * evaluator: normalised equality, or every meaningful word of one side present
 * in the other (so "Maya" matches "my sister Maya" and "2015" matches "in 2015").
 */
export function entityMatch(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  if (normalizeFactValue(a) === normalizeFactValue(b)) return true;
  return allContentWordsPresent(a, b) || allContentWordsPresent(b, a);
}

/**
 * Stricter comparison: one side must be a whole-word phrase of the other, with no
 * stemming and no relationship-group equivalence. This is what catches a truncated
 * value such as `Montr` for `Montréal`, which the lenient match accepts.
 */
export function phraseMatch(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  return textContainsPhrase(a, b) || textContainsPhrase(b, a);
}

/** One-to-one matching between predicted and gold entities. */
export function scoreEntities(predicted: string[], gold: string[]): SetScore {
  const usedGold = new Set<number>();
  const extra: string[] = [];
  const lenientOnly: string[] = [];
  let truePositives = 0;
  let strictMatches = 0;

  for (const candidate of predicted) {
    const index = gold.findIndex((value, i) => !usedGold.has(i) && entityMatch(candidate, value));
    if (index === -1) {
      extra.push(candidate);
      continue;
    }
    usedGold.add(index);
    truePositives += 1;
    if (phraseMatch(candidate, gold[index])) {
      strictMatches += 1;
    } else {
      lenientOnly.push(`${candidate} ≠ ${gold[index]}`);
    }
  }

  const missed = gold.filter((_value, i) => !usedGold.has(i));
  const falsePositives = extra.length;
  const falseNegatives = missed.length;
  const precision = ratio(truePositives, truePositives + falsePositives);
  const recall = ratio(truePositives, truePositives + falseNegatives);

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision,
    recall,
    f1: f1Of(precision, recall),
    missed,
    extra,
    strictMatches,
    lenientOnly,
  };
}

/** Micro-averages a list of per-case scores. */
export function mergeScores(scores: SetScore[]): SetScore {
  const truePositives = scores.reduce((sum, s) => sum + s.truePositives, 0);
  const falsePositives = scores.reduce((sum, s) => sum + s.falsePositives, 0);
  const falseNegatives = scores.reduce((sum, s) => sum + s.falseNegatives, 0);
  const precision = ratio(truePositives, truePositives + falsePositives);
  const recall = ratio(truePositives, truePositives + falseNegatives);

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision,
    recall,
    f1: f1Of(precision, recall),
    missed: scores.flatMap((s) => s.missed),
    extra: scores.flatMap((s) => s.extra),
    strictMatches: scores.reduce((sum, s) => sum + s.strictMatches, 0),
    lenientOnly: scores.flatMap((s) => s.lenientOnly),
  };
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function sourceMessageOf(
  fact: GroundedFactLike,
  messages: ConversationMessage[]
): ConversationMessage | undefined {
  return messages.find((message) => message.id === fact.sourceMessageId);
}

/** True when the fact points at one of the owner's own messages. */
export function isSourceOwnerMessage(
  fact: GroundedFactLike,
  messages: ConversationMessage[]
): boolean {
  return sourceMessageOf(fact, messages)?.sender === 'person';
}

/** True when the fact's excerpt is a verbatim part of that owner message. */
export function isExcerptGrounded(
  fact: GroundedFactLike,
  messages: ConversationMessage[]
): boolean {
  const source = sourceMessageOf(fact, messages);
  if (!source || source.sender !== 'person') return false;
  return normalizeWhitespace(source.text).includes(normalizeWhitespace(fact.excerpt));
}

/** True when the fact's value itself appears in that owner message. */
export function isValueInSource(
  fact: GroundedFactLike,
  messages: ConversationMessage[]
): boolean {
  const source = sourceMessageOf(fact, messages);
  if (!source || source.sender !== 'person') return false;
  return textContainsPhrase(source.text, fact.value);
}

/** Values from `values` that appear as whole phrases in `text`. */
export function findOffenders(text: string, values: string[]): string[] {
  return values.filter((value) => value.trim() !== '' && textContainsPhrase(text, value));
}

export function cardProse(story: { title: string; introduction: string; body: string }): string {
  return [story.title, story.introduction, story.body].join('\n');
}

export function cardFullText(story: {
  title: string;
  introduction: string;
  body: string;
  people: string[];
  places: string[];
}): string {
  return [cardProse(story), story.people.join(' '), story.places.join(' ')].join('\n');
}

/** Highlighting must never lose or duplicate characters. */
export function isSegmentationLossless(text: string, segments: ProvenanceSegment[]): boolean {
  return segments.map((segment) => segment.text).join('') === text;
}

/** Formats a 0–1 ratio as a percentage string for reports. */
export function formatRate(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Order-sensitive list comparison used for card tag lists. */
export function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Counts occurrences by key, preserving insertion order. */
export function countBy(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}
