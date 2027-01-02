import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConversationPage } from '../src/components/ConversationPage';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { ResilientStoryEngine } from '../src/services/aiEngine';
import { describeAiService, isNamedService } from '../src/services/aiService';
import type { ConversationMessage, KeepsakeObject } from '../src/types/keepsake';
import { GEMINI } from './fixtures/aiService';

const object: KeepsakeObject = {
  ...SAMPLE_OBJECTS[0],
  imageUrl: 'data:image/jpeg;base64,AAAA',
  userDescription: 'It smelled of marigold.',
};
const messages: ConversationMessage[] = [
  { id: 'o1', sender: 'object', text: 'Where did you find me?', timestamp: '' },
  { id: 'u1', sender: 'person', text: 'In a shop in Tromsø.', timestamp: '' },
];

describe('A backend that changes during the visit', () => {
  /** /ai-service answers as given, in order, then repeats the last. */
  function engineWith(...statuses: Array<[number, unknown]>) {
    const posts: string[] = [];
    let asked = 0;
    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.test',
      simulatorDelayMs: 0,
      preparePhoto: async () => ({ mimeType: 'image/jpeg', data: 'AAAA' }),
      fetchImpl: vi.fn(async (url: string, init?: RequestInit) => {
        if (new URL(url).pathname === '/ai-service') {
          const [status, body] = statuses[Math.min(asked, statuses.length - 1)];
          asked += 1;
          return new Response(JSON.stringify(body), { status });
        }
        posts.push(String(init?.body));
        return new Response(JSON.stringify({ reply: 'Thank you. What else?' }));
      }) as unknown as typeof fetch,
    });
    const interview = async () => {
      const status = await engine.getAiService();
      engine.startInterview(isNamedService(status) ? status : null);
      await engine.observePhoto(object);
      await engine.getOpeningGreeting(object);
      await engine.generateNextReply({ object, messages });
      await engine.synthesizeStory({ object, messages });
    };
    return { posts, interview };
  }
  const ON: [number, unknown] = [200, { available: true, ...GEMINI }];

  it.each([
    ['was rolled back to one without /ai-service', [405, { error: 'Method not allowed.' }]],
    ['was switched off', [200, { available: false }]],
  ] as Array<[string, [number, unknown]]>)('sends nothing in the next interview when it %s', async (_name, later) => {
    const { posts, interview } = engineWith(ON, later);
    await interview();
    expect(posts.length).toBeGreaterThan(0);
    posts.length = 0;
    await interview();
    expect(posts).toEqual([]);
  });

  it('uses AI again once it is switched on', async () => {
    const { posts, interview } = engineWith([200, { available: false }], ON);
    await interview();
    expect(posts).toEqual([]);
    await interview();
    expect(posts.length).toBeGreaterThan(0);
  });
});

describe('The question before earlier words may go to an AI', () => {
  const page = renderToStaticMarkup(
    createElement(ConversationPage, {
      object, messages, isObjectThinking: false, isSynthesizing: false, isLookingAtPhoto: false,
      aiRecipient: describeAiService(GEMINI), dataNotice: GEMINI.dataNotice, demoDisclosure: null,
      openNotice: 'earlier-words', activeEngineMode: 'contextual-simulation', calmNotice: null,
      hasExistingDraft: true, hasManualEditsOnDraft: false,
      onAnswerNotice: () => {}, onReviewPhotoDetail: () => {}, onDismissNotice: () => {},
      onSendMessage: () => {}, onGenerateStory: () => {}, onViewExistingDraft: () => {}, onChangeObject: () => {},
    })
  );

  it('names the service and says that earlier answers and the note are included', () => {
    expect(page).toContain('Before we start');
    expect(page).toContain('Google Gemini, an external AI service');
    expect(page).toContain('your earlier answers and your note');
    expect(page).toContain(GEMINI.dataNotice);
  });

  it('offers both ways as equal choices, and blocks the reply box until then', () => {
    const buttons = [...page.matchAll(/<button id="(use|skip)-photo-btn"[^>]*class="([^"]+)"[^>]*>([^<]+)</g)];
    expect(buttons.map((b) => b[3])).toEqual(['Continue with AI', 'Continue without AI']);
    expect(buttons[0][2]).toBe(buttons[1][2]);
    expect(page).toMatch(/<textarea[^>]* disabled=""/);
    // Nothing on the page may say that answers are already being sent.
    expect(page).not.toContain('Your answers are sent to');
  });
});
