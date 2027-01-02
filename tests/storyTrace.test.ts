import { describe, expect, it } from 'vitest';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { splitStorySentences } from '../src/services/sentenceSplitter';
import {
  createSentenceTracer,
  rememberTextBeforeEdits,
  traceStory as traceWholeStory,
  type TracedSentence,
} from '../src/services/storyTrace';
import { CONVERSATION_SCENARIOS } from './fixtures/conversationScenarios';
import { ADVERSARIAL_CASES, REVIEW_CASES, type TraceCase } from './fixtures/adversarialTraces';
import { MODEL_STYLE_STORIES } from './fixtures/modelStyleStories';

const traceStory = (story: KeepsakeStory) => traceWholeStory(story).blocks.flatMap((b) => b.sentences);
const sentences = (text: string) => splitStorySentences(text).map((s) => s.text);

function conversation(...turns: string[]): ConversationMessage[] {
  return turns.flatMap((text, i) => [
    { id: `o${i + 1}`, sender: 'object' as const, text: 'Tell me more?', timestamp: '' },
    { id: `u${i + 1}`, sender: 'person' as const, text, timestamp: '' },
  ]);
}

/** A card as an older version saved it: no memory record, no photo details, no traces. */
function oldStory(turns: string[], body = '', overrides: Partial<KeepsakeStory> = {}): KeepsakeStory {
  return {
    id: 's1',
    objectId: 'x',
    objectName: 'Old Camera',
    imageUrl: '',
    title: 'The Old Camera',
    introduction: '',
    body,
    people: [],
    places: [],
    createdAt: '',
    updatedAt: '',
    conversation: conversation(...turns),
    engineMode: 'live-llm',
    ...overrides,
  };
}

const trace = (turns: string[], sentence: string, overrides?: Partial<KeepsakeStory>): TracedSentence =>
  createSentenceTracer(oldStory(turns, '', overrides))(sentence);

const highlighted = (t: TracedSentence) =>
  t.quotes.map((q) => q.parts.filter((p) => p.highlighted).map((p) => p.text));

describe('splitStorySentences', () => {
  it('keeps offsets that point back into the original text', () => {
    const text = 'My dad gave it to me.  He smiled!\nThen we left.';
    const spans = splitStorySentences(text);
    expect(spans.map((s) => s.text)).toEqual(['My dad gave it to me.', 'He smiled!', 'Then we left.']);
    for (const span of spans) expect(text.slice(span.start, span.end)).toBe(span.text);
  });

  it('does not split after abbreviations, initials or numbers', () => {
    expect(sentences('Mr. Ellis gave it to me. It was 7.30 a.m. on a Sunday.')).toEqual([
      'Mr. Ellis gave it to me.',
      'It was 7.30 a.m. on a Sunday.',
    ]);
    expect(sentences('We met J. R. Smith in the U.S. Army. I was nine.')).toEqual([
      'We met J. R. Smith in the U.S. Army.',
      'I was nine.',
    ]);
    expect(sentences('We left at 7 a.m. He drove.')).toEqual(['We left at 7 a.m.', 'He drove.']);
    expect(sentences('So did I. We laughed.')).toEqual(['So did I.', 'We laughed.']);
  });

  it('keeps dialogue with the words that introduce it', () => {
    expect(sentences('“Keep it. You’ll need it,” he said. I did.')).toEqual([
      '“Keep it. You’ll need it,” he said.',
      'I did.',
    ]);
    expect(sentences('He said, "Keep it. Don\'t lose it." Then he left.')).toEqual([
      'He said, "Keep it. Don\'t lose it."',
      'Then he left.',
    ]);
    expect(sentences('"Really?" she asked. "Yes!" I said.')).toEqual(['"Really?" she asked.', '"Yes!" I said.']);
  });

  it('survives an unclosed quotation mark and pauses', () => {
    expect(sentences('He said "keep it. I did. We left.')).toEqual(['He said "keep it.', 'I did.', 'We left.']);
    expect(sentences('I... I think so. Yes.')).toEqual(['I... I think so.', 'Yes.']);
  });
});

describe('traceStory on the three reference conversations', () => {
  const run = async (index: number) => {
    const scenario = CONVERSATION_SCENARIOS[index];
    const engine = new ContextualSimulatedEngine(0);
    const messages = conversation(...scenario.userTurns);
    const { data } = await engine.synthesizeStory({ object: scenario.object, messages });
    return traceStory({ ...data, id: 's', createdAt: '', updatedAt: '' }).map((t) => [
      t.trace.sentence,
      t.reason ?? t.trace.sourceMessageIds.join(','),
    ]);
  };

  // Each link below was checked by reading the conversation.
  it('camera', async () => {
    expect(await run(0)).toMatchInlineSnapshot(`
      [
        [
          "An old film camera.",
          "object-name",
        ],
        [
          "Remembered with my dad and my best friend.",
          "u1,u3",
        ],
        [
          "Tied to California and Big Sur.",
          "u3,u4",
        ],
        [
          "My dad gave this old film camera to me when I graduated from college.",
          "u1",
        ],
        [
          "He said I should start documenting my own adventures.",
          "u2",
        ],
        [
          "I took it on a road trip across California with my best friend.",
          "u3",
        ],
        [
          "We stopped in Big Sur and I took a photo of her laughing on the hood of the car.",
          "u4",
        ],
      ]
    `);
  });
  it('wristwatch', async () => {
    expect(await run(1)).toMatchInlineSnapshot(`
      [
        [
          "A wristwatch.",
          "object-name",
        ],
        [
          "Remembered with my grandfather.",
          "u1",
        ],
        [
          "In 2019.",
          "u1",
        ],
        [
          "It belonged to my grandfather.",
          "u1",
        ],
        [
          "He passed away in 2019.",
          "u1",
        ],
        [
          "He wound it every morning before breakfast, never missed a day.",
          "u2",
        ],
        [
          "I keep it in the top drawer of my desk and wear it on his birthday.",
          "u3",
        ],
      ]
    `);
  });
  it('coffee mug', async () => {
    expect(await run(2)).toMatchInlineSnapshot(`
      [
        [
          "A coffee mug.",
          "object-name",
        ],
        [
          "Remembered with my roommate Jess.",
          "u3",
        ],
        [
          "Tied to Seattle.",
          "u3",
        ],
        [
          "I think I got it in Seattle, maybe around 2015, but I'm not sure.",
          "u2,u3",
        ],
        [
          "My roommate Jess gave it to me.",
          "u3",
        ],
        [
          "It sits by the kettle in my kitchen now.",
          "u4",
        ],
      ]
    `);
  });

  for (const scenario of CONVERSATION_SCENARIOS) {
    describe(`model-style sentences: ${scenario.id}`, () => {
      const tracer = createSentenceTracer(
        oldStory(scenario.userTurns, '', { objectName: scenario.object.name })
      );
      it.each(MODEL_STYLE_STORIES[scenario.id])('$sentence', ({ sentence, expected }) => {
        const result = tracer(sentence);
        const ids = result.trace.sourceMessageIds;
        expect(ids).toEqual(expected === 'none' ? [] : expected.map((n) => `u${n}`));
        expect(result.trace.kind).toBe(expected === 'none' ? 'unsupported' : 'said');
      });
    });
  }
});

describe.each([
  ['cases from the review', REVIEW_CASES],
  ['true sentences with one thing swapped', ADVERSARIAL_CASES],
])('%s', (_name, cases: TraceCase[]) => {
  it.each(cases)('$said -> $sentence', ({ said, sentence, expected }) => {
    const result = trace(said, sentence);
    expect(result.trace.sourceMessageIds).toEqual(expected === 'none' ? [] : expected.map((n) => `u${n}`));
    expect(result.trace.kind).toBe(expected === 'none' ? 'unsupported' : 'said');
  });
});

describe('links to the owner’s words', () => {
  it('quotes the message exactly and highlights the supporting part', () => {
    const turn = 'We stopped in Big Sur and I took a photo of her laughing on the hood of the car.';
    const result = trace([turn], 'We stopped in Big Sur.');
    expect(result.quotes[0].parts.map((p) => p.text).join('')).toBe(turn);
    expect(highlighted(result)).toEqual([['We stopped in Big Sur']]);
  });

  it('draws one sentence from several messages', () => {
    const turns = ['My dad gave you to me when I graduated.', 'I took you on a road trip across California.'];
    const result = trace(turns, 'My dad gave me this camera when I graduated, and I took it on a road trip across California.');
    expect(result.trace.sourceMessageIds).toEqual(['u1', 'u2']);
  });

  it('follows one person through a name and a relationship', () => {
    const turns = ['My grandmother Rose bought you in 1962.', 'Rose stitched your feet at the kitchen table.'];
    const result = trace(turns, 'My grandmother stitched its feet at the kitchen table.');
    expect(result.trace.sourceMessageIds).toEqual(['u1', 'u2']);
    expect(trace([...turns, 'My mom loved you.'], 'My mom stitched its feet at the kitchen table.').trace.kind).toBe('unsupported');
  });

  it('accepts a close paraphrase', () => {
    expect(trace(['My dad gave you to me.'], 'This camera was a gift from my father.').trace.kind).toBe('said');
  });

  it('works on typing without capitals', () => {
    const result = trace(['my dad gave you to me. he bought you in 1998'], 'My dad bought it in 1998.');
    expect(result.trace.sourceMessageIds).toEqual(['u1']);
  });

  it('never uses the object’s own lines as a source', () => {
    const story = oldStory([]);
    story.conversation = [
      { id: 'o1', sender: 'object', text: 'Your dad bought me in Paris.', timestamp: '' },
      { id: 'u1', sender: 'person', text: 'Yes.', timestamp: '' },
    ];
    expect(createSentenceTracer(story)('My dad bought it in Paris.').trace.kind).toBe('unsupported');
  });
});

describe('sentences without a source', () => {
  it('reports invented words, even when most of the sentence matches', () => {
    const result = trace(
      ['We stopped in Big Sur and I took a photo of her laughing on the hood of the car.'],
      'We stopped in Big Sur and I took a photo of her laughing on the hood of the red car.'
    );
    expect(result).toMatchObject({ reason: 'not-found', missingWords: ['red'], quotes: [] });
    expect(result.trace.kind).toBe('unsupported');
  });

  it('does not build a claim from words the owner said about different things', () => {
    const result = trace(
      ['My grandfather kept tools in the shed.', 'We had breakfast in Maine.'],
      'My grandfather had breakfast in the shed.'
    );
    expect(result.trace.kind).toBe('unsupported');
  });

  it('does not join two messages with a relation the owner never stated', () => {
    const result = trace(['My dad gave you to me.', 'I cried at the station.'], 'I cried at the station because my dad gave it to me.');
    expect(result.trace.kind).toBe('unsupported');
  });

  it('treats a single shared word as no evidence', () => {
    expect(trace(['It was a beautiful day.'], 'It was beautiful.').trace.kind).toBe('unsupported');
    expect(trace(['My dad gave you to me.'], 'My dad was there.').trace.kind).toBe('unsupported');
  });

  it('handles an empty conversation and text it cannot read', () => {
    expect(trace([], 'My dad gave it to me.').trace.kind).toBe('unsupported');
    expect(trace(['爸爸送给我的。'], '妈妈送给我的。').trace.kind).toBe('unsupported');
  });

  it('marks a line that is only the object’s name', () => {
    expect(trace(['My dad gave you to me.'], 'An old camera.').reason).toBe('object-name');
  });
});

describe('meaning that word overlap alone would miss', () => {
  it.each([
    ['My dad never gave me this camera.', 'My dad gave me this camera.'],
    ['My dad gave you to my sister.', 'My sister gave it to my dad.'],
    ['I wanted to give you to my sister.', 'I gave it to my sister.'],
    ['He said I should start documenting my adventures.', 'I started documenting my adventures.'],
    ['My mom thought my dad bought you in Maine.', 'My dad bought it in Maine.'],
    ['I never once in all those years wore you to school.', 'I wore it to school.'],
    ['Did my dad buy you in Maine?', 'My dad bought it in Maine.'],
    ['She laughed at the lake.', 'He laughed at the lake.'],
    ['Anna, she haggled the price down.', 'I haggled the price down.'],
    ['My mom said I looked like a criminal.', 'My mom looked like a criminal.'],
    ['My brother tore the lining, I fixed it myself.', 'My brother fixed the lining.'],
    ['After my mom died I found a letter.', 'Before my mom died, I found a letter.'],
    ['I keep you on my desk.', 'I keep it on his desk.'],
    ['I wore you once at school.', 'I wore it every day at school.'],
  ])('"%s" does not support "%s"', (said, sentence) => {
    expect(trace([said], sentence).trace.kind).toBe('unsupported');
  });

  it('accepts a negative statement as itself', () => {
    expect(trace(['My dad never gave me this camera.'], 'My dad never gave me this camera.').trace.kind).toBe('said');
  });

  it('does not guess which man "he" was', () => {
    const turns = ['My dad and my uncle fixed it.', 'He drove to Maine in June.'];
    expect(trace(turns, 'My dad drove to Maine in June.').trace.kind).toBe('unsupported');
  });
});

describe('doubt and corrections', () => {
  const MUG = CONVERSATION_SCENARIOS[2].userTurns;

  it('refuses to back a fact with a doubtful statement', () => {
    expect(trace(['Maybe my dad bought you in 1998.'], 'My dad bought it in 1998.').reason).toBe('uncertain');
  });

  it('shows doubt next to doubt', () => {
    const result = trace(['Maybe my dad bought you in 1998.'], 'Maybe my dad bought it in 1998.');
    expect(result.trace.kind).toBe('said');
    expect(result.quotes[0].isUncertain).toBe(true);
  });

  it('shows the correction together with the statement it corrects', () => {
    const result = trace(MUG, 'I think I got it in Seattle, maybe around 2015, but I’m not sure.');
    expect(result.quotes.map((q) => q.messageId)).toEqual(['u2', 'u3']);
    expect(result.quotes[0].correctedLater).toEqual({ from: 'Portland', to: 'Seattle' });
    expect(result.quotes[1].isCorrection).toBe(true);
    expect(highlighted(result).flat().join(' ')).not.toContain('Portland');
  });

  it('gives the corrected detail no source', () => {
    expect(trace(MUG, 'I got it in Portland.').reason).toBe('corrected');
  });

  it('applies a correction to a person throughout', () => {
    const turns = ['My uncle gave you to me in college.', 'Actually, it was my dad, not my uncle.'];
    expect(trace(turns, 'My dad gave it to me in college.').trace.sourceMessageIds).toEqual(['u1', 'u2']);
    expect(trace(turns, 'My uncle gave it to me in college.').trace.kind).toBe('unsupported');
  });

  it('understands a correction without "actually"', () => {
    const turns = ['I found you in Portland at a flea market.', 'It was Seattle, not Portland.'];
    expect(trace(turns, 'I found it in Portland at a flea market.').trace.kind).toBe('unsupported');
    expect(trace(turns, 'I found it in Seattle at a flea market.').trace.sourceMessageIds).toEqual(['u1', 'u2']);
  });

  it('drops a place the owner took back without naming another', () => {
    const turns = ['I found you in Portland at a flea market.', "It wasn't in Portland."];
    expect(trace(turns, 'I found it in Portland at a flea market.').trace.kind).toBe('unsupported');
  });

  it('keeps doubt inside its own clause', () => {
    for (const turn of [
      'I don’t remember the year, but my sister gave it to me in Dublin.',
      'My sister gave it to me in Dublin, but I don’t remember the year.',
    ]) {
      expect(trace([turn], 'My sister gave it to me in Dublin.').trace.kind).toBe('said');
    }
  });

  it('applies "I’m not sure" to the sentence before it', () => {
    expect(trace(['My sister gave it to me in Dublin. I’m not sure, though.'], 'My sister gave it to me in Dublin.').reason).toBe('uncertain');
  });

  it('finds no source for an invented name', () => {
    expect(trace(['Someone gave you to me.'], 'Margaret gave me this camera.')).toMatchObject({
      reason: 'not-found',
      missingWords: ['Margaret'],
    });
  });
});

describe('edits', () => {
  const turns = ['My dad gave you to me.', 'I took you to Maine in June.'];
  const original = oldStory(turns, 'My dad gave me this camera. I took it to Maine in June.');

  it('marks only the changed sentence and shows it no quote', () => {
    const edited: KeepsakeStory = {
      ...original,
      body: 'My dad gave me this camera in a blizzard. I took it to Maine in June.',
      hasManualEdits: true,
      textBeforeEdits: rememberTextBeforeEdits(original),
    };
    const [first, second] = traceStory(edited);
    expect(first.trace).toMatchObject({ kind: 'edited', sourceMessageIds: [], photoObservationIds: [] });
    expect(first.quotes).toEqual([]);
    expect(second.trace).toMatchObject({ kind: 'said', sourceMessageIds: ['u2'] });
  });

  it('keeps the first text through later edits and ignores a rename of the object', () => {
    const once = { ...original, hasManualEdits: true, textBeforeEdits: rememberTextBeforeEdits(original) };
    const twice = { ...once, body: 'New words.', objectName: 'Dad’s Nikon' };
    expect(rememberTextBeforeEdits(twice)).toEqual(once.textBeforeEdits);
    expect(traceStory({ ...once, objectName: 'Dad’s Nikon' }).map((t) => t.trace.kind)).toEqual(['said', 'said']);
  });

  it('still checks a card that was edited before that text was kept', () => {
    const legacy = { ...original, body: `${original.body} It changed my life.`, hasManualEdits: true };
    expect(traceStory(legacy).map((t) => t.trace.kind)).toEqual(['said', 'said', 'unsupported']);
    expect(rememberTextBeforeEdits(legacy)?.hadEarlierEdits).toBe(true);
  });
});

describe('photo details', () => {
  const photo = (status: 'seen' | 'confirmed' | 'dismissed') => ({
    photoObservations: [{ id: 'p1', detail: 'A cracked leather strap', status }],
  });
  const turns = ['My dad gave you to me.'];

  it.each(['seen', 'confirmed'] as const)('labels a %s detail as coming from the photo', (status) => {
    const result = trace(turns, 'The leather strap is cracked.', photo(status));
    expect(result.trace).toMatchObject({ kind: 'photo', photoObservationIds: ['p1'], sourceMessageIds: [] });
  });

  it('never uses a dismissed detail', () => {
    const result = trace(turns, 'The leather strap is cracked.', photo('dismissed'));
    expect(result.trace).toMatchObject({ kind: 'unsupported', photoObservationIds: [] });
  });

  it('shows both sources when a sentence mixes them', () => {
    const result = trace(turns, 'My dad gave it to me, and the leather strap is cracked.', photo('confirmed'));
    expect(result.trace).toMatchObject({ kind: 'photo', photoObservationIds: ['p1'], sourceMessageIds: ['u1'] });
  });

  it('prefers the owner’s own words when they said it too', () => {
    const result = trace(['The leather strap is cracked.'], 'The leather strap is cracked.', photo('seen'));
    expect(result.trace).toMatchObject({ kind: 'said', sourceMessageIds: ['u1'] });
  });
});

describe('example card lines that name their source', () => {
  const turns = ['My grandmother Rose bought you in 1962. You were a present for my mom.'];

  it('uses the named message when it really holds the words', () => {
    const tracer = createSentenceTracer(oldStory(turns));
    const result = tracer('Grandmother Rose bought the camera in 1962, as a present for Mom.', 'u1');
    expect(result.trace).toMatchObject({ kind: 'said', sourceMessageIds: ['u1'] });
    expect(tracer('Rose sold the camera in 1962.', 'u1').trace.kind).toBe('unsupported');
  });

  it('keeps the old label on a line that cannot be traced', () => {
    const story = oldStory(turns, '', {
      provenanceLines: [
        { label: 'Interview', text: 'Rose bought the camera in 1962.' },
        { label: 'Photo', text: 'A snapshot shows her by the window.' },
      ],
    });
    const { blocks, unsupportedCount } = traceWholeStory(story);
    expect(blocks.map((b) => b.fallbackLabel)).toEqual([undefined, 'Photo']);
    expect(unsupportedCount).toBe(0);
  });
});
