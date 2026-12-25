import { describe, expect, it } from 'vitest';
import type { ConfirmedMemoryRecord, ConversationMessage } from '../src/types/keepsake';
import {
  buildUserMessageEvidence,
  containsFabricatedObjectMemoryClaim,
  validateConfirmedMemoryRecord,
  validateConversationModelOutput,
} from '../src/services/modelValidation';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { synthesizeGroundedStoryFromRecord } from '../src/services/contextualSimulator';
import { ResilientStoryEngine } from '../src/services/aiEngine';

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

const fact = (value: string, sourceMessageId: string, excerpt?: string, confidence = 'confirmed') => ({
  value,
  sourceMessageId,
  excerpt: excerpt ?? value,
  confidence,
});

describe('P0 · Fact evidence verification (Stage A)', () => {
  const evidence = buildUserMessageEvidence(MUG_MESSAGES);

  it('drops facts whose excerpt is not the user\u2019s actual words or cites a non-user message', () => {
    const record = validateConfirmedMemoryRecord(
      {
        confirmedPeople: [
          fact('My roommate Jess', 'u2', 'My roommate Jess gave it to me'),
          fact('Jess', 'u2', 'Jess bought it for my birthday'), // invented excerpt
          fact('My roommate Jess', 'o2', 'My roommate Jess'), // cites the object's message
        ],
        confirmedLocations: [fact('Seattle', 'missing-id', 'Seattle')],
        directStatements: [{ messageId: 'u2', text: 'Jess bought it for me in Seattle.' }],
      },
      evidence
    );
    expect(record).not.toBeNull();
    expect(record!.confirmedPeople.map((f) => f.value)).toEqual(['My roommate Jess']);
    expect(record!.confirmedLocations).toHaveLength(0);
    expect(record!.verificationNotes?.droppedUnverified).toContain('Jess');
    expect(record!.verificationNotes?.droppedUnverified).toContain('Seattle');
    // Paraphrased statement is rejected; we fall back to verbatim user messages.
    expect(record!.directStatements.every((s) => evidence.get(s.messageId)?.includes(s.text))).toBe(true);
  });

  it('drops values that do not appear in the cited message (guesses turned into facts)', () => {
    const record = validateConfirmedMemoryRecord(
      {
        confirmedPeople: [fact('My sister', 'u2', 'My roommate Jess gave it to me')],
        confirmedEvents: [fact('Birthday present', 'u2', 'gave it to me')],
        confirmedDates: [fact('Summer 2016', 'u1')],
      },
      evidence
    );
    expect(record!.confirmedPeople).toHaveLength(0);
    expect(record!.confirmedEvents).toHaveLength(0);
    expect(record!.confirmedDates).toHaveLength(0);
  });

  it('demotes hedged details to uncertain instead of confirming them', () => {
    const record = validateConfirmedMemoryRecord(
      {
        confirmedDates: [fact('2015', 'u1', 'maybe around 2015')],
        confirmedLocations: [fact('Seattle', 'u2', 'Seattle not Portland')],
      },
      evidence
    );
    expect(record!.confirmedDates).toHaveLength(0);
    expect(record!.uncertainDetails.map((f) => f.value)).toContain('2015');
    expect(record!.uncertainDetails.every((f) => f.confidence === 'uncertain')).toBe(true);
    expect(record!.verificationNotes?.demotedToUncertain).toContain('2015');
    expect(record!.confirmedLocations.map((f) => f.value)).toEqual(['Seattle']);
  });

  it('removes values the user explicitly corrected away', () => {
    const record = validateConfirmedMemoryRecord(
      {
        confirmedLocations: [fact('Portland', 'u2', 'Seattle not Portland'), fact('Seattle', 'u2')],
        userCorrections: [
          {
            sourceMessageId: 'u2',
            replacedValue: 'Portland',
            correctedValue: 'Seattle',
            category: 'place',
            rawText: 'Actually, Seattle not Portland.',
          },
        ],
      },
      evidence
    );
    expect(record!.confirmedLocations.map((f) => f.value)).toEqual(['Seattle']);
    expect(record!.userCorrections[0].replacedValue).toBe('Portland');
  });

  it('filters conversation entities to what the user said and blocks broader fabricated claims', () => {
    const transcript = 'My dad gave you to me when I graduated.';
    const validated = validateConversationModelOutput(
      {
        reply: 'Your dad picked well. What happened next?',
        detected_entities: { people: ['My dad', 'My mother'], places: ['Paris'], events: [] },
        emotional_tone: 'warm',
      },
      transcript
    );
    expect(validated!.detected_entities.people).toEqual(['My dad']);
    expect(validated!.detected_entities.places).toEqual([]);

    expect(containsFabricatedObjectMemoryClaim('I still remember that summer in 1998.', transcript)).toBe(true);
    expect(containsFabricatedObjectMemoryClaim('I recall your grandmother holding me.', transcript)).toBe(true);
    expect(containsFabricatedObjectMemoryClaim("I'll never forget the night with Sarah.", transcript)).toBe(true);
    expect(containsFabricatedObjectMemoryClaim('I wonder if you remember Paris?', transcript)).toBe(false);
    expect(containsFabricatedObjectMemoryClaim('I remember your dad handing me over.', transcript)).toBe(false);
  });
});

describe('P0 · Story body verification (Stage B)', () => {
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

  it('live mode falls back to the grounded local story when the model story fails verification', async () => {
    const fetchImpl = (async (url: string) => {
      const path = new URL(url).pathname;
      const body =
        path === '/story/extract'
          ? {
              confirmedPeople: [fact('My roommate Jess', 'u2', 'My roommate Jess gave it to me')],
              confirmedLocations: [fact('Seattle', 'u2', 'Seattle not Portland')],
              directStatements: [{ messageId: 'u2', text: 'My roommate Jess gave it to me.' }],
            }
          : {
              title: 'The Mug from Paris',
              introduction: 'A gift.',
              body: 'Jess bought it in Paris in 2012, and I cried with joy.',
              people: ['My roommate Jess'],
              places: ['Paris'],
            };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;

    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      simulatorDelayMs: 0,
    });
    const result = await engine.synthesizeStory({
      object: { id: 'mug', name: 'Coffee Mug', subtitle: '', archetype: 'mug', imageUrl: '', editorialCaption: '' },
      messages: MUG_MESSAGES,
    });
    expect(result.activeMode).toBe('fallback-simulation');
    expect(result.data.body).not.toContain('Paris');
    expect(result.data.verification?.passed).toBe(true);
  });
});
