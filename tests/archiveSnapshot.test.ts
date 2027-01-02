import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  buildSnapshot,
  hasOnlyKeptSentences,
  rejoinInterview,
} from '../src/services/archiveSnapshot';
import {
  chooseForSentence,
  listReviewSentences,
  settleStatements,
  writeReviewedStory,
} from '../src/services/beforeWeWrite';
import { asReplacementFor, restoreStory } from '../src/services/familyArchive';
import type { ConversationMessage, KeepsakeStory, OwnerChoice } from '../src/types/keepsake';

const msg = (id: string, sender: 'person' | 'object', text: string): ConversationMessage => ({
  id,
  sender,
  text,
  timestamp: '2027-01-01T10:00:00.000Z',
});

// "zeppelin" appears only in what the owner leaves out, and in replies that repeat it.
const MESSAGES = [
  msg('o1', 'object', 'Who carried me first?'),
  msg('u1', 'person', 'My dad bought you in Chicago. He hid a zeppelin ticket in the case. It rained all day.'),
  msg('o2', 'object', 'A zeppelin ticket! Where did he take me?'),
  msg('u2', 'person', 'We drove along the coast every summer'),
];
const NOTE = 'A scratched camera. It smells of zeppelin oil.';
const WORDS = { messages: MESSAGES, note: NOTE };

function choose(choices: OwnerChoice[], part: string, action: OwnerChoice['action'], wording?: string): OwnerChoice[] {
  return listReviewSentences(WORDS, choices)
    .filter((s) => s.statement.text.includes(part))
    .reduce((all, s) => chooseForSentence(WORDS, all, s.statement, action, wording), choices);
}

function storyWith(choices: OwnerChoice[], rest: Partial<KeepsakeStory> = {}): KeepsakeStory {
  return {
    id: 'story-1',
    objectId: 'custom-1',
    objectName: 'Old camera',
    imageUrl: 'data:image/jpeg;base64,AAAA',
    title: 'The camera from Chicago',
    introduction: 'An old camera.',
    body: 'Dad bought it in Chicago.\n\nWe drove along the coast every summer.',
    people: ['Dad'],
    places: ['Chicago'],
    createdAt: '2027-01-01T10:00:00.000Z',
    updatedAt: '2027-01-01T11:00:00.000Z',
    conversation: MESSAGES,
    ownerNote: NOTE,
    engineMode: 'contextual-simulation',
    ownerStatements: settleStatements(WORDS, choices),
    ownerChoices: choices,
    ...rest,
  };
}

const LEFT_OUT = choose([], 'zeppelin', 'leave-out');
const textOf = (value: unknown) => JSON.stringify(value).toLowerCase();

describe('sentences the owner left out', () => {
  it('are really in the browser copy this starts from', () => {
    expect(LEFT_OUT.filter((c) => c.action === 'leave-out')).toHaveLength(2);
    expect(textOf(storyWith(LEFT_OUT)).split('zeppelin').length - 1).toBeGreaterThanOrEqual(5);
  });

  it('never reach the archive, whichever field holds them', () => {
    const story = {
      ...storyWith(LEFT_OUT, {
        memoryRecord: { confirmedEvents: [{ value: 'zeppelin', sourceMessageId: 'u1' }] },
        verification: { passed: false, issues: [{ value: 'zeppelin' }] },
        provenanceLines: [{ label: 'Interview', text: 'A zeppelin ticket.' }],
        textBeforeEdits: {
          objectName: 'Zeppelin camera',
          introduction: 'An old camera.',
          body: 'Dad bought it in Chicago. He hid a zeppelin ticket.',
        },
        photoObservations: [{ id: 'p1', detail: 'A zeppelin on the strap', status: 'dismissed' }],
      } as unknown as Partial<KeepsakeStory>),
      someFieldAddedLater: 'zeppelin',
    };
    const snapshot = buildSnapshot(story);
    expect(textOf(snapshot)).not.toContain('zeppelin');
    expect(snapshot.textBeforeEdits?.body).toBe('Dad bought it in Chicago.');
  });

  it('stay out of a story written and written again the way the app does it', async () => {
    const write = async (choices: OwnerChoice[], previousStory: KeepsakeStory | null) => {
      const { data } = await writeReviewedStory(new ResilientStoryEngine({ simulatorDelayMs: 0 }), {
        object: { ...SAMPLE_OBJECTS[0], userDescription: NOTE },
        messages: MESSAGES,
        choices,
        previousStory,
      });
      return { ...data, id: 'story-1', createdAt: '2027-01-01T10:00:00.000Z', updatedAt: '2027-01-01T11:00:00.000Z' };
    };
    const first = await write([], null);
    expect(textOf(buildSnapshot(first))).toContain('zeppelin');
    const second = await write(LEFT_OUT, first);
    expect(textOf(second)).toContain('zeppelin');
    expect(textOf(buildSnapshot(second))).not.toContain('zeppelin');
    // What relatives see is sent apart from the snapshot.
    const card = [second.title, second.introduction, second.body, second.people, second.places, second.objectName];
    expect(textOf(card)).not.toContain('zeppelin');
  });

  it('stay out when only the choices were saved, not their result', () => {
    expect(textOf(buildSnapshot(storyWith(LEFT_OUT, { ownerStatements: undefined })))).not.toContain('zeppelin');
  });

  it('go from the archive copy when the owner leaves them out later', () => {
    expect(textOf(buildSnapshot(storyWith([])))).toContain('zeppelin');
    expect(textOf(buildSnapshot(storyWith(LEFT_OUT)))).not.toContain('zeppelin');
  });

  it('leaves nothing to copy when the owner left everything out', () => {
    const all = listReviewSentences(WORDS, []).reduce<OwnerChoice[]>(
      (choices, s) => chooseForSentence(WORDS, choices, s.statement, 'leave-out'),
      []
    );
    const snapshot = buildSnapshot(storyWith(all));
    expect(snapshot.conversation).toEqual([]);
    expect(snapshot.ownerStatements).toEqual([]);
    expect(snapshot.ownerNote).toBeUndefined();
  });
});

describe('what the archive does keep', () => {
  const reworded = choose(LEFT_OUT, 'It rained', 'edit', 'It rained a little. Then the sun came out.');
  const snapshot = buildSnapshot(storyWith(reworded));

  it('has no replies from the object, only the kept and reworded sentences', () => {
    expect(snapshot.conversation?.map((m) => [m.id, m.sender, m.text])).toEqual([
      ['u1', 'person', 'My dad bought you in Chicago. It rained a little. Then the sun came out.'],
      ['u2', 'person', 'We drove along the coast every summer'],
    ]);
    expect(snapshot.ownerNote).toBe('A scratched camera.');
    expect(textOf(snapshot)).not.toContain('it rained all day');
  });

  it('marks which were reworded, also if the story is written again on another device', () => {
    const marks = (statements: KeepsakeStory['ownerStatements']) => statements?.map((s) => [s.source, s.text]);
    const expected = [
      ['note', 'A scratched camera.'],
      ['message', 'My dad bought you in Chicago.'],
      ['edited', 'It rained a little.'],
      ['edited', 'Then the sun came out.'],
      ['message', 'We drove along the coast every summer'],
    ];
    expect(marks(snapshot.ownerStatements)).toEqual(expected);

    const back = restoreStory(snapshot, 'story-1', null);
    const words = { messages: back.conversation, note: back.ownerNote };
    expect(marks(settleStatements(words, back.ownerChoices ?? []))).toEqual(expected);
    for (const sentence of listReviewSentences(words, back.ownerChoices ?? [], back)) {
      expect(sentence.isNew).toBe(false);
      expect(sentence.reason ?? '').not.toMatch(/changed/);
    }
  });

  it('treats an answer like "Yes." as left out until the owner keeps it, here and on another device', () => {
    const messages = [...MESSAGES, msg('o3', 'object', 'Was the zeppelin real?'), msg('u3', 'person', 'Yes.')];
    const words = { messages, note: NOTE };
    const settled = (choices: OwnerChoice[]) =>
      storyWith(choices, { conversation: messages, ownerStatements: settleStatements(words, choices) });
    const untouched = buildSnapshot(settled(LEFT_OUT));
    expect(untouched.conversation?.map((m) => m.id)).toEqual(['u1', 'u2']);

    const yes = listReviewSentences(words, []).find((s) => s.statement.text === 'Yes.')!;
    const kept = buildSnapshot(settled(chooseForSentence(words, LEFT_OUT, yes.statement, 'keep')));
    expect(kept.conversation?.map((m) => m.id)).toEqual(['u1', 'u2', 'u3']);
    expect(textOf(kept)).not.toContain('zeppelin');
    const back = restoreStory(kept, 'story-1', null);
    const again = settleStatements({ messages: back.conversation, note: back.ownerNote }, back.ownerChoices ?? []);
    expect(again.map((s) => s.text)).toContain('Yes.');
  });

  it('gives the same copy when a card from another device is archived again', () => {
    const back = restoreStory(snapshot, 'story-1', null);
    expect(buildSnapshot(back)).toEqual(snapshot);
  });

  it('copies an older story, written without choices, as it is', () => {
    const older = storyWith([], { ownerStatements: undefined, ownerChoices: undefined, ownerNote: undefined });
    expect(buildSnapshot(older).conversation).toEqual(MESSAGES);
  });
});

describe('a card that comes back from the archive', () => {
  it('is recognized, so the page can say where the whole interview is', () => {
    const back = restoreStory(buildSnapshot(storyWith(LEFT_OUT)), 'story-1', null);
    expect(hasOnlyKeptSentences(back)).toBe(true);
    expect(hasOnlyKeptSentences(storyWith(LEFT_OUT))).toBe(false);
    expect(hasOnlyKeptSentences(storyWith([], { ownerStatements: undefined, ownerChoices: undefined }))).toBe(false);
  });

  it('does not cost the browser its interview when it replaces the older card', () => {
    const here = storyWith([]);
    const elsewhere = storyWith(choose(LEFT_OUT, 'It rained', 'edit', 'It rained a little.'), { body: 'Written later.' });
    const back = restoreStory(buildSnapshot(elsewhere), 'story-1', null);
    const replaced = asReplacementFor(here, back);

    expect(replaced.body).toBe('Written later.');
    expect(replaced.conversation).toEqual(MESSAGES);
    expect(replaced.ownerNote).toBe(NOTE);
    // What the other device left out is left out here too, and can be chosen again.
    const settled = settleStatements(WORDS, replaced.ownerChoices ?? []);
    expect(settled.map((s) => [s.id, s.source, s.text])).toEqual(elsewhere.ownerStatements?.map((s) => [s.id, s.source, s.text]));
    expect(replaced.ownerStatements?.map((s) => s.text)).toEqual(settled.map((s) => s.text));
    expect(textOf(buildSnapshot(replaced))).not.toContain('zeppelin');
  });

  it('brings along answers given on the other device', () => {
    const more = [...MESSAGES, msg('o3', 'object', 'And now?'), msg('u3', 'person', 'You sit on my desk.')];
    const elsewhere = storyWith([], {
      conversation: more,
      ownerStatements: settleStatements({ messages: more, note: NOTE }, []),
    });
    const replaced = asReplacementFor(storyWith([]), restoreStory(buildSnapshot(elsewhere), 'story-1', null));
    expect(replaced.conversation.map((m) => m.id)).toEqual(['o1', 'u1', 'o2', 'u2', 'u3']);
    expect(replaced.ownerStatements).toEqual(elsewhere.ownerStatements);
  });

  it('puts a rewording that became two sentences back on the one it came from', () => {
    const elsewhere = storyWith(choose(LEFT_OUT, 'It rained', 'edit', 'It rained a little. Then the sun came out.'));
    const replaced = asReplacementFor(storyWith([]), restoreStory(buildSnapshot(elsewhere), 'story-1', null));
    expect(replaced.ownerChoices?.map((c) => [c.original, c.action, c.edited])).toEqual([
      ['It smells of zeppelin oil.', 'leave-out', undefined],
      ['He hid a zeppelin ticket in the case.', 'leave-out', undefined],
      ['It rained all day.', 'edit', 'It rained a little. Then the sun came out.'],
    ]);
  });

  it('never drops a rewording that shares no word with the original', () => {
    const elsewhere = storyWith(choose([], 'It rained', 'edit', 'The sun shone.'));
    const replaced = asReplacementFor(storyWith([]), restoreStory(buildSnapshot(elsewhere), 'story-1', null));
    expect(replaced.ownerStatements?.map((x) => x.text)).toEqual(elsewhere.ownerStatements?.map((x) => x.text));
  });

  it('keeps the archive version as it is when this browser has no interview either', () => {
    const back = restoreStory(buildSnapshot(storyWith(LEFT_OUT)), 'story-1', null);
    expect(rejoinInterview(back, back)).toBe(back);
  });
});

describe('the AI', () => {
  it('is out of reach of the code that handles relatives\u2019 words', () => {
    const files = [
      'services/familyArchive', 'services/exampleFamily', 'services/familyRoute', 'services/storyLines',
      'components/FamilyArchivePage', 'components/FamilyStoryView', 'components/FamilyAuthForm',
    ];
    for (const file of files) {
      const path = `src/${file}.ts${file.startsWith('components') ? 'x' : ''}`;
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/\/(aiEngine|aiService|cloudSync)'|KEEPSAKE_API_BASE_URL/);
    }
  });
});
