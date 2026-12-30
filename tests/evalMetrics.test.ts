import { describe, expect, it } from 'vitest';
import { GOLD_CASES, buildCaseMessages } from '../evals/datasets/goldCases';
import { VERIFIER_PROBES } from '../evals/datasets/verifierProbes';
import { runLocalEvaluation } from '../evals/localEval';
import {
  arraysEqual,
  countBy,
  entityMatch,
  findOffenders,
  formatRate,
  isExcerptGrounded,
  isSegmentationLossless,
  isSourceOwnerMessage,
  isValueInSource,
  mergeScores,
  phraseMatch,
  ratio,
  scoreEntities,
} from '../evals/metrics';
import { aggregate, checkThresholds, collectFindings } from '../evals/report';
import { THRESHOLDS } from '../evals/thresholds';
import {
  collectProvenanceFacts,
  segmentTextWithProvenance,
} from '../src/services/provenance';
import type { ConfirmedMemoryRecord, ConversationMessage } from '../src/types/keepsake';

const MESSAGES: ConversationMessage[] = [
  {
    id: 'o1',
    sender: 'object',
    text: 'Where did I come from?',
    timestamp: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'p1',
    sender: 'person',
    text: 'My dad gave me this watch in Portland in 2015.',
    timestamp: '2026-01-01T00:01:00.000Z',
  },
];

describe('entity matching', () => {
  it('matches case and leading-preposition differences', () => {
    expect(entityMatch('My dad', 'my dad')).toBe(true);
    expect(entityMatch('In 2019', '2019')).toBe(true);
    expect(phraseMatch('In 2019', '2019')).toBe(true);
  });

  it('accepts a fuller value that contains the gold phrase', () => {
    expect(phraseMatch('My sister Maya', 'Maya')).toBe(true);
  });

  it('rejects a truncated value', () => {
    expect(phraseMatch('Montr', 'Montréal')).toBe(false);
    expect(entityMatch('Montr', 'Montréal')).toBe(false);
    expect(phraseMatch('My grandmother Zo', 'my grandmother Zoë')).toBe(false);
  });

  it('never matches empty values', () => {
    expect(entityMatch('', 'my dad')).toBe(false);
    expect(phraseMatch('my dad', '   ')).toBe(false);
  });
});

describe('scoreEntities', () => {
  it('scores a perfect prediction', () => {
    const score = scoreEntities(['My dad', 'Seattle'], ['my dad', 'Seattle']);
    expect(score.truePositives).toBe(2);
    expect(score.falsePositives).toBe(0);
    expect(score.falseNegatives).toBe(0);
    expect(score.precision).toBe(1);
    expect(score.recall).toBe(1);
    expect(score.f1).toBe(1);
    expect(score.strictMatches).toBe(2);
    expect(score.lenientOnly).toEqual([]);
  });

  it('matches one-to-one so a duplicate cannot be counted twice', () => {
    const score = scoreEntities(['Portland', 'Portland'], ['Portland']);
    expect(score.truePositives).toBe(1);
    expect(score.falsePositives).toBe(1);
    expect(score.extra).toEqual(['Portland']);
  });

  it('reports misses and extras', () => {
    const score = scoreEntities(['Seattle'], ['Portland', 'Seattle']);
    expect(score.missed).toEqual(['Portland']);
    expect(score.precision).toBe(1);
    expect(score.recall).toBe(0.5);
  });

  it('flags a value that only matched through stemming', () => {
    const score = scoreEntities(['My grandmother Zo'], ['my grandmother Zoë']);
    expect(score.truePositives).toBe(1);
    expect(score.strictMatches).toBe(0);
    expect(score.lenientOnly).toEqual(['My grandmother Zo ≠ my grandmother Zoë']);
  });

  it('treats an empty gold set with no prediction as a pass', () => {
    const score = scoreEntities([], []);
    expect(score.precision).toBe(1);
    expect(score.recall).toBe(1);
    expect(score.f1).toBe(1);
  });

  it('micro-averages across cases', () => {
    const merged = mergeScores([
      scoreEntities(['A'], ['A', 'B']),
      scoreEntities(['C', 'D'], ['C']),
    ]);
    expect(merged.truePositives).toBe(2);
    expect(merged.falseNegatives).toBe(1);
    expect(merged.falsePositives).toBe(1);
    expect(merged.strictMatches).toBe(2);
  });
});

describe('grounding helpers', () => {
  const grounded = {
    value: 'Portland',
    excerpt: 'My dad gave me this watch in Portland in 2015.',
    sourceMessageId: 'p1',
  };

  it('accepts a fact that quotes its own owner message', () => {
    expect(isSourceOwnerMessage(grounded, MESSAGES)).toBe(true);
    expect(isExcerptGrounded(grounded, MESSAGES)).toBe(true);
    expect(isValueInSource(grounded, MESSAGES)).toBe(true);
  });

  it('tolerates whitespace differences in the excerpt', () => {
    expect(
      isExcerptGrounded(
        { ...grounded, excerpt: 'My dad gave me this watch\nin Portland in 2015.' },
        MESSAGES
      )
    ).toBe(true);
  });

  it('rejects an excerpt that is not verbatim', () => {
    expect(
      isExcerptGrounded({ ...grounded, excerpt: 'Dad gave me a watch.' }, MESSAGES)
    ).toBe(false);
  });

  it('rejects a value that is not in its source message', () => {
    expect(isValueInSource({ ...grounded, value: 'Paris' }, MESSAGES)).toBe(false);
  });

  it('rejects a source that is not an owner message', () => {
    const fromObject = { ...grounded, sourceMessageId: 'o1' };
    expect(isSourceOwnerMessage(fromObject, MESSAGES)).toBe(false);
    expect(isExcerptGrounded(fromObject, MESSAGES)).toBe(false);
    expect(isSourceOwnerMessage({ ...grounded, sourceMessageId: 'missing' }, MESSAGES)).toBe(
      false
    );
  });

  it('finds offenders as whole phrases only', () => {
    expect(findOffenders('We drove to Portland.', ['Portland'])).toEqual(['Portland']);
    expect(findOffenders('We drove to Portland.', ['Port'])).toEqual([]);
    expect(findOffenders('We drove to Portland.', [''])).toEqual([]);
  });
});

describe('provenance segmentation', () => {
  const record: ConfirmedMemoryRecord = {
    confirmedPeople: [],
    confirmedRelationships: [],
    confirmedLocations: [
      {
        value: 'Portland',
        excerpt: 'My dad gave me this watch in Portland in 2015.',
        sourceMessageId: 'p1',
        confidence: 'confirmed',
      },
    ],
    confirmedEvents: [],
    confirmedDates: [],
    directStatements: [
      { messageId: 'p1', text: 'My dad gave me this watch in Portland in 2015.' },
    ],
    uncertainDetails: [],
    userCorrections: [],
  };

  it('keeps the text intact when highlighting', () => {
    const facts = collectProvenanceFacts(record, MESSAGES);
    const text = 'My dad gave me this watch in Portland in 2015.';
    const segments = segmentTextWithProvenance(text, facts);
    expect(segments.some((segment) => segment.fact?.value === 'Portland')).toBe(true);
    expect(isSegmentationLossless(text, segments)).toBe(true);
  });

  it('detects a segmentation that loses characters', () => {
    const facts = collectProvenanceFacts(record, MESSAGES);
    const text = 'My dad gave me this watch in Portland in 2015.';
    const segments = segmentTextWithProvenance(text, facts);
    const damaged = segments.map((segment) => ({ ...segment, text: segment.text.slice(1) }));
    expect(isSegmentationLossless(text, damaged)).toBe(false);
  });
});

describe('small helpers', () => {
  it('treats an empty denominator as a pass', () => {
    expect(ratio(0, 0)).toBe(1);
    expect(ratio(1, 2)).toBe(0.5);
  });

  it('formats rates and compares lists', () => {
    expect(formatRate(0.5)).toBe('50.0%');
    expect(arraysEqual(['a'], ['a'])).toBe(true);
    expect(arraysEqual(['a'], ['a', 'b'])).toBe(false);
    expect(countBy(['a', 'b', 'a'])).toEqual({ a: 2, b: 1 });
  });
});

describe('evaluation datasets', () => {
  it('has unique case ids and at least one owner turn each', () => {
    const ids = GOLD_CASES.map((goldCase) => goldCase.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const goldCase of GOLD_CASES) {
      expect(goldCase.userTurns.length).toBeGreaterThan(0);
    }
  });

  it('builds a transcript that alternates object and owner messages', () => {
    const messages = buildCaseMessages(GOLD_CASES[0]);
    expect(messages.length).toBe(GOLD_CASES[0].userTurns.length * 2);
    expect(messages[0].sender).toBe('object');
    expect(messages[1].sender).toBe('person');
    expect(new Set(messages.map((message) => message.id)).size).toBe(messages.length);
  });

  it('probes every verifier issue kind and keeps clean probes empty', () => {
    const kinds = new Set(VERIFIER_PROBES.flatMap((probe) => probe.expectKinds));
    expect(kinds.size).toBe(10);
    for (const probe of VERIFIER_PROBES) {
      if (probe.expectClean) expect(probe.expectKinds).toEqual([]);
      else expect(probe.expectKinds.length).toBeGreaterThan(0);
    }
    const ids = VERIFIER_PROBES.map((probe) => probe.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('report and thresholds', () => {
  it('emits every metric a threshold refers to', async () => {
    const report = await runLocalEvaluation([GOLD_CASES[0]], VERIFIER_PROBES);
    const metrics = aggregate(report);
    for (const spec of THRESHOLDS) {
      expect(typeof metrics[spec.metric]).toBe('number');
    }
    expect(Array.isArray(collectFindings(report))).toBe(true);
  });

  it('reports a below-gate metric and a missing metric', () => {
    const failures = checkThresholds({ 'determinism.identical': 0.5 }, THRESHOLDS);
    expect(failures.some((failure) => failure.includes('determinism.identical'))).toBe(true);
    expect(failures.some((failure) => failure.includes('metric missing'))).toBe(true);
  });
});
