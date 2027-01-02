import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BeforeWeWritePage } from '../src/components/BeforeWeWritePage';
import { CollectionPage } from '../src/components/CollectionPage';
import { ConversationPage } from '../src/components/ConversationPage';
import { LandingPage } from '../src/components/LandingPage';
import { DEMO_STORY_DISCLOSURE, EXAMPLE_OBJECT, EXAMPLE_STORY } from '../src/data/exampleStory';
import { CloudStorySync } from '../src/services/cloudSync';
import { demoDisclosureOf, labelKnownDemo } from '../src/services/demoLabel';
import { loadSavedStories } from '../src/services/storage';
import type { KeepsakeStory } from '../src/types/keepsake';

/** The earlier sewing machine example, as its cloud copy came back: without a label. */
const OLD_DEMO: KeepsakeStory = {
  id: 'example-story-rose-singer',
  objectId: 'demo-singer-sewing-machine',
  objectName: 'Sewing Machine',
  imageUrl: '/images/objects/custom-keepsake.jpg',
  title: 'The Hems That Held Us Together',
  introduction: '',
  body: '[Interview] Rose hemmed every school uniform in the family.\n\n[User note] It sits in the hall.',
  people: ['Rose'],
  places: [],
  createdAt: '2026-01-12T10:00:00.000Z',
  updatedAt: '2026-01-12T10:00:00.000Z',
  conversation: [],
  engineMode: 'fallback-simulation',
};
const REAL: KeepsakeStory = { ...OLD_DEMO, id: 'story-1', objectId: 'wristwatch' };

const conversation = (story: KeepsakeStory | null) =>
  renderToStaticMarkup(
    createElement(ConversationPage, {
      object: EXAMPLE_OBJECT,
      messages: EXAMPLE_STORY.conversation,
      isObjectThinking: false,
      isSynthesizing: false,
      isLookingAtPhoto: false,
      aiRecipient: null,
      dataNotice: '',
      openNotice: null,
      demoDisclosure: demoDisclosureOf(story),
      onAnswerNotice: () => {},
      onReviewPhotoDetail: () => {},
      activeEngineMode: 'contextual-simulation',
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

const beforeWeWrite = (story: KeepsakeStory | null) =>
  renderToStaticMarkup(
    createElement(BeforeWeWritePage, {
      object: EXAMPLE_OBJECT,
      messages: EXAMPLE_STORY.conversation,
      choices: [],
      previousStory: story,
      isWriting: false,
      notice: null,
      onChangeChoices: () => {},
      onWriteStory: () => {},
      onBack: () => {},
    })
  );

describe('The fictional label', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is shown in the conversation and on "Before we write", for the example only', () => {
    for (const page of [conversation, beforeWeWrite]) {
      expect(page(EXAMPLE_STORY)).toContain(DEMO_STORY_DISCLOSURE);
      expect(page(REAL)).not.toContain('Fictional demo');
      expect(page(null)).not.toContain('Fictional demo');
    }
  });

  it('has no mode label beside it, because nobody asked those questions', () => {
    expect(conversation(EXAMPLE_STORY)).not.toContain('Built-in questions');
    expect(conversation(REAL)).toContain('Built-in questions');
  });

  it('marks only the example in My Keepsakes', () => {
    const html = renderToStaticMarkup(
      createElement(CollectionPage, { stories: [REAL, EXAMPLE_STORY], onOpenStory: () => {}, onStartNewStory: () => {} })
    );
    const [, real, example] = html.split('class="keepsake-archive-card"');
    expect(real).not.toContain('Fictional demo');
    expect(example).toContain('Fictional demo');
  });

  it('comes back on copies of either example that lost it, and on no other story', () => {
    const { isDemo: _isDemo, demoDisclosure: _disclosure, ...bear } = EXAMPLE_STORY;
    for (const copy of [OLD_DEMO, bear, { ...OLD_DEMO, id: 'story-2' }]) {
      expect(labelKnownDemo(copy)).toMatchObject({ isDemo: true, demoDisclosure: DEMO_STORY_DISCLOSURE });
    }
    expect(labelKnownDemo(OLD_DEMO).body).toBe('Rose hemmed every school uniform in the family.\n\nIt sits in the hall.');
    expect(labelKnownDemo(REAL)).toBe(REAL);
    expect(labelKnownDemo(EXAMPLE_STORY)).toBe(EXAMPLE_STORY);
  });

  it('is put back when stories are read from the browser and from the cloud', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify([OLD_DEMO, REAL]) } });
    expect(loadSavedStories().map((s) => s.isDemo)).toEqual([true, undefined]);

    const sync = new CloudStorySync({
      apiBaseUrl: 'https://api.test',
      clientId: 'client-1234567890-abcdef',
      fetchImpl: (async () => new Response(JSON.stringify({ stories: [OLD_DEMO, REAL] }))) as unknown as typeof fetch,
    });
    expect((await sync.listStories())?.map((s) => s.isDemo)).toEqual([true, undefined]);
  });
});

describe('The landing page', () => {
  it('promises no automatic matching', () => {
    const html = renderToStaticMarkup(
      createElement(LandingPage, { aiService: 'off', onStartStory: () => {}, onQuickSelectObject: () => {}, onOpenExampleStory: () => {} })
    );
    expect(html).not.toMatch(/flags|source-labelled|verified|can’t match/i);
    expect(html).toContain('you keep, reword or leave out each of your sentences');
  });
});
