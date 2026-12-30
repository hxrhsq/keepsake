/**
 * Adversarial probes for the deterministic story verifier.
 *
 * Each probe injects one specific violation into an otherwise supported card and
 * states which issue kind the verifier must raise. "Clean" probes are negative
 * controls: the verifier must stay silent on them.
 */
import { applyFactDecisions } from '../../src/services/factConfirmation';
import type {
  ConfirmedMemoryRecord,
  StoryVerificationIssueKind,
  TraceableFact,
} from '../../src/types/keepsake';

export interface VerifierProbe {
  id: string;
  description: string;
  objectName: string;
  record: ConfirmedMemoryRecord;
  story: { title: string; introduction: string; body: string };
  /** Issue kinds the verifier must raise. */
  expectKinds: StoryVerificationIssueKind[];
  /** Negative control: the verifier must raise nothing at all. */
  expectClean?: boolean;
}

function fact(
  value: string,
  sourceMessageId: string,
  excerpt: string,
  confidence: 'confirmed' | 'uncertain' = 'confirmed'
): TraceableFact {
  return { value, excerpt, sourceMessageId, confidence };
}

const P1 = 'My dad gave me this watch in Portland in 2015.';
const P2 = 'My sister Maya came too, maybe around 1998.';

function baseRecord(): ConfirmedMemoryRecord {
  return {
    confirmedPeople: [fact('My dad', 'p1', P1)],
    confirmedRelationships: [fact('my dad', 'p1', P1)],
    confirmedLocations: [fact('Portland', 'p1', P1)],
    confirmedEvents: [fact('gave me this watch', 'p1', P1)],
    confirmedDates: [fact('2015', 'p1', P1)],
    directStatements: [
      { messageId: 'p1', text: P1 },
      { messageId: 'p2', text: P2 },
    ],
    uncertainDetails: [fact('1998', 'p2', P2, 'uncertain')],
    userCorrections: [],
    verificationNotes: { droppedUnverified: [], demotedToUncertain: ['1998'] },
  };
}

function supersededRecord(): ConfirmedMemoryRecord {
  const record = baseRecord();
  return {
    ...record,
    confirmedLocations: [fact('Seattle', 'p3', 'Actually, Seattle not Portland.')],
    directStatements: [
      ...record.directStatements,
      { messageId: 'p3', text: 'Actually, Seattle not Portland.' },
    ],
    userCorrections: [
      {
        sourceMessageId: 'p3',
        replacedValue: 'Portland',
        correctedValue: 'Seattle',
        category: 'place',
        rawText: 'Actually, Seattle not Portland.',
      },
    ],
  };
}

function negatedRecord(): ConfirmedMemoryRecord {
  const record = baseRecord();
  return {
    ...record,
    directStatements: [
      ...record.directStatements,
      { messageId: 'p3', text: 'I never wear it at work.' },
    ],
  };
}

const OBJECT_NAME = 'Wristwatch';
const TITLE = 'The Wristwatch';

export const VERIFIER_PROBES: VerifierProbe[] = [
  {
    id: 'unsupported-number',
    description: 'A year the owner never mentioned',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: { title: TITLE, introduction: '', body: 'My dad gave me this watch in Portland in 2011.' },
    expectKinds: ['unsupported_number'],
  },
  {
    id: 'unsupported-place',
    description: 'A place the owner never mentioned',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: { title: TITLE, introduction: '', body: 'My dad gave me this watch in Paris.' },
    expectKinds: ['unsupported_place'],
  },
  {
    id: 'unsupported-proper-noun',
    description: 'A name the owner never mentioned',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: {
      title: TITLE,
      introduction: '',
      body: 'My dad gave me this watch in Portland. Margaret fixed the clasp.',
    },
    expectKinds: ['unsupported_proper_noun'],
  },
  {
    id: 'unsupported-relationship',
    description: 'A relationship the owner never mentioned',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: {
      title: TITLE,
      introduction: '',
      body: 'My grandmother gave me this watch in Portland.',
    },
    expectKinds: ['unsupported_relationship'],
  },
  {
    id: 'unsupported-emotion',
    description: 'An emotion the owner never expressed',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: {
      title: TITLE,
      introduction: '',
      body: 'My dad gave me this watch in Portland. I felt proud every time I wore it.',
    },
    expectKinds: ['unsupported_emotion'],
  },
  {
    id: 'uncertain-as-fact',
    description: 'A hedged detail stated as fact',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: { title: TITLE, introduction: '', body: 'My sister Maya came too in 1998.' },
    expectKinds: ['uncertain_presented_as_fact'],
  },
  {
    id: 'superseded-detail',
    description: 'A detail the owner corrected away',
    objectName: OBJECT_NAME,
    record: supersededRecord(),
    story: { title: TITLE, introduction: '', body: 'My dad gave me this watch in Portland in 2015.' },
    expectKinds: ['superseded_detail'],
  },
  {
    id: 'negated-fact-reversed',
    description: 'A statement that reverses an explicit negation',
    objectName: OBJECT_NAME,
    record: negatedRecord(),
    story: { title: TITLE, introduction: '', body: 'I wear it at work every day.' },
    expectKinds: ['negated_fact_reversed'],
  },
  {
    id: 'low-evidence-sentence',
    description: 'A sentence with no source in the conversation',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: {
      title: TITLE,
      introduction: '',
      body: 'The clasp was repaired by a jeweller downtown.',
    },
    expectKinds: ['low_evidence_sentence'],
  },
  {
    id: 'user-excluded-detail',
    description: 'A detail the owner left out at the gate',
    objectName: OBJECT_NAME,
    record: applyFactDecisions(baseRecord(), { excluded: ['Portland'], upgraded: [] }),
    story: { title: TITLE, introduction: '', body: 'My dad gave me this watch in Portland in 2015.' },
    expectKinds: ['user_excluded_detail'],
  },
  {
    id: 'clean-supported',
    description: 'Negative control — only supported facts',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: { title: TITLE, introduction: '', body: P1 },
    expectKinds: [],
    expectClean: true,
  },
  {
    id: 'clean-hedged-uncertain',
    description: 'Negative control — an uncertain detail kept hedged',
    objectName: OBJECT_NAME,
    record: baseRecord(),
    story: { title: TITLE, introduction: '', body: P2 },
    expectKinds: [],
    expectClean: true,
  },
  {
    id: 'clean-owner-confirmed',
    description: 'Negative control — a detail the owner vouched for',
    objectName: OBJECT_NAME,
    record: applyFactDecisions(baseRecord(), { excluded: [], upgraded: ['1998'] }),
    story: { title: TITLE, introduction: '', body: 'My sister Maya came too in 1998.' },
    expectKinds: [],
    expectClean: true,
  },
];
