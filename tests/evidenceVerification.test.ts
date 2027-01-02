import { describe, expect, it } from 'vitest';
import type { ConfirmedMemoryRecord, ConversationMessage } from '../src/types/keepsake';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { synthesizeGroundedStoryFromRecord } from '../src/services/contextualSimulator';

const msg = (id: string, sender: 'person' | 'object', text: string): ConversationMessage => ({
  id,
  sender,
  text,
  timestamp: '2026-01-01T00:00:00.000Z',
});

const MUG_MESSAGES: ConversationMessage[] = [
  msg('o1', 'object', 'So, how did I end up here?'),
  msg('u1', 'person', "I think I got it in Portland, maybe around 2015, but I'm not sure."),
  msg('o2', 'object', 'Is there anything you do feel sure of?'),
  msg('u2', 'person', 'Actually, Seattle not Portland. My roommate Jess gave it to me.'),
];

describe('P0 · Checks on locally written stories', () => {
  const record: ConfirmedMemoryRecord = extractConfirmedMemoryRecord(MUG_MESSAGES);

  it('passes the locally composed grounded story', () => {
    const story = synthesizeGroundedStoryFromRecord(
      { id: 'mug', name: 'Coffee Mug', subtitle: '', archetype: 'mug', imageUrl: '', editorialCaption: '' },
      MUG_MESSAGES,
      record,
      'contextual-simulation'
    );
    expect(story.verification?.passed).toBe(true);
    expect(story.body).toContain('Jess');
    expect(story.body).not.toContain('Portland');
  });

  it('flags invented names, places, years, relationships, emotions and unsourced sentences', () => {
    const result = verifyStoryAgainstRecord(
      {
        title: 'The Coffee Mug & Seattle',
        introduction: 'A coffee mug from Seattle.',
        body:
          'My roommate Jess gave it to me in Seattle in 2017. Her sister Clara painted the handle in Lisbon. ' +
          'I felt so grateful that morning. We spent every winter evening baking bread by the fireplace.',
      },
      record,
      'Coffee Mug'
    );
    const kinds = new Set(result.issues.map((i) => i.kind));
    expect(result.passed).toBe(false);
    expect(kinds).toContain('unsupported_number');
    expect(kinds).toContain('unsupported_proper_noun');
    expect(kinds).toContain('unsupported_place');
    expect(kinds).toContain('unsupported_relationship');
    expect(kinds).toContain('unsupported_emotion');
    expect(kinds).toContain('low_evidence_sentence');
    const values = result.issues.map((i) => i.value);
    expect(values).toEqual(expect.arrayContaining(['2017', 'Clara', 'Lisbon', 'sister']));
  });

  it('flags uncertain details stated as fact and details the user corrected away', () => {
    const asFact = verifyStoryAgainstRecord(
      { title: 'A Mug', introduction: '', body: 'My roommate Jess gave it to me in 2015.' },
      record,
      'Coffee Mug'
    );
    expect(asFact.issues.map((i) => i.kind)).toContain('uncertain_presented_as_fact');

    const hedged = verifyStoryAgainstRecord(
      { title: 'A Mug', introduction: '', body: 'My roommate Jess gave it to me, maybe around 2015.' },
      record,
      'Coffee Mug'
    );
    expect(hedged.passed).toBe(true);

    const superseded = verifyStoryAgainstRecord(
      { title: 'The Coffee Mug & Portland', introduction: '', body: 'My roommate Jess gave it to me.' },
      record,
      'Coffee Mug'
    );
    expect(superseded.issues.map((i) => i.kind)).toContain('superseded_detail');
  });
});
