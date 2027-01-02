import { describe, expect, it } from 'vitest';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { closestStatement, listOwnerStatements, rewordStatement } from '../src/services/ownerWords';
import { splitStorySentences } from '../src/services/sentenceSplitter';
import { createSentenceTracer, rememberTextBeforeEdits, traceStory } from '../src/services/storyTrace';
import {
  ADVERSARIAL_CASES,
  HELD_OUT_CASES,
  KNOWN_GAPS,
  PORT_REVIEW_CASES,
  REVIEW_CASES,
  type TraceCase,
} from './fixtures/adversarialTraces';
import { CONVERSATION_SCENARIOS } from './fixtures/conversationScenarios';
import { MODEL_STYLE_STORIES } from './fixtures/modelStyleStories';

const sentences = (text: string) => splitStorySentences(text).map((s) => s.text);

function conversation(...turns: string[]): ConversationMessage[] {
  return turns.flatMap((text, i) => [
    { id: `o${i + 1}`, sender: 'object' as const, text: 'Tell me more?', timestamp: '' },
    { id: `u${i + 1}`, sender: 'person' as const, text, timestamp: '' },
  ]);
}

/** A card as an older version saved it: no memory record, no photo details, no settled statements. */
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

const trace = (turns: string[], sentence: string, overrides?: Partial<KeepsakeStory>) =>
  createSentenceTracer(oldStory(turns, '', overrides))(sentence);
const reasons = (...turns: string[]) => listOwnerStatements(conversation(...turns)).map((s) => s.reasons);
/** Would this sentence get a reason to check it, or no quote at all? */
const isFlagged = (said: string[], sentence: string, objectName = 'Old Camera') => {
  const closest = closestStatement(sentence, listOwnerStatements(conversation(...said)), objectName);
  return !closest || closest.reasons.length > 0;
};
const all = (story: KeepsakeStory) => traceStory(story).blocks.flatMap((b) => b.sentences);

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

describe('listOwnerStatements', () => {
  it('lists every sentence of the owner once, exactly as written, and nothing from the object', () => {
    const turns = ["I don't know.", 'My dad gave you to me.  He smiled!\nWhy?', '...'];
    const list = listOwnerStatements(conversation(...turns));
    expect(list.map((s) => s.text)).toEqual(["I don't know.", 'My dad gave you to me.', 'He smiled!', 'Why?', '...']);
    for (const s of list) expect(turns[Number(s.messageId?.slice(1)) - 1]).toContain(s.text);
  });

  it('keeps the same ids when more answers are added', () => {
    const ids = (...turns: string[]) => listOwnerStatements(conversation(...turns)).map((s) => s.id);
    expect(ids('One. Two.', 'Three.').slice(0, 2)).toEqual(ids('One. Two.'));
  });

  it('marks the statement before a doubt, a "not" or a correction too', () => {
    expect(reasons('Mom bought it in Portland.', "I'm not sure, though.")[0]).toContain('doubt');
    expect(reasons('Mom bought it in Portland.', 'That is not true.')[0]).toContain('negation');
    expect(reasons('I got it in Chicago.', 'It was heavy.', 'Actually, it was Boston.')[0]).toContain('correction');
  });

  it('marks earlier statements with the word that was corrected, however far back', () => {
    const list = reasons('I found it in Portland.', 'It was heavy.', 'It was cheap.', 'It was Seattle, not Portland.');
    expect(list[0]).toContain('correction');
  });

  it('gives a plain statement no reasons', () => {
    expect(reasons('My dad gave you to me.')).toEqual([[]]);
  });

  it('reads a reworded statement by its new wording only', () => {
    const [first] = listOwnerStatements(conversation('I think Mom bought it in Portland.'));
    const reworded = rewordStatement(first, 'Mom bought it in Portland.');
    expect(reworded).toEqual({ ...first, source: 'edited', text: 'Mom bought it in Portland.', reasons: [] });
  });
});

describe('closestStatement', () => {
  const closest = (said: string, sentence: string) =>
    closestStatement(sentence, listOwnerStatements(conversation(said)), 'Old Camera');
  const marked = (said: string, sentence: string) => {
    const found = closest(said, sentence);
    return found?.highlights.map(({ start, end }) => found.statement.text.slice(start, end));
  };

  it('treats only articles, the object and "sit/sits" as free', () => {
    expect(closest('You sit on the wooden shelf.', 'The old camera sits on a wooden shelf.')?.reasons).toEqual([]);
    expect(closest('My dad gave you to me.', 'My dad gave it to me.')?.reasons).toEqual([]);
    expect(closest('My dad gave you to me.', 'My father gave it to me.')?.reasons).toContain('new-words');
    expect(closest('I wore it every winter.', 'I wear it every winter.')?.reasons).toContain('new-words');
    expect(closest('I carried two bags to the car.', 'I carried one bags to the car.')?.newWords).toEqual(['one']);
  });

  it('says when words moved, were left out, or come from two statements', () => {
    expect(closest('I moved from Portland to Seattle.', 'I moved from Seattle to Portland.')?.reasons).toContain('reordered');
    expect(closest("My dad's brother wore it.", 'My dad wore it.')?.reasons).toContain('new-words');
    expect(closest('I bought the camera bag.', 'I bought the camera.')?.reasons).toContain('reordered');
    const list = listOwnerStatements(conversation('Mom bought it in Maine.', 'I keep it upstairs.'));
    expect(closestStatement('Mom bought it in Maine and I keep it upstairs.', list, 'Camera')?.reasons).toContain('several-quotes');
  });

  it('returns the whole statement, with the "never" that changes it', () => {
    const found = closest('I looked everywhere. I never said I lost it.', 'I lost it.');
    expect(found?.statement.text).toBe('I never said I lost it.');
    expect(found?.reasons).toContain('negation');
  });

  it('highlights the part that was used', () => {
    expect(marked('My dad gave you to me when I graduated.', 'My dad gave it to me.')).toEqual(['My dad gave you to me']);
  });

  it('returns nothing when too little is shared', () => {
    expect(closest('My dad gave you to me.', 'It changed the way I see the world.')).toBeNull();
    expect(closest('爸爸送给我的。', '妈妈送给我的。')).toBeNull();
    expect(closestStatement('My dad gave it to me.', [], 'Camera')).toBeNull();
  });
});

describe('a false or doubtful sentence always gets a reason, or no quote', () => {
  const styled: TraceCase[] = CONVERSATION_SCENARIOS.flatMap((scenario) =>
    MODEL_STYLE_STORIES[scenario.id].map((s) => ({ ...s, said: scenario.userTurns }))
  );
  const falseOnes = (cases: TraceCase[]) => cases.filter((c) => c.expected === 'none');
  describe.each([
    ['review of the first version', REVIEW_CASES],
    ['review of the withdrawn stricter checks', PORT_REVIEW_CASES],
    ['true sentences with one thing swapped', falseOnes(ADVERSARIAL_CASES)],
    ['model-style sentences', falseOnes(styled)],
    ['written to get past the finished checks', HELD_OUT_CASES],
  ])('%s', (_name, cases) => {
    it.each(cases)('$said -> $sentence', ({ said, sentence }) => {
      expect(isFlagged(said, sentence)).toBe(true);
    });
  });
});

it.each(KNOWN_GAPS)('known gap: $said -> $sentence gets no reason', ({ said, sentence }) => {
  expect(isFlagged(said, sentence)).toBe(false);
});

it.each(CONVERSATION_SCENARIOS)('the simulated story adds no words of its own: $id', async ({ object, userTurns }) => {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}'\u2019]+/gu) ?? [];
  const { data } = await new ContextualSimulatedEngine(0).synthesizeStory({ object, messages: conversation(...userTurns) });
  // The object may be named instead of called "you".
  const allowed = new Set([...userTurns.flatMap(words), ...words(object.name), 'this', 'it']);
  expect(words(`${data.introduction} ${data.body}`).filter((word) => !allowed.has(word))).toEqual([]);
});

it('truthful sentences that get a reason too: why the card shows no mark', async () => {
  const local: boolean[] = [];
  const modelStyle: boolean[] = [];
  for (const scenario of CONVERSATION_SCENARIOS) {
    const messages = conversation(...scenario.userTurns);
    const { data } = await new ContextualSimulatedEngine(0).synthesizeStory({ object: scenario.object, messages });
    const written = all({ ...data, id: 's', createdAt: '', updatedAt: '' }).filter((s) => !s.isObjectName);
    local.push(...written.map((s) => isFlagged(scenario.userTurns, s.trace.sentence, scenario.object.name)));
    const truthful = MODEL_STYLE_STORIES[scenario.id].filter((s) => s.expected !== 'none');
    modelStyle.push(...truthful.map((s) => isFlagged(scenario.userTurns, s.sentence, scenario.object.name)));
  }
  const count = (flags: boolean[]) => `${flags.filter(Boolean).length} of ${flags.length}`;
  expect([count(local), count(modelStyle)]).toEqual(['5 of 11', '15 of 17']);
});

describe('cards', () => {
  const turns = ['My dad gave you to me.', 'I took you to Maine in June.'];
  const original = oldStory(turns, 'My dad gave me this camera. I took it to Maine in June.');
  const edit = (body: string, story = original): KeepsakeStory => ({
    ...story,
    body,
    hasManualEdits: true,
    textBeforeEdits: rememberTextBeforeEdits(story),
  });
  const kinds = (story: KeepsakeStory) => all(story).map((s) => s.trace.kind);

  it('marks only the changed sentence as edited, without a quote', () => {
    const [first, second] = all(edit('My dad gave me this camera in a blizzard. I took it to Maine in June.'));
    expect(first).toMatchObject({ trace: { kind: 'edited', sourceMessageIds: [] }, closest: null });
    expect(second.trace).toMatchObject({ kind: 'said', sourceMessageIds: ['u2'] });
  });

  it('marks repeated and moved sentences as edited', () => {
    const story = oldStory(['Mom bought it. Dad sold it.'], 'Mom bought it. Dad sold it.');
    expect(kinds(edit('Mom bought it. Mom bought it.', story))).toEqual(['said', 'edited']);
    expect(kinds(edit('Dad sold it. Mom bought it.', story)).filter((k) => k === 'edited')).toHaveLength(1);
  });

  it('keeps the quote of an unchanged sentence after a changed one', () => {
    const story = oldStory(['Rose bought it. She took it to school. Mom sold it.'], 'Rose bought it. She took it to school.');
    const [first, second] = all(edit('Mom sold it. She took it to school.', story));
    expect(first.trace.kind).toBe('edited');
    expect(second.closest?.statement.text).toBe('She took it to school.');
  });

  it('survives an old card without a body, also after its first edit', () => {
    const bare = { ...original, body: undefined, conversation: undefined } as unknown as KeepsakeStory;
    expect(traceStory(bare)).toMatchObject({ blocks: [], hasConversation: false });
    expect(kinds(edit('Mom bought it.', bare))).toEqual(['edited']);
  });

  it('keeps the first text through later edits and a rename of the object', () => {
    const once = edit(original.body);
    expect(rememberTextBeforeEdits({ ...once, body: 'New words.' })).toEqual(once.textBeforeEdits);
    expect(kinds({ ...once, objectName: 'Dad’s Nikon' })).toEqual(['said', 'said']);
  });

  it('knows when earlier edits cannot be told apart', () => {
    const legacy = { ...original, hasManualEdits: true };
    expect(traceStory(legacy).hasUnknownEdits).toBe(true);
    expect(traceStory(edit(original.body, legacy)).hasUnknownEdits).toBe(true);
    expect(traceStory(edit(original.body)).hasUnknownEdits).toBe(false);
  });

  it('quotes the settled statements when the story has them, never a left-out one', () => {
    const [kept, leftOut] = listOwnerStatements(conversation(...turns));
    const story = { ...original, ownerStatements: [rewordStatement(kept, 'My dad gave you to me in 1998.')] };
    const [first, second] = all(story);
    expect(first.closest?.statement).toMatchObject({ source: 'edited', text: 'My dad gave you to me in 1998.' });
    expect(second.closest?.statement.id).not.toBe(leftOut.id);
  });

  it('compares an example line only with the message it names', () => {
    const story = oldStory(['Rose bought you in 1962.', 'Mom bought you.'], '', {
      provenanceLines: [{ label: 'Interview', text: 'Rose bought the camera in 1962.', sourceMessageId: 'u2' }],
    });
    expect(all(story)[0].trace.sourceMessageIds).not.toContain('u1');
  });
});

describe('photo details', () => {
  const photo = (detail: string, status: 'seen' | 'confirmed' | 'dismissed') => ({
    photoObservations: [{ id: 'p1', detail, status }],
  });
  const turns = ['My dad gave you to me.'];

  it.each(['seen', 'confirmed'] as const)('labels a %s detail as coming from the photo', (status) => {
    const result = trace(turns, 'The strap is cracked.', photo('The strap is cracked', status));
    expect(result).toMatchObject({ trace: { kind: 'photo', photoObservationIds: ['p1'], sourceMessageIds: [] } });
  });

  it('shows the whole detail, so a wrong combination can be seen', () => {
    const result = trace([], 'The red strap is cracked.', photo('A cracked buckle and a red strap', 'seen'));
    expect(result).toMatchObject({ trace: { kind: 'photo' }, closest: { statement: { text: 'A cracked buckle and a red strap' } } });
  });

  it('never uses a dismissed detail', () => {
    const result = trace(turns, 'The strap is cracked.', photo('The strap is cracked', 'dismissed'));
    expect(result).toMatchObject({ trace: { kind: 'unsupported', photoObservationIds: [] }, closest: null });
  });

  it('shows the owner’s words when they said it too', () => {
    const result = trace(['The strap is cracked.'], 'The strap is cracked.', photo('The strap is cracked', 'seen'));
    expect(result.trace).toMatchObject({ kind: 'said', sourceMessageIds: ['u1'] });
  });
});

it('handles a long conversation quickly', () => {
  const turns = Array.from({ length: 40 }, (_, i) =>
    `My dad took you to place number ${i} in 19${10 + i}. He said it was cold, and I don't remember why we went there with my aunt Rose. ${CONVERSATION_SCENARIOS[i % 3].userTurns[i % 3]}`
  );
  const story = oldStory(turns, turns.join('\n\n').replace(/you/g, 'it'));
  const start = performance.now();
  const { blocks } = traceStory(story);
  const elapsed = performance.now() - start;
  console.info(`traced ${blocks.flatMap((b) => b.sentences).length} sentences against 40 messages in ${Math.round(elapsed)} ms`);
  expect(elapsed).toBeLessThan(2000);
});
