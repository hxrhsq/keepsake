import { describe, expect, it } from 'vitest';
import { synthesizeGroundedStoryFromRecord } from '../src/services/contextualSimulator';
import { buildFactConfirmationItems } from '../src/services/factConfirmation';
import {
  buildConversationMemoryState,
  extractConfirmedMemoryRecord,
  extractPeopleFromText,
  extractPlacesFromText,
  isNonAnswerOrDecline,
} from '../src/services/memoryExtractor';
import { collectProvenanceFacts } from '../src/services/provenance';
import type { ConversationMessage, KeepsakeObject } from '../src/types/keepsake';

/**
 * Regression tests for the four defects the local evaluation (`npm run eval`)
 * surfaced in the deterministic extractor:
 *   1. accented names and places were truncated ("Montréal" → "Montr");
 *   2. a decline was stored as an uncertain fact and offered at the gate;
 *   3. some decline phrasings were not recognised at all;
 *   4. a corrected-away value stayed in uncertainDetails.
 */

const mug: KeepsakeObject = {
  id: 'test-mug',
  name: 'Coffee Mug',
  subtitle: 'Test',
  archetype: 'mug',
  imageUrl: '/images/objects/coffee-mug.jpg',
  editorialCaption: '',
};

function turns(...texts: string[]): ConversationMessage[] {
  return texts.map((text, index) => ({
    id: `u${index + 1}`,
    sender: 'person' as const,
    text,
    timestamp: '2026-12-30T00:00:00Z',
  }));
}

describe('Unicode names and places', () => {
  it('keeps accented names and places whole', () => {
    expect(extractPeopleFromText('My grandmother Zoë gave me this recipe card.')).toContain(
      'My grandmother Zoë'
    );
    expect(extractPlacesFromText('She wrote it in Montréal.')).toContain('Montréal');
  });

  it('grounds accented values in the owner message they came from', () => {
    const messages = turns(
      'My grandmother Zoë gave me this recipe card.',
      'She wrote it in Montréal.'
    );
    const record = extractConfirmedMemoryRecord(messages);

    expect(record.confirmedPeople.map((f) => f.value)).toEqual(['My grandmother Zoë']);
    expect(record.confirmedLocations.map((f) => f.value)).toEqual(['Montréal']);

    for (const fact of [...record.confirmedPeople, ...record.confirmedLocations]) {
      const source = messages.find((m) => m.id === fact.sourceMessageId)?.text ?? '';
      expect(source).toContain(fact.value);
    }
  });
});

describe('Declines are conversation state, never facts', () => {
  const messages = turns("I don't remember.", 'I really don’t know.');

  it('recognises typographic apostrophes and adverb-first declines', () => {
    expect(isNonAnswerOrDecline("I don't remember.")).toBe(true);
    expect(isNonAnswerOrDecline('I really don’t know.')).toBe(true);
    expect(isNonAnswerOrDecline('No, I honestly can’t recall, sorry.')).toBe(true);
    expect(isNonAnswerOrDecline('Honestly, I don’t remember.')).toBe(true);
  });

  it('never turns a decline into a statement, a fact, a gate item or provenance', () => {
    const record = extractConfirmedMemoryRecord(messages);

    expect(record.directStatements).toHaveLength(0);
    expect(record.uncertainDetails).toHaveLength(0);
    expect(buildFactConfirmationItems(record, messages)).toHaveLength(0);
    expect(collectProvenanceFacts(record, messages)).toHaveLength(0);
  });

  it('still tells the object that the owner declined', () => {
    const state = buildConversationMemoryState(messages);

    expect(state.unresolvedReferences.map((f) => f.value)).toEqual([
      "I don't remember.",
      'I really don’t know.',
    ]);
    expect(state.conversationSummary).toContain('declined to answer twice');
    expect(state.latestUserAnsweredSubstantively).toBe(false);
  });

  it('compiles an empty card that the verifier accepts', () => {
    const record = extractConfirmedMemoryRecord(messages);
    const story = synthesizeGroundedStoryFromRecord(mug, messages, record, 'contextual-simulation');

    expect(story.body).not.toContain('remember');
    expect(story.verification?.passed).toBe(true);
  });
});

describe('Answers that merely start with a decline keep their content', () => {
  it('does not treat an answer with content as a decline', () => {
    expect(isNonAnswerOrDecline("I don't know the name of the shop.")).toBe(false);
    expect(isNonAnswerOrDecline("I don't remember the year, but my sister gave it to me in Dublin.")).toBe(
      false
    );
    expect(isNonAnswerOrDecline("I don't remember, but it was my aunt.")).toBe(false);
  });

  it('still extracts the facts inside such an answer', () => {
    const messages = turns("I don't know the name of the shop, but my aunt bought it in Zürich.");
    const record = extractConfirmedMemoryRecord(messages);

    expect(record.directStatements).toHaveLength(1);
    expect(record.confirmedPeople.map((f) => f.value)).toContain('My aunt');
    expect(record.confirmedLocations.map((f) => f.value)).toContain('Zürich');
  });
});

describe('Corrections clear the superseded value everywhere', () => {
  const messages = turns(
    "Honestly, I don't remember.",
    "I think I got it in Portland, maybe around 2015, but I'm not sure.",
    'Actually, Seattle not Portland. My roommate Jess gave it to me.'
  );

  it('drops the corrected-away value from uncertainDetails and the gate', () => {
    const record = extractConfirmedMemoryRecord(messages);
    const uncertainValues = record.uncertainDetails.map((f) => f.value);

    expect(uncertainValues.some((v) => v.includes('2015'))).toBe(true);
    expect(uncertainValues.some((v) => v.includes('Portland'))).toBe(false);
    expect(uncertainValues.some((v) => v.toLowerCase().includes('remember'))).toBe(false);
    expect(record.confirmedLocations.map((f) => f.value)).toEqual(['Seattle']);

    const gateValues = buildFactConfirmationItems(record, messages).map((item) => item.value);
    expect(gateValues).not.toContain('Portland');
    expect(gateValues.some((v) => v.toLowerCase().includes('remember'))).toBe(false);
    expect(collectProvenanceFacts(record, messages).map((f) => f.value)).not.toContain('Portland');
  });

  it('keeps the corrected value in the card and out of the verifier', () => {
    const record = extractConfirmedMemoryRecord(messages);
    const story = synthesizeGroundedStoryFromRecord(mug, messages, record, 'contextual-simulation');

    expect(story.body).toContain('Seattle');
    expect(story.body).not.toContain('Portland');
    expect(story.verification?.passed).toBe(true);
  });
});
