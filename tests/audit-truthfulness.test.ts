/**
 * Keepsake — Truthfulness & Memory Regression Tests (P0 Audit Fixes)
 *
 * Originally reproduced against commit f0bc98b (7/7 failing before fixes).
 * Permanent regression suite: all 7 must pass after P0 fixes.
 */
import { describe, expect, it } from 'vitest';
import type { ConfirmedMemoryRecord, ConversationMessage } from '../src/types/keepsake';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import {
  validateConfirmedMemoryRecord,
  validateConversationModelOutput,
} from '../src/services/modelValidation';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';

function makeRecord(overrides: Partial<ConfirmedMemoryRecord> = {}): ConfirmedMemoryRecord {
  return {
    confirmedPeople: [
      {
        value: 'My dad',
        sourceMessageId: 'm2',
        excerpt: 'My dad gave me this camera.',
        confidence: 'confirmed',
      },
    ],
    confirmedRelationships: [
      {
        value: 'My dad',
        sourceMessageId: 'm2',
        excerpt: 'My dad gave me this camera.',
        confidence: 'confirmed',
      },
    ],
    confirmedLocations: [],
    confirmedEvents: [],
    confirmedDates: [],
    directStatements: [
      { messageId: 'm2', text: 'My dad gave me this camera when I turned twenty.' },
    ],
    uncertainDetails: [],
    userCorrections: [],
    ...overrides,
  };
}

describe('Audit regression: Stage A / Stage B truthfulness guardrails', () => {
  it('1. flags an invented person name placed in the story title', () => {
    const result = verifyStoryAgainstRecord(
      { title: "Margaret's Old Camera", introduction: '', body: 'My dad gave me this camera.' },
      makeRecord(),
      'Old Camera'
    );
    expect(result.passed).toBe(false);
  });

  it('2. flags an invented person name at the start of an introduction sentence', () => {
    const result = verifyStoryAgainstRecord(
      { title: 'The Camera', introduction: 'Margaret gave me this camera.', body: 'My dad gave me this camera.' },
      makeRecord(),
      'Old Camera'
    );
    expect(result.passed).toBe(false);
  });

  it('3. does not promote a negated action into a confirmed Stage A event', () => {
    const source = 'My dad never gave me this camera; I bought it myself at a thrift store.';
    const record = validateConfirmedMemoryRecord(
      {
        confirmedPeople: [],
        confirmedRelationships: [],
        confirmedLocations: [],
        confirmedEvents: [
          {
            value: 'My dad gave me this camera',
            sourceMessageId: 'm2',
            excerpt: source,
            confidence: 'confirmed',
          },
        ],
        confirmedDates: [],
        directStatements: [{ messageId: 'm2', text: source }],
        uncertainDetails: [],
        userCorrections: [],
      },
      new Map([['m2', source]])
    );
    expect(record?.confirmedEvents ?? []).toHaveLength(0);
  });

  it('4. rejects a Stage B story that states the opposite of a negated user statement', () => {
    const source = 'My dad never gave me this camera; I bought it myself at a thrift store.';
    const record = validateConfirmedMemoryRecord(
      {
        confirmedEvents: [
          {
            value: 'My dad gave me this camera',
            sourceMessageId: 'm2',
            excerpt: source,
            confidence: 'confirmed',
          },
        ],
        directStatements: [{ messageId: 'm2', text: source }],
      },
      new Map([['m2', source]])
    );
    const result = verifyStoryAgainstRecord(
      { title: 'The Camera', introduction: '', body: 'My dad gave me this camera at a thrift store.' },
      record!,
      'Old Camera'
    );
    expect(result.passed).toBe(false);
  });

  it('5. rejects an object reply claiming memory of an unmentioned place at sentence start', () => {
    const validated = validateConversationModelOutput(
      JSON.stringify({
        reply: 'Paris is a city I remember so clearly.',
        detected_entities: { people: [], places: ['Paris'], events: [] },
        emotional_tone: 'nostalgic',
        suggested_follow_up: false,
      }),
      'I grew up in Ohio.',
      'Old Camera'
    );
    expect(validated).toBeNull();
  });
});

describe('Audit regression: local memory extractor corrections & hedges', () => {
  const msg = (id: string, sender: 'object' | 'person', text: string): ConversationMessage => ({
    id,
    sender,
    text,
    timestamp: '2026-12-30T00:00:00.000Z',
  });

  it('6. applies "It was Seattle, not Portland." even without an explicit cue word', () => {
    const record = extractConfirmedMemoryRecord([
      msg('o1', 'object', 'Where did we go?'),
      msg('u1', 'person', 'We drove to Portland.'),
      msg('u2', 'person', 'It was Seattle, not Portland.'),
    ]);
    expect(record.confirmedLocations.map((f) => f.value)).toEqual(['Seattle']);
    expect(record.userCorrections.length).toBeGreaterThan(0);
  });

  it('7. does not demote certain facts in a clause merely because another detail is uncertain', () => {
    const text = "I don't remember the year, but my sister gave it to me in Dublin.";
    const record = validateConfirmedMemoryRecord(
      {
        confirmedPeople: [
          { value: 'my sister', sourceMessageId: 'u1', excerpt: text, confidence: 'confirmed' },
        ],
        confirmedLocations: [
          { value: 'Dublin', sourceMessageId: 'u1', excerpt: text, confidence: 'confirmed' },
        ],
        confirmedRelationships: [],
        confirmedEvents: [],
        confirmedDates: [],
        directStatements: [{ messageId: 'u1', text }],
        uncertainDetails: [],
        userCorrections: [],
      },
      new Map([['u1', text]])
    );
    expect(record?.confirmedPeople.map((f) => f.value)).toContain('my sister');
    expect(record?.confirmedLocations.map((f) => f.value)).toContain('Dublin');
  });
});

