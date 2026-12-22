import { useEffect, useState } from 'react';
import { ChooseObjectPage } from './components/ChooseObjectPage';
import { CollectionPage } from './components/CollectionPage';
import { ConversationPage } from './components/ConversationPage';
import { LandingPage } from './components/LandingPage';
import { SiteHeader } from './components/SiteHeader';
import { StoryCardPage } from './components/StoryCardPage';
import { inferArchetypeFromName, SAMPLE_OBJECTS } from './data/sampleObjects';
import { storyEngine } from './services/aiEngine';
import {
  deleteStoryFromCollection,
  loadSavedStories,
  upsertStoryInCollection,
} from './services/storage';
import type {
  AppView,
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
} from './types/keepsake';

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const [view, setView] = useState<AppView>('landing');
  const [savedStories, setSavedStories] = useState<KeepsakeStory[]>(() =>
    loadSavedStories()
  );

  const [activeObject, setActiveObject] = useState<KeepsakeObject | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [isObjectThinking, setIsObjectThinking] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [activeStory, setActiveStory] = useState<KeepsakeStory | null>(null);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [view]);

  useEffect(() => {
    switch (view) {
      case 'landing':
        document.title = 'Keepsake — Every object has a story';
        break;
      case 'choose-object':
        document.title = 'Choose an Object — Keepsake';
        break;
      case 'conversation':
        document.title = activeObject
          ? `${activeObject.name} Speaks — Keepsake`
          : 'Conversation — Keepsake';
        break;
      case 'story-card':
        document.title = activeStory
          ? `${activeStory.title} — Keepsake`
          : 'Your Story — Keepsake';
        break;
      case 'collection':
        document.title = 'My Keepsakes — Keepsake';
        break;
    }
  }, [view, activeObject, activeStory]);

  const handleStartWithObject = async (selected: KeepsakeObject) => {
    setActiveObject(selected);
    setActiveStory(null);
    setMessages([]);
    setIsObjectThinking(true);
    setView('conversation');

    try {
      const openingText = await storyEngine.getOpeningGreeting(selected);
      const openingMsg: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: openingText,
        timestamp: new Date().toISOString(),
      };
      setMessages([openingMsg]);
    } finally {
      setIsObjectThinking(false);
    }
  };

  const handleSendUserMessage = async (text: string) => {
    if (!activeObject) return;
    const userMsg: ConversationMessage = {
      id: makeId('msg'),
      sender: 'person',
      text,
      timestamp: new Date().toISOString(),
    };

    const updatedHistory = [...messages, userMsg];
    setMessages(updatedHistory);
    setIsObjectThinking(true);

    try {
      const replyText = await storyEngine.generateNextReply({
        object: activeObject,
        messages: updatedHistory,
      });
      const objectReply: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: replyText,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, objectReply]);
    } finally {
      setIsObjectThinking(false);
    }
  };

  const handleGenerateStory = async () => {
    if (!activeObject) return;
    setIsSynthesizing(true);
    try {
      const synthesized = await storyEngine.synthesizeStory({
        object: activeObject,
        messages,
      });
      const nowIso = new Date().toISOString();
      const nextStory: KeepsakeStory = {
        ...synthesized,
        id: activeStory ? activeStory.id : makeId('story'),
        createdAt: activeStory ? activeStory.createdAt : nowIso,
        updatedAt: nowIso,
      };
      setActiveStory(nextStory);
      setView('story-card');
    } finally {
      setIsSynthesizing(false);
    }
  };

  const handleUpdateActiveStory = (updated: KeepsakeStory) => {
    setActiveStory(updated);
    if (activeObject && updated.objectName !== activeObject.name) {
      setActiveObject({
        ...activeObject,
        name: updated.objectName,
        archetype: inferArchetypeFromName(updated.objectName),
      });
    }
  };

  const handleSaveStoryToCollection = (storyToSave: KeepsakeStory) => {
    const nextCollection = upsertStoryInCollection(storyToSave);
    setSavedStories(nextCollection);
    setActiveStory(storyToSave);
  };

  const handleDeleteStoryFromCollection = (storyId: string) => {
    const nextCollection = deleteStoryFromCollection(storyId);
    setSavedStories(nextCollection);
    setActiveStory(null);
    setView('collection');
  };

  const handleOpenSavedStory = (story: KeepsakeStory) => {
    setActiveStory(story);

    // Restore object & conversation context so "Return to Conversation" works seamlessly
    const matchedSample = SAMPLE_OBJECTS.find((s) => s.id === story.objectId);
    const restoredObject: KeepsakeObject = matchedSample
      ? { ...matchedSample, name: story.objectName, imageUrl: story.imageUrl }
      : {
          id: story.objectId,
          name: story.objectName,
          subtitle: 'From your saved keepsakes',
          archetype: inferArchetypeFromName(story.objectName),
          imageUrl: story.imageUrl,
          editorialCaption: '',
          isCustom: true,
        };

    setActiveObject(restoredObject);
    if (story.conversation && story.conversation.length > 0) {
      setMessages(story.conversation);
    } else {
      storyEngine.getOpeningGreeting(restoredObject).then((greeting) => {
        setMessages([
          {
            id: makeId('msg'),
            sender: 'object',
            text: greeting,
            timestamp: story.createdAt,
          },
        ]);
      });
    }

    setView('story-card');
  };

  const handleNavigate = (target: AppView) => {
    if (target === 'conversation' && !activeObject) {
      setView('choose-object');
      return;
    }
    if (target === 'story-card' && !activeStory) {
      setView('choose-object');
      return;
    }
    setView(target);
  };

  const isCurrentStorySaved = Boolean(
    activeStory && savedStories.some((s) => s.id === activeStory.id)
  );

  return (
    <div className="app-shell">
      <SiteHeader
        currentView={view}
        savedCount={savedStories.length}
        onNavigate={handleNavigate}
      />

      <div className="main-stage">
        {view === 'landing' && (
          <LandingPage
            onStartStory={() => setView('choose-object')}
            onQuickSelectObject={handleStartWithObject}
          />
        )}

        {view === 'choose-object' && (
          <ChooseObjectPage onSelectObject={handleStartWithObject} />
        )}

        {view === 'conversation' && activeObject && (
          <ConversationPage
            object={activeObject}
            messages={messages}
            isObjectThinking={isObjectThinking}
            isSynthesizing={isSynthesizing}
            engineLabel={storyEngine.providerLabel}
            isSimulatedMode={storyEngine.mode === 'contextual-simulation'}
            hasExistingDraft={Boolean(activeStory)}
            onSendMessage={handleSendUserMessage}
            onGenerateStory={handleGenerateStory}
            onViewExistingDraft={() => {
              if (activeStory) setView('story-card');
            }}
            onChangeObject={() => setView('choose-object')}
          />
        )}

        {view === 'story-card' && activeStory && (
          <StoryCardPage
            key={activeStory.id}
            story={activeStory}
            isSavedInCollection={isCurrentStorySaved}
            onUpdateStory={handleUpdateActiveStory}
            onSaveToCollection={handleSaveStoryToCollection}
            onDeleteFromCollection={handleDeleteStoryFromCollection}
            onReturnToConversation={() => setView('conversation')}
            onGoToCollection={() => setView('collection')}
          />
        )}

        {view === 'collection' && (
          <CollectionPage
            stories={savedStories}
            onOpenStory={handleOpenSavedStory}
            onStartNewStory={() => setView('choose-object')}
          />
        )}
      </div>

      <footer className="site-footer">
        <span>Keepsake · Every object has a story. Every story deserves to be remembered.</span>
      </footer>
    </div>
  );
}

export default App;
