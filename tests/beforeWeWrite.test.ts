import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createLambdaHandler } from '../backend/src/handler';
import type { StoredStoryItem } from '../backend/src/storage';
import { BeforeWeWritePage } from '../src/components/BeforeWeWritePage';
import { StoryCardPage } from '../src/components/StoryCardPage';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from '../src/data/exampleStory';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import {
  chooseForSentence,
  listReviewSentences,
  messagesForStory,
  roomForEdit,
  interviewKey,
  settleStatements,
  takeStoryChoices,
  wordsForReply,
  writeReviewedStory,
} from '../src/services/beforeWeWrite';
import type { ConversationMessage, KeepsakeStory, OwnerChoice } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const msg = (id: string, sender: 'person' | 'object', text: string): ConversationMessage => ({
  id,
  sender,
  text,
  timestamp: '2027-01-01T00:00:00.000Z',
});

const CAMERA = SAMPLE_OBJECTS[0];
const MESSAGES = [
  msg('o1', 'object', 'Who carried me first?'),
  msg('u1', 'person', 'My dad bought you in Chicago. He hid a zeppelin ticket in the case.'),
  msg('o2', 'object', 'A zeppelin ticket! Where did he take me?'),
  msg('u2', 'person', 'We drove along the coast every summer.'),
];

/** Chooses for the one sentence that contains `part`. */
function choose(
  choices: OwnerChoice[],
  part: string,
  action: OwnerChoice['action'] | undefined,
  wording?: string,
  messages = MESSAGES
): OwnerChoice[] {
  const found = listReviewSentences({ messages }, choices).filter((s) => s.statement.text.includes(part));
  expect(found).toHaveLength(1);
  return chooseForSentence({ messages }, choices, found[0].statement, action, wording);
}

const textsOf = (messages: ConversationMessage[], choices: OwnerChoice[]) =>
  settleStatements({ messages }, choices).map((s) => s.text);

/** Everything on a story except the two private records of the conversation itself. */
function storyWithoutTranscript(story: Partial<KeepsakeStory>): string {
  const { conversation: _transcript, ownerChoices: _choices, ...rest } = story;
  return JSON.stringify(rest).toLowerCase();
}

const write = (engine: ResilientStoryEngine, choices: OwnerChoice[], previousStory: KeepsakeStory | null = null) =>
  writeReviewedStory(engine, { object: CAMERA, messages: MESSAGES, choices, previousStory });

const asSaved = (data: Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>): KeepsakeStory => ({
  ...data,
  id: 'story-1',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
});

const save = async (story: unknown) => {
  const items: StoredStoryItem[] = [];
  const handler = createLambdaHandler({
    enableRateLimit: false,
    getStorage: async () => ({
      stories: {
        putStory: async (item) => void items.push(item),
        listStories: async () => items,
        deleteStory: async () => {},
      },
      photos: {
        createUploadUrl: async () => ({ uploadUrl: '', objectKey: '', expiresInSeconds: 0 }),
        createReadUrl: async () => '',
      },
    }),
  });
  const res = await handler({
    requestContext: { http: { method: 'POST', path: '/stories/save' } },
    body: JSON.stringify({ clientId: 'client-1234567890-abcdef', story }),
  });
  return { status: res.statusCode, stored: items[0]?.story };
};

const renderCard = (story: KeepsakeStory) =>
  renderToStaticMarkup(
    createElement(StoryCardPage, {
      story,
      isSavedInCollection: true,
      onUpdateStory: () => {},
      onSaveToCollection: () => {},
      onDeleteFromCollection: () => {},
      onReturnToConversation: () => {},
      onGoToCollection: () => {},
    })
  );

const SCREEN_PROPS = {
  object: CAMERA,
  previousStory: null,
  isWriting: false,
  notice: null,
  onChangeChoices: () => {},
  onWriteStory: () => {},
  onBack: () => {},
};

describe('Before we write: what the story step receives', () => {
  it('never lets a left-out sentence reach the simulated story', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const before = await write(engine, []);
    expect(storyWithoutTranscript(before.data)).toContain('zeppelin');

    const after = await write(engine, choose([], 'zeppelin', 'leave-out'), asSaved(before.data));
    expect(storyWithoutTranscript(after.data)).not.toContain('zeppelin');
    expect(after.data.body).toContain('Chicago');
    expect(after.data.memoryRecord).toBeDefined();
    expect(after.data.conversation).toEqual(MESSAGES);
  });

  it('never sends a left-out sentence or the object\u2019s replies to the backend', async () => {
    const requests: Array<{ path: string; body: string }> = [];
    const engine = new ResilientStoryEngine({
      disclosedService: GEMINI,
      apiBaseUrl: 'https://api.test',
      simulatorDelayMs: 0,
      fetchImpl: (async (url: string, init: RequestInit) => {
        const path = url.replace('https://api.test', '');
        requests.push({ path, body: String(init.body) });
        return new Response(
          JSON.stringify({ title: 'The Old Camera', body: 'We drove along the coast every summer.' })
        );
      }) as unknown as typeof fetch,
    });

    const result = await write(engine, choose([], 'zeppelin', 'leave-out'));
    expect(result.activeMode).toBe('live-llm');
    expect(requests.map((r) => r.path)).toEqual(['/story/synthesize']);
    for (const { body } of requests) expect(body.toLowerCase()).not.toContain('zeppelin');
    expect(JSON.parse(requests[0].body).messages.map((m: ConversationMessage) => m.sender)).toEqual(['person', 'person']);
    expect(storyWithoutTranscript(result.data)).not.toContain('zeppelin');
  });

  it('keeps a left-out sentence out of the local story used after a failed request', async () => {
    const engine = new ResilientStoryEngine({
      disclosedService: GEMINI,
      apiBaseUrl: 'https://api.test',
      simulatorDelayMs: 0,
      fetchImpl: (async () => new Response('{}', { status: 502 })) as unknown as typeof fetch,
    });
    const result = await write(engine, choose([], 'zeppelin', 'leave-out'));
    expect(result.activeMode).toBe('fallback-simulation');
    expect(storyWithoutTranscript(result.data)).not.toContain('zeppelin');
  });

  it('carries nothing over from a card the owner had edited by hand', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const first = asSaved((await write(engine, [])).data);
    const edited: KeepsakeStory = {
      ...first,
      body: 'My own zeppelin version.',
      hasManualEdits: true,
      textBeforeEdits: { objectName: first.objectName, introduction: first.introduction, body: first.body },
    };
    const { data } = await write(engine, choose([], 'zeppelin', 'leave-out'), edited);
    expect(data.hasManualEdits).toBe(false);
    expect(storyWithoutTranscript(data)).not.toContain('zeppelin');
  });

  it('obeys the latest choice, in both directions', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const out = choose([], 'zeppelin', 'leave-out');
    const backIn = choose(out, 'zeppelin', 'keep');
    expect(storyWithoutTranscript((await write(engine, backIn)).data)).toContain('zeppelin');
    const outAgain = choose(backIn, 'zeppelin', 'leave-out');
    expect(outAgain).toHaveLength(1);
    expect(storyWithoutTranscript((await write(engine, outAgain)).data)).not.toContain('zeppelin');
  });

  it('uses the edited wording everywhere and leaves the transcript alone', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const choices = choose([], 'zeppelin', 'edit', ' He hid a train ticket in the case. ');
    const { data } = await write(engine, choices);

    expect(storyWithoutTranscript(data)).not.toContain('zeppelin');
    expect(data.body).toContain('train ticket');
    expect(data.conversation).toEqual(MESSAGES);
    expect(data.ownerStatements?.[1]).toMatchObject({
      id: 'u1:1',
      messageId: 'u1',
      source: 'edited',
      text: 'He hid a train ticket in the case.',
    });
  });

  it('sends an untouched answer exactly as it was typed', () => {
    const typed = [msg('u1', 'person', 'No full stop here\nand a second line')];
    expect(messagesForStory({ messages: typed }, settleStatements({ messages: typed }, []))).toEqual(typed);
  });

  it('does not run sentences together when one in between is left out', () => {
    const typed = [msg('u1', 'person', 'It was my dad\u2019s\nHe lived in Reno\nWe kept it')];
    const choices = choose([], 'Reno', 'leave-out', undefined, typed);
    expect(messagesForStory({ messages: typed }, settleStatements({ messages: typed }, choices))[0].text).toBe('It was my dad\u2019s\nWe kept it');
  });
});

describe('Before we write: answers like "Yes."', () => {
  const SHORT = [
    msg('u1', 'person', 'My dad bought you in Chicago.'),
    msg('u2', 'person', 'Yes.'),
    msg('u3', 'person', "No, I don't know. Thanks!"),
  ];
  const CAMERA_WORDS = 'My dad bought you in Chicago.';
  const actionsOf = (messages: ConversationMessage[], choices: OwnerChoice[] = [], previous?: KeepsakeStory) =>
    listReviewSentences({ messages }, choices, previous).map((s) => s.action);
  const writeShort = (choices: OwnerChoice[], previousStory: KeepsakeStory | null = null) =>
    writeReviewedStory(new ResilientStoryEngine({ simulatorDelayMs: 0 }), { object: CAMERA, messages: SHORT, choices, previousStory });
  const screen = (messages: ConversationMessage[], choices: OwnerChoice[] = []) =>
    renderToStaticMarkup(createElement(BeforeWeWritePage, { ...SCREEN_PROPS, messages, choices }));

  it.each(['Yes.', 'no', 'Thanks.', 'That is all.', 'That’s it, thanks.', "I don't know.", 'Nothing really.', 'Ok. Done.', 'I’m not sure, though.'])(
    'starts left out: %s',
    (text) => expect(new Set(actionsOf([msg('u1', 'person', text)]))).toEqual(new Set(['leave-out']))
  );

  it.each(['In 1984.', 'Mom.', 'Yes, Mom.', 'A gift.', 'No, my sister.', 'Coffee.', "Mom bought it. I don't know when.", "I don't know his name.", 'Thanks to my uncle.', 'Nothing fancy.'])(
    'stays in: %s',
    (text) => expect(actionsOf([msg('u1', 'person', text)])).not.toContain('leave-out')
  );

  it('stays off the card, and the choice is saved with it', async () => {
    const { data } = await writeShort([]);
    expect(data.body).toBe('My dad bought this old camera in Chicago.');
    expect(data.ownerChoices?.map((c) => c.action)).toEqual(['leave-out', 'leave-out', 'leave-out']);
    const reopened = listReviewSentences({ messages: SHORT }, data.ownerChoices!, asSaved(data));
    expect(reopened.map((s) => [s.action, s.isNew])).toEqual([[undefined, false], ['leave-out', false], ['leave-out', false], ['leave-out', false]]);
  });

  it('comes back when the owner keeps it, also after more answers', async () => {
    const kept = choose([], 'Yes.', 'keep', undefined, SHORT);
    const later = [...SHORT, msg('u4', 'person', 'It hangs by the door.'), msg('u5', 'person', 'Ok')];
    expect(actionsOf(later, kept)).toEqual([undefined, 'keep', 'leave-out', 'leave-out', undefined, 'leave-out']);
    const { data } = await writeShort(kept);
    expect(data.body).toContain('Yes.');
    expect(actionsOf(later, data.ownerChoices, asSaved(data))[1]).toBe('keep');
  });

  it('changes nothing for a card that already used the answer', async () => {
    const { data } = await writeShort([]);
    // As saved before short answers started as left out.
    const old = asSaved({ ...data, ownerChoices: [], ownerStatements: listReviewSentences({ messages: SHORT }, []).map((s) => s.statement) });
    expect(actionsOf(SHORT, [], old)).toEqual([undefined, undefined, undefined, undefined]);
    expect((await writeShort([], old)).data.body).toContain('Yes.');
  });

  it('is still heard in the interview, unless the owner left it out', () => {
    const later = [...MESSAGES, msg('u3', 'person', 'Yes.'), msg('u4', 'person', "I don't know.")];
    const heard = (choices: OwnerChoice[]) =>
      wordsForReply({ messages: later }, choices, MESSAGES.length).messages.filter((m) => m.sender === 'person').map((m) => m.text);
    const choices = choose([], 'zeppelin', 'leave-out');
    expect(heard(choices).slice(-2)).toEqual(['Yes.', "I don't know."]);
    expect(heard(choices).join(' ')).not.toContain('zeppelin');
    expect(heard(choose(choices, 'Yes.', 'leave-out', undefined, later))).not.toContain('Yes.');
  });

  it('is counted in the folded line and can be kept with one click', () => {
    const html = screen(SHORT);
    expect(html).toContain('1 sentence we’ll use as you said it · 3 short answers are left out');
    expect(html).toContain('aria-label="Keep: Yes."');
    expect(html).toContain(`aria-label="Change: ${CAMERA_WORDS}"`);
    expect(html).not.toContain('Worth a look');
  });

  it('leaves nothing to write when there is nothing else', () => {
    const html = screen([SHORT[1]]);
    expect(html).toContain('1 short answer is left out');
    expect(html).toContain('Everything is left out. Go back and tell a little more');
    expect(html).toMatch(/id="write-story-btn"[^>]*disabled/);
    expect(html).not.toContain('you can go ahead');
  });
});

describe('The small line above the title', () => {
  const kickerOf = (story: Partial<KeepsakeStory>) =>
    renderCard({ ...EXAMPLE_STORY, ...story }).match(/story-meta-kicker">(.*?)<span class="archival-verify-stamp/)![1];

  it('names the object only when the title does not already', () => {
    for (const title of ['Old Camera', 'The Old Camera']) {
      const kicker = kickerOf({ objectName: 'Old Camera', title });
      expect(kicker).not.toContain('Old Camera');
      expect(kicker).toContain('2026');
    }
    expect(kickerOf({ objectName: 'Old Camera', title: 'The Old Camera & Maine' })).toContain('Old Camera');
  });
});

describe('Before we write: the owner\u2019s choices', () => {
  it('keeps every sentence when nothing is touched', () => {
    expect(textsOf(MESSAGES, [])).toEqual([
      'My dad bought you in Chicago.',
      'He hid a zeppelin ticket in the case.',
      'We drove along the coast every summer.',
    ]);
  });

  it('treats unchanged wording as keeping the sentence', () => {
    const choices = choose([], 'zeppelin', 'edit', 'He hid a zeppelin ticket in the case.');
    expect(choices[0].action).toBe('keep');
    expect(textsOf(MESSAGES, choices)).toContain('He hid a zeppelin ticket in the case.');
  });

  it('does not accept empty wording, so a left-out sentence stays left out', () => {
    const leftOut = choose([], 'zeppelin', 'leave-out');
    for (const wording of ['', '   ', '\n']) {
      expect(choose(leftOut, 'zeppelin', 'edit', wording)).toBe(leftOut);
      expect(choose([], 'zeppelin', 'edit', wording)).toEqual([]);
    }
    expect(textsOf(MESSAGES, leftOut).join(' ')).not.toContain('zeppelin');
  });

  it('goes back to untouched when an edit is cancelled', () => {
    expect(choose(choose([], 'zeppelin', 'edit', 'Something else.'), 'zeppelin', undefined)).toEqual([]);
  });

  it('keeps earlier choices and points out new sentences after another answer', async () => {
    const choices = choose([], 'zeppelin', 'leave-out');
    const { data } = await write(new ResilientStoryEngine({ simulatorDelayMs: 0 }), choices);
    const later = [...MESSAGES, msg('u3', 'person', 'The strap broke in June.')];

    const reviewed = listReviewSentences({ messages: later }, choices, asSaved(data));
    expect(reviewed.map((s) => s.action)).toEqual([undefined, 'leave-out', undefined, undefined]);
    expect(reviewed.map((s) => s.isNew)).toEqual([false, false, false, true]);
  });

  it('asks again when the answer behind a choice changed, and keeps it out until then', () => {
    const choices = choose([], 'zeppelin', 'leave-out');
    const changed = MESSAGES.map((m) =>
      m.id === 'u1' ? { ...m, text: 'My dad bought you in Chicago. He hid a zeppelin ticket in my coat.' } : m
    );
    const [, sentence] = listReviewSentences({ messages: changed }, choices);
    expect(sentence.reason).toBe('This answer changed after you last looked.');
    expect(textsOf(changed, choices).join(' ')).not.toContain('zeppelin');

    const kept = choose(choices, 'zeppelin', 'keep', undefined, changed);
    expect(listReviewSentences({ messages: changed }, kept)[1].reason).toBeUndefined();
    expect(textsOf(changed, kept).join(' ')).toContain('zeppelin');
  });

  it('follows a choice to the right one of two identical sentences', () => {
    const twice = [msg('u1', 'person', 'It rained. We laughed. It rained.')];
    const second = listReviewSentences({ messages: twice }, [])[2].statement;
    const choices = chooseForSentence({ messages: twice }, [], second, 'leave-out');
    expect(settleStatements({ messages: twice }, choices).map((s) => s.id)).toEqual(['u1:0', 'u1:1']);
  });

  describe('points out few sentences, each with one reason the owner will recognise', () => {
    const reasonsFor = (...answers: string[]) =>
      listReviewSentences({ messages: answers.map((text, i) => msg(`u${i}`, 'person', text)) }, []).map((s) => s.reason);

    it('finds two in an ordinary interview', () => {
      expect(
        reasonsFor(
          'My uncle Ray gave you to me when I was nineteen. You were far too big. I rolled the sleeves up twice.',
          'I think it was winter, maybe around 1998. We stopped at a diner called the Blue Comet.',
          'Aunt June never liked you. I wore you every day anyway.'
        )
      ).toEqual([
        undefined,
        undefined,
        undefined,
        'You sounded unsure here.',
        undefined,
        'You said “never” here. We want to get that right.',
        undefined,
      ]);
    });

    it('puts a doubt that stands alone with the sentence it is about', () => {
      expect(reasonsFor('Mom bought it in Portland. I’m not sure, though.')).toEqual([
        'Right after this you said “I’m not sure, though.”',
        undefined,
      ]);
      expect(reasonsFor('Mom bought it in Portland. My dad may have wrapped it.')[0]).toBeUndefined();
      expect(reasonsFor('Mom bought it in Portland.', "I don't remember.")).toEqual([undefined, undefined]);
    });

    it('links a correction to the sentence it replaces, and to no other', () => {
      expect(reasonsFor('Mom loved it. She found it in Portland.', 'Actually, Seattle not Portland.')).toEqual([
        undefined,
        'You corrected this later.',
        'You corrected something here.',
      ]);
    });

    it('shows the word the owner used for "not"', () => {
      expect(reasonsFor('We didn’t sell it.')).toEqual(['You said “didn’t” here. We want to get that right.']);
    });
  });

  it('leaves room so an edited answer still fits in one message', () => {
    const long = [msg('u1', 'person', `${'a'.repeat(1200)}. Short one.`)];
    const all = listReviewSentences({ messages: long }, []);
    const room = roomForEdit(all, all[1].statement);
    const choices = chooseForSentence({ messages: long }, [], all[1].statement, 'edit', 'b'.repeat(room));
    expect(messagesForStory({ messages: long }, settleStatements({ messages: long }, choices))[0].text.length).toBeLessThanOrEqual(2000);
  });
});

describe('Before we write: the note about the object', () => {
  const NOTE = 'Grandpa won it at a fair. He kept a marigold in the strap.';
  // As ChooseObjectPage builds it: the note is also the subtitle.
  const HAT = { ...CAMERA, id: 'custom-1', name: 'Straw Hat', subtitle: NOTE, userDescription: NOTE, isCustom: true };
  const WORDS = { messages: MESSAGES, note: NOTE };
  const pick = (choices: OwnerChoice[], part: string, action: OwnerChoice['action'], wording?: string) => {
    const { statement } = listReviewSentences(WORDS, choices).find((s) => s.statement.text.includes(part))!;
    return chooseForSentence(WORDS, choices, statement, action, wording);
  };
  const writeHat = (engine: ResilientStoryEngine, choices: OwnerChoice[]) =>
    writeReviewedStory(engine, { object: HAT, messages: MESSAGES, choices, previousStory: null });
  const withoutPrivateRecords = ({ ownerNote: _note, ...story }: Partial<KeepsakeStory>) => storyWithoutTranscript(story);

  it('lists its sentences first, as a source of their own', () => {
    const list = settleStatements(WORDS, []);
    expect(list.map((s) => s.source)).toEqual(['note', 'note', 'message', 'message', 'message']);
    expect(list[0]).toMatchObject({ id: 'note:0', text: 'Grandpa won it at a fair.' });
    expect(list[0]).not.toHaveProperty('messageId');
  });

  it('uses kept note sentences in the story and saves the note as typed', async () => {
    const { data } = await writeHat(new ResilientStoryEngine({ simulatorDelayMs: 0 }), pick([], 'marigold', 'keep'));
    expect(data.body).toContain('marigold');
    expect(data.ownerNote).toBe(NOTE);
    expect(data.conversation).toEqual(MESSAGES);
  });

  it('never sends a left-out note sentence anywhere', async () => {
    const choices = pick([], 'marigold', 'leave-out');
    const bodies: string[] = [];
    const live = new ResilientStoryEngine({
      disclosedService: GEMINI,
      apiBaseUrl: 'https://api.test',
      simulatorDelayMs: 0,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response('{}', { status: 502 });
      }) as unknown as typeof fetch,
    });
    const fallback = await writeHat(live, choices);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('Grandpa won it at a fair.');
    expect(bodies[0]).not.toContain('marigold');
    expect(withoutPrivateRecords(fallback.data)).not.toContain('marigold');

    const simulated = await writeHat(new ResilientStoryEngine({ simulatorDelayMs: 0 }), choices);
    expect(withoutPrivateRecords(simulated.data)).not.toContain('marigold');
    expect(renderCard(asSaved(simulated.data)).toLowerCase()).not.toContain('marigold');
  });

  it('keeps edited note wording apart from interview answers', () => {
    const [, edited] = settleStatements(WORDS, pick([], 'marigold', 'edit', 'He kept a daisy in the strap.'));
    expect(edited).toMatchObject({ id: 'note:1', source: 'edited', text: 'He kept a daisy in the strap.' });
    expect(edited.messageId).toBeUndefined();
  });

  it('remembers choices about the note after a cloud save', async () => {
    const choices = pick([], 'marigold', 'leave-out');
    const { data } = await writeHat(new ResilientStoryEngine({ simulatorDelayMs: 0 }), choices);
    const { stored } = await save(asSaved(data));
    const plain: KeepsakeStory = JSON.parse(JSON.stringify(stored));
    expect(plain.ownerNote).toBe(NOTE);
    expect(
      settleStatements({ messages: plain.conversation, note: plain.ownerNote }, plain.ownerChoices ?? []).map((s) => s.text)
    ).not.toContain('He kept a marigold in the strap.');
  });

  it('adds no note to a story without one', async () => {
    const { data } = await write(new ResilientStoryEngine({ simulatorDelayMs: 0 }), []);
    expect(data).not.toHaveProperty('ownerNote');
  });

  it('labels note sentences on the screen', () => {
    const html = renderToStaticMarkup(createElement(BeforeWeWritePage, { ...SCREEN_PROPS, object: HAT, messages: MESSAGES, choices: [] }));
    expect(html.match(/From your note/g)).toHaveLength(2);
  });
});

describe('Before we write: saved stories', () => {
  it('opens older stories without claiming a review', () => {
    expect(EXAMPLE_STORY.ownerStatements).toBeUndefined();
    const old = asSaved({ ...EXAMPLE_STORY, conversation: MESSAGES, isDemo: undefined });
    for (const sentence of listReviewSentences({ messages: MESSAGES }, [], old)) {
      expect(sentence.action).toBeUndefined();
      expect(sentence.isNew).toBe(false);
      expect(sentence.reason ?? '').not.toMatch(/last looked/);
    }
  });

  it('uses the choices of the saved card, not older ones from this session', async () => {
    const engine = new ResilientStoryEngine({ simulatorDelayMs: 0 });
    const saved = asSaved((await write(engine, choose([], 'zeppelin', 'leave-out'))).data);
    const key = interviewKey(MESSAGES);
    const session = { [key]: choose([], 'zeppelin', 'keep'), other: [] };

    const opened = takeStoryChoices(session, saved);
    expect(Object.keys(opened)).toEqual([key, 'other']);
    const { data } = await write(engine, opened[key], saved);
    expect(storyWithoutTranscript(data)).not.toContain('zeppelin');
  });

  it('drops session choices when an older card without choices is opened', () => {
    const key = interviewKey(MESSAGES);
    const session = { [key]: choose([], 'zeppelin', 'leave-out') };
    expect(takeStoryChoices(session, { conversation: MESSAGES })[key]).toEqual([]);
  });

  it('keeps a recompiled example labelled as a fictional demo', async () => {
    const { data } = await writeReviewedStory(new ResilientStoryEngine({ simulatorDelayMs: 0 }), {
      object: EXAMPLE_OBJECT,
      messages: EXAMPLE_STORY.conversation,
      choices: [],
      previousStory: EXAMPLE_STORY,
    });
    expect(data.isDemo).toBe(true);
    expect(data.demoDisclosure).toBe(EXAMPLE_STORY.demoDisclosure);
  });

  it('does not label an ordinary story as a demo', async () => {
    const { data } = await write(new ResilientStoryEngine({ simulatorDelayMs: 0 }), []);
    expect(data).not.toHaveProperty('isDemo');
  });

  it('keeps the choices, the demo label, and the line labels on cloud save', async () => {
    const choices = choose(choose([], 'zeppelin', 'leave-out'), 'coast', 'edit', 'We drove north.');
    const { data } = await write(new ResilientStoryEngine({ simulatorDelayMs: 0 }), choices);
    const story = asSaved({
      ...data,
      isDemo: true,
      demoDisclosure: EXAMPLE_STORY.demoDisclosure,
      provenanceLines: EXAMPLE_STORY.provenanceLines,
      textBeforeEdits: { objectName: 'Old Camera', introduction: 'An old camera.', body: 'We drove.', hadEarlierEdits: true },
    });
    const { status, stored } = await save(story);
    expect(status).toBe(200);
    const plain = JSON.parse(JSON.stringify(stored));
    for (const key of ['ownerStatements', 'ownerChoices', 'isDemo', 'demoDisclosure', 'provenanceLines', 'textBeforeEdits'] as const) {
      expect(plain[key], key).toEqual(JSON.parse(JSON.stringify(story[key])));
    }
  });

  it('adds nothing to an older story on cloud save, and rejects a damaged review', async () => {
    const old = asSaved({ ...EXAMPLE_STORY, isDemo: undefined, demoDisclosure: undefined, provenanceLines: undefined });
    const { stored } = await save(old);
    const plain = JSON.parse(JSON.stringify(stored));
    expect(plain).not.toHaveProperty('ownerStatements');
    expect(plain).not.toHaveProperty('ownerChoices');
    expect(plain).not.toHaveProperty('isDemo');
    expect((await save({ ...old, ownerStatements: [{ id: 'u1:0' }] })).status).toBe(400);
  });
});

describe('Before we write: the card', () => {
  it('quotes edited wording as the owner\u2019s and never a left-out sentence', async () => {
    const choices = choose(choose([], 'zeppelin', 'leave-out'), 'coast', 'edit', 'We drove north every winter.');
    const { data } = await write(new ResilientStoryEngine({ simulatorDelayMs: 0 }), choices);
    const html = renderCard(asSaved(data));
    expect(html).toContain('We drove north every winter.');
    expect(html.toLowerCase()).not.toContain('zeppelin');
  });
});

describe('Before we write: the screen', () => {
  const render = (messages: ConversationMessage[], choices: OwnerChoice[] = []) =>
    renderToStaticMarkup(createElement(BeforeWeWritePage, { ...SCREEN_PROPS, messages, choices }));
  const writeButton = (html: string) => html.match(/<button id="write-story-btn"[^>]*>/)?.[0];

  it('is one closed line and one button when nothing stood out', () => {
    const html = render([msg('u1', 'person', 'We drove along the coast. The sun was warm.')]);
    expect(html).not.toContain('Worth a look');
    expect(html).toContain('2 sentences we\u2019ll use as you said them');
    expect(html).toContain('<details class="before-write-rest">');
    expect(writeButton(html)).not.toContain('disabled');
  });

  it('puts sentences to check first and folds away the rest', () => {
    const html = render([
      msg('u1', 'person', 'The sun was warm.'),
      msg('u2', 'person', 'Maybe we stopped in Salem.'),
      msg('u3', 'person', 'We sang all night.'),
    ]);
    expect(html.indexOf('Maybe we stopped')).toBeLessThan(html.indexOf('<details'));
    expect(html.indexOf('We sang all night')).toBeGreaterThan(html.indexOf('<details'));
  });

  it('does not offer to write a story from nothing', () => {
    const one = [msg('u1', 'person', 'We sang all night.')];
    const html = render(one, choose([], 'sang', 'leave-out', undefined, one));
    expect(html).toContain('Everything is left out.');
    expect(writeButton(html)).toContain('disabled');
  });
});
