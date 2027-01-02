import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConversationPage } from '../src/components/ConversationPage';
import { LandingPage } from '../src/components/LandingPage';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import type { AiServiceStatus } from '../src/services/aiService';
import { findInventionsInReply } from '../src/services/answerCheck';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import type { ConversationMessage, KeepsakeObject } from '../src/types/keepsake';

const CUSTOM: KeepsakeObject = {
  ...SAMPLE_OBJECTS[0],
  id: 'custom',
  name: "Grandfather's Fishing Hat",
  archetype: 'custom',
  isCustom: true,
};
const OBJECTS = [...SAMPLE_OBJECTS, CUSTOM];

/** Everything the object says: the opening, then one reply to each answer. */
async function interview(object: KeepsakeObject, answers: string[]): Promise<string[]> {
  const engine = new ContextualSimulatedEngine(0);
  const opening = await engine.getOpeningGreeting(object);
  const messages: ConversationMessage[] = [{ id: 'o', sender: 'object', text: opening.data.reply, timestamp: '' }];
  for (const [i, text] of answers.entries()) {
    messages.push({ id: `u${i}`, sender: 'person', text, timestamp: '' });
    const { data } = await engine.generateNextReply({ object, messages });
    messages.push({ id: `o${i}`, sender: 'object', text: data.reply, timestamp: '' });
  }
  return messages.filter((m) => m.sender === 'object').map((m) => m.text);
}

const questionOf = (reply: string) => reply.split('\n\n').pop()!;
const PLAIN = ['I bought it new.', 'It was a good time.', 'We used it a lot.', 'Everyone liked it.', 'It is mine now, I suppose.'];
const SAD = ['It belonged to my grandfather. He died last year.', 'I miss him.', 'He was in the hospital for weeks.', 'He told bad jokes at dinner.'];
const UNSURE = ['I think it was Portland, maybe 2015.', "I don't know.", 'Maybe my roommate was there.', "I don't remember.", 'No idea.'];

describe('The interview without AI', () => {
  it.each(OBJECTS)('asks one new question at a time and claims no memory: $name', async (object) => {
    for (const answers of [PLAIN, SAD, UNSURE]) {
      const replies = await interview(object, answers);
      for (const reply of replies) expect(reply.match(/\?/g)).toHaveLength(1);
      expect(new Set(replies.map(questionOf)).size).toBe(replies.length);
      const said = answers.join('\n');
      const claims = replies.flatMap((reply) => findInventionsInReply(reply, said, object.name));
      expect(claims.filter((c) => c.kind === 'memory_claim')).toEqual([]);
    }
  });

  it.each(OBJECTS)('stays gentle after a loss: $name', async (object) => {
    const replies = await interview(object, SAD);
    const comments = replies.slice(1, 4).map((reply) => reply.split('\n\n')[0]);
    expect(new Set(comments).size).toBe(3);
    expect(replies.slice(1).join('\n')).not.toMatch(/who comes to mind|who do you think of|whose wrist|pockets|fifty years|ever have a name/i);
  });

  it('repeats the owner only when they said it that way', async () => {
    const replyTo = async (text: string) => (await interview(CUSTOM, [text]))[1];
    expect(await replyTo('My dad gave you to me.')).toMatch(/^So I came to you from your dad\./);
    expect(await replyTo('My dad never gave me anything.')).not.toMatch(/dad/);
    expect(await replyTo('I never went to Paris.')).not.toMatch(/Paris/);
    expect(await replyTo('We went to Chicago once.')).toMatch(/one moment in Chicago/);
  });

  it('does not comment on a one-word answer', async () => {
    const replies = await interview(CUSTOM, ['A gift.', 'No.']);
    expect(replies[2]).toBe(questionOf(replies[2]));
  });

  it.each(['That is all.', 'Nothing else, thanks.', "I'm done", 'Thank you.'])('asks nothing more after "%s"', async (text) => {
    expect((await interview(CUSTOM, ['A gift from a neighbor.', text]))[2]).not.toContain('?');
  });
});

describe('What the site says about its AI', () => {
  const OPENING: ConversationMessage = { id: 'o', sender: 'object', text: 'Hello. Who carried me first?', timestamp: '' };
  const landing = (aiService: AiServiceStatus | undefined) =>
    renderToStaticMarkup(
      createElement(LandingPage, { aiService, onStartStory: () => {}, onQuickSelectObject: () => {}, onOpenExampleStory: () => {} })
    );
  const conversation = (aiRecipient: string | null, messages = [OPENING], openNotice: 'photo' | null = null) =>
    renderToStaticMarkup(
      createElement(ConversationPage, {
        object: CUSTOM,
        messages,
        isObjectThinking: false,
        isSynthesizing: false,
        isLookingAtPhoto: false,
        aiRecipient,
        dataNotice: '',
        openNotice,
        demoDisclosure: null,
        onAnswerNotice: () => {},
        onReviewPhotoDetail: () => {},
        activeEngineMode: aiRecipient ? 'live-llm' : 'contextual-simulation',
        calmNotice: null,
        hasExistingDraft: false,
        hasManualEditsOnDraft: false,
        onDismissNotice: () => {},
        onSendMessage: () => {},
        onGenerateStory: () => {},
        onViewExistingDraft: () => {},
        onChangeObject: () => {},
      })
    );

  it('follows what the backend says on the landing page', () => {
    expect(landing('off')).toContain('Live AI is not switched on here right now.');

    // The backend names nobody, so the interview is built in as well.
    expect(landing(null)).toContain('Live AI is not switched on here right now.');

    const on = landing({ name: 'Google Gemini', dataNotice: 'Kept for 55 days.', seesPhotos: true });
    expect(on).toContain('written by Google Gemini, an external AI service.');
    expect(on).toContain('looks at its photo');
    expect(on).not.toContain('not switched on');
    expect(landing({ name: 'Google Gemini', dataNotice: 'Kept for 55 days.', seesPhotos: false })).not.toContain('looks at its photo');

    // Nothing is claimed while the app is still asking.
    expect(landing(undefined)).not.toContain('landing-ai-status');
  });

  it('says in the interview that the questions are built in, only when they are', () => {
    expect(conversation(null)).toContain('The object is asking built-in questions, without live AI.');
    expect(conversation(null, [])).not.toContain('without live AI');
    expect(conversation(null)).toContain('<span>Built-in questions</span>');
    expect(conversation('Google Gemini, an external AI service')).not.toMatch(/built-in questions/i);
  });

  it('names no mode before the interview has started', () => {
    expect(conversation('Google Gemini, an external AI service', [], 'photo')).toContain('This photo will be sent to Google Gemini');
    for (const html of [conversation('Google Gemini, an external AI service', [], 'photo'), conversation(null, [])]) {
      expect(html).not.toContain('mode-indicator-row');
    }
  });
});
