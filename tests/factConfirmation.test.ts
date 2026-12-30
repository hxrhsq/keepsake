import { describe, expect, it } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import {
  applyFactDecisions,
  buildFactConfirmationItems,
  EMPTY_FACT_DECISIONS,
  hasOwnerFactConfirmation,
  markFactsConfirmed,
  normalizeFactValue,
} from '../src/services/factConfirmation';
import {
  collectProvenanceFacts,
  segmentTextWithProvenance,
} from '../src/services/provenance';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  TraceableFact,
} from '../src/types/keepsake';

function fact(
  value: string,
  sourceMessageId: string,
  excerpt: string,
  confidence: 'confirmed' | 'uncertain' = 'confirmed'
): TraceableFact {
  return { value, excerpt, sourceMessageId, confidence };
}

const MESSAGES: ConversationMessage[] = [
  { id: 'o1', sender: 'object', text: 'Where did I come from?', timestamp: '2026-01-01T00:00:00.000Z' },
  {
    id: 'p1',
    sender: 'person',
    text: 'My dad gave me this watch in Portland in 2015.',
    timestamp: '2026-01-01T00:01:00.000Z',
  },
  { id: 'o2', sender: 'object', text: 'Who else was there?', timestamp: '2026-01-01T00:02:00.000Z' },
  {
    id: 'p2',
    sender: 'person',
    text: 'My sister Maya came too, maybe around 1998.',
    timestamp: '2026-01-01T00:03:00.000Z',
  },
];

function buildRecord(): ConfirmedMemoryRecord {
  return {
    confirmedPeople: [
      fact('My dad', 'p1', 'My dad gave me this watch in Portland in 2015.'),
      fact('Maya', 'p2', 'My sister Maya came too, maybe around 1998.'),
    ],
    confirmedRelationships: [
      fact('my sister', 'p2', 'My sister Maya came too, maybe around 1998.'),
    ],
    confirmedLocations: [
      fact('Portland', 'p1', 'My dad gave me this watch in Portland in 2015.'),
    ],
    confirmedEvents: [
      fact('gave me this watch', 'p1', 'My dad gave me this watch in Portland in 2015.'),
    ],
    confirmedDates: [fact('2015', 'p1', 'My dad gave me this watch in Portland in 2015.')],
    directStatements: [
      { messageId: 'p1', text: 'My dad gave me this watch in Portland in 2015.' },
      { messageId: 'p2', text: 'My sister Maya came too, maybe around 1998.' },
    ],
    uncertainDetails: [
      fact('1998', 'p2', 'My sister Maya came too, maybe around 1998.', 'uncertain'),
    ],
    userCorrections: [],
    verificationNotes: { droppedUnverified: ['Berlin'], demotedToUncertain: ['1998'] },
  };
}

describe('Feature 1 · Fact confirmation gate', () => {
  it('resolves each fact to the owner answer number and de-duplicates values', () => {
    const items = buildFactConfirmationItems(buildRecord(), MESSAGES, EMPTY_FACT_DECISIONS);

    const dad = items.find((item) => normalizeFactValue(item.value) === 'dad');
    expect(dad?.turnNumber).toBe(1);
    const maya = items.find((item) => normalizeFactValue(item.value) === 'maya');
    expect(maya?.turnNumber).toBe(2);

    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(items.every((item) => item.included)).toBe(true);
    expect(items.find((item) => item.value === '1998')?.confidence).toBe('uncertain');
  });

  it('applies previous owner decisions to the review list', () => {
    const decisions = { excluded: ['portland'], upgraded: ['1998'] };
    const items = buildFactConfirmationItems(buildRecord(), MESSAGES, decisions);

    const portland = items.find((item) => normalizeFactValue(item.value) === 'portland');
    expect(portland?.included).toBe(false);

    const year = items.find((item) => normalizeFactValue(item.value) === '1998');
    expect(year?.confidence).toBe('confirmed');
    expect(year?.upgradedByUser).toBe(true);
    expect(year?.category).toBe('user-confirmed');
  });

  it('removes excluded facts and redacts only the excluded phrase in statements', () => {
    const record = buildRecord();
    record.directStatements = [
      {
        messageId: 'p1',
        text: 'My dad gave me this watch in Portland in 2015. It still runs today.',
      },
    ];

    const next = applyFactDecisions(record, { excluded: ['portland'], upgraded: [] });

    expect(next.confirmedLocations).toHaveLength(0);
    expect(next.confirmedPeople.map((f) => f.value)).toContain('My dad');
    expect(next.directStatements[0].text).toBe(
      'My dad gave me this watch in 2015. It still runs today.'
    );
    expect(next.verificationNotes?.userExcluded).toContain('Portland');
    expect(next.verificationNotes?.droppedUnverified).toEqual(['Berlin']);
  });

  it('drops a statement when redaction would leave nothing usable', () => {
    const record = buildRecord();
    record.directStatements = [{ messageId: 'p1', text: 'Portland.' }];

    const next = applyFactDecisions(record, { excluded: ['portland'], upgraded: [] });
    expect(next.directStatements).toHaveLength(0);
  });

  it('moves owner-vouched uncertain details into userConfirmedDetails', () => {
    const next = applyFactDecisions(buildRecord(), { excluded: [], upgraded: ['1998'] });

    expect(next.uncertainDetails).toHaveLength(0);
    expect(next.userConfirmedDetails?.map((f) => f.value)).toEqual(['1998']);
    expect(next.userConfirmedDetails?.[0].confidence).toBe('confirmed');
  });

  it('records the explicit owner confirmation timestamp', () => {
    const stamped = markFactsConfirmed(buildRecord(), '2026-02-02T00:00:00.000Z');
    expect(stamped.verificationNotes?.userConfirmedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(hasOwnerFactConfirmation(stamped)).toBe(true);
    expect(hasOwnerFactConfirmation(buildRecord())).toBe(false);
  });
});

describe('Feature 1 · Owner exclusions are enforced by the story verifier', () => {
  it('flags a story that mentions a detail the owner left out', () => {
    const record = applyFactDecisions(buildRecord(), { excluded: ['portland'], upgraded: [] });
    const verification = verifyStoryAgainstRecord(
      {
        title: 'The watch from Portland',
        introduction: 'A watch with a story.',
        body: 'My dad gave me this watch in Portland in 2015.',
      },
      record,
      'Watch'
    );

    expect(verification.passed).toBe(false);
    expect(
      verification.issues.some(
        (issue) => issue.kind === 'user_excluded_detail' && issue.value === 'Portland'
      )
    ).toBe(true);
  });

  it('treats owner-confirmed details as supported facts', () => {
    const record = applyFactDecisions(buildRecord(), { excluded: [], upgraded: ['1998'] });
    const verification = verifyStoryAgainstRecord(
      {
        title: 'The watch',
        introduction: 'A watch with a story.',
        body: 'My dad gave me this watch in 2015. My sister Maya came too.',
      },
      record,
      'Watch'
    );

    expect(
      verification.issues.some(
        (issue) => issue.kind === 'unsupported_proper_noun' && issue.value === 'Maya'
      )
    ).toBe(false);
    expect(
      verification.issues.some((issue) => issue.kind === 'uncertain_presented_as_fact')
    ).toBe(false);
  });
});

describe('Feature 1 · End-to-end gate flow with the local engine', () => {
  it('writes a card that honors the owner exclusion and records the confirmation', async () => {
    const engine = new ContextualSimulatedEngine(0);
    const object = SAMPLE_OBJECTS[0];
    const messages: ConversationMessage[] = [
      { id: 'o1', sender: 'object', text: 'Where did I come from?', timestamp: '2026-01-01T00:00:00.000Z' },
      {
        id: 'p1',
        sender: 'person',
        text: 'My dad gave me this watch in Portland in 2015.',
        timestamp: '2026-01-01T00:01:00.000Z',
      },
      {
        id: 'p2',
        sender: 'person',
        text: 'My sister Maya came too, maybe around 1998.',
        timestamp: '2026-01-01T00:02:00.000Z',
      },
    ];

    const extraction = await engine.extractConfirmedMemory({ object, messages });
    const firstLocation = extraction.data.confirmedLocations[0];
    expect(firstLocation, 'local extraction should find at least one place').toBeDefined();

    const excludedValue = normalizeFactValue(firstLocation.value);
    const items = buildFactConfirmationItems(extraction.data, messages, EMPTY_FACT_DECISIONS);
    expect(items.some((item) => normalizeFactValue(item.value) === excludedValue)).toBe(true);

    const decisions = { excluded: [excludedValue], upgraded: [] };
    const effective = markFactsConfirmed(
      applyFactDecisions(extraction.data, decisions),
      '2026-02-02T00:00:00.000Z'
    );
    const result = await engine.synthesizeStoryFromRecord({
      object,
      messages,
      memoryRecord: effective,
    });

    const storyText = `${result.data.title} ${result.data.introduction} ${result.data.body}`.toLowerCase();
    expect(storyText).not.toContain(excludedValue);
    expect(result.data.places.map((place) => place.toLowerCase())).not.toContain(excludedValue);
    expect(
      result.data.verification?.issues.some((issue) => issue.kind === 'user_excluded_detail')
    ).toBe(false);
    expect(hasOwnerFactConfirmation(result.data.memoryRecord)).toBe(true);
  });
});

describe('Feature 2 · Provenance highlights', () => {  it('segments text with longest-match wins and no partial-word matches', () => {
    const facts = collectProvenanceFacts(buildRecord(), MESSAGES);
    const segments = segmentTextWithProvenance(
      'My dad gave me this watch in Portland. Portlandia is not Portland.',
      facts
    );

    const matched = segments.filter((segment) => segment.fact);
    expect(matched.map((segment) => segment.text)).toEqual([
      'My dad',
      'gave me this watch',
      'Portland',
      'Portland',
    ]);
    expect(segments.map((segment) => segment.text).join('')).toBe(
      'My dad gave me this watch in Portland. Portlandia is not Portland.'
    );
    expect(matched[0].fact?.turnNumber).toBe(1);
  });

  it('prefers the longer fact value when two facts overlap', () => {
    const record = buildRecord();
    record.confirmedPeople = [
      fact('Maya', 'p2', 'My sister Maya came too, maybe around 1998.'),
      fact('Maya Lin', 'p2', 'My sister Maya Lin came too, maybe around 1998.'),
    ];
    record.confirmedRelationships = [];
    record.confirmedEvents = [];
    record.confirmedDates = [];
    record.confirmedLocations = [];
    record.uncertainDetails = [];

    const facts = collectProvenanceFacts(record, MESSAGES);
    const segments = segmentTextWithProvenance('Maya Lin designed it.', facts);
    const matched = segments.filter((segment) => segment.fact);

    expect(matched).toHaveLength(1);
    expect(matched[0].text).toBe('Maya Lin');
  });
});
