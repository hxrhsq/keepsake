import { useEffect, useRef, useState } from 'react';
import { BeforeWeWritePage } from './components/BeforeWeWritePage';
import { ChooseObjectPage } from './components/ChooseObjectPage';
import { CollectionPage } from './components/CollectionPage';
import { ConversationPage } from './components/ConversationPage';
import { LandingPage } from './components/LandingPage';
import { SiteHeader } from './components/SiteHeader';
import { StoryCardPage } from './components/StoryCardPage';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from './data/exampleStory';
import { inferArchetypeFromName, SAMPLE_OBJECTS } from './data/sampleObjects';
import { CALM_FALLBACK_NOTICE, storyEngine } from './services/aiEngine';
import { interviewKey, takeStoryChoices, writeReviewedStory } from './services/beforeWeWrite';
import { cloudStorySync } from './services/cloudSync';
import { buildConversationMemoryState } from './services/memoryExtractor';
import {
  deleteStoryFromCollection,
  loadSavedStories,
  persistSavedStories,
  upsertStoryInCollection,
} from './services/storage';
import type {
  AppView,
  ConversationMessage,
  EngineExecutionMode,
  KeepsakeObject,
  KeepsakeStory,
  OwnerChoice,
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
  const [activeEngineMode, setActiveEngineMode] = useState<EngineExecutionMode>(
    storyEngine.configuredMode
  );
  const [calmNotice, setCalmNotice] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [cloudSyncActive, setCloudSyncActive] = useState(false);

  // The owner's choices on "Before we write", by interview, so they survive going back.
  const [choicesByInterview, setChoicesByInterview] = useState<Record<string, OwnerChoice[]>>({});
  const choicesKey = interviewKey(messages);
  const ownerChoices = choicesByInterview[choicesKey] ?? activeStory?.ownerChoices ?? [];

  // Prevents accidental duplicate message submissions or overlapping async requests
  const requestInFlightRef = useRef(false);

  useEffect(() => {
    if (!cloudStorySync.isEnabled) return;
    let cancelled = false;

    cloudStorySync.listStories().then((remoteStories) => {
      if (cancelled || !remoteStories) return;
      setCloudSyncActive(true);
      if (remoteStories.length === 0) return;

      setSavedStories((local) => {
        const byId = new Map<string, KeepsakeStory>(local.map((s) => [s.id, s]));
        let changed = false;
        for (const remote of remoteStories) {
          const existing = byId.get(remote.id);
          if (!existing) {
            byId.set(remote.id, remote);
            changed = true;
          } else if (remote.cloudImageKey && remote.imageUrl && existing.imageUrl !== remote.imageUrl && !/^data:/.test(existing.imageUrl)) {
            byId.set(remote.id, { ...existing, imageUrl: remote.imageUrl, cloudImageKey: remote.cloudImageKey });
            changed = true;
          }
        }
        if (!changed) return local;
        const merged = Array.from(byId.values()).sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
        );
        persistSavedStories(merged);
        return merged;
      });
    });

    return () => {
      cancelled = true;
    };
  }, []);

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
      case 'before-we-write':
        document.title = 'Before We Write — Keepsake';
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

  /** Opens the static example card: one click, no login, no AI call. */
  const handleOpenExampleStory = () => {
    setActiveObject(EXAMPLE_OBJECT);
    setActiveStory(EXAMPLE_STORY);
    setMessages(EXAMPLE_STORY.conversation);
    setChoicesByInterview((prev) => takeStoryChoices(prev, EXAMPLE_STORY));
    setCalmNotice(null);
    setStorageError(null);
    setView('story-card');
  };

  const handleStartWithObject = async (selected: KeepsakeObject) => {
    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;

    setActiveObject(selected);
    setActiveStory(null);
    setMessages([]);
    setCalmNotice(null);
    setStorageError(null);
    setIsObjectThinking(true);
    setView('conversation');

    try {
      const result = await storyEngine.getOpeningGreeting(selected);
      setActiveEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }

      const openingMsg: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: result.data.reply,
        timestamp: new Date().toISOString(),
      };
      setMessages([openingMsg]);
    } catch {
      setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      setIsObjectThinking(false);
      requestInFlightRef.current = false;
    }
  };

  const handleSendUserMessage = async (text: string) => {
    const cleaned = text.trim();
    if (!activeObject || !cleaned || requestInFlightRef.current) return;

    requestInFlightRef.current = true;
    setCalmNotice(null);

    const userMsg: ConversationMessage = {
      id: makeId('msg'),
      sender: 'person',
      text: cleaned,
      timestamp: new Date().toISOString(),
    };

    const updatedHistory = [...messages, userMsg];
    setMessages(updatedHistory);
    setIsObjectThinking(true);

    try {
      const memoryState = buildConversationMemoryState(updatedHistory);
      const result = await storyEngine.generateNextReply({
        object: activeObject,
        messages: updatedHistory,
        memoryState,
      });

      setActiveEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }

      const objectReply: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: result.data.reply,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, objectReply]);
    } catch {
      setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      setIsObjectThinking(false);
      requestInFlightRef.current = false;
    }
  };

  const handleGenerateStory = async () => {
    if (!activeObject || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setIsSynthesizing(true);
    setCalmNotice(null);

    try {
      const result = await writeReviewedStory(storyEngine, {
        object: activeObject,
        messages,
        choices: ownerChoices,
        previousStory: activeStory,
      });

      setActiveEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }

      const nowIso = new Date().toISOString();
      const nextStory: KeepsakeStory = {
        ...result.data,
        id: activeStory ? activeStory.id : makeId('story'),
        createdAt: activeStory ? activeStory.createdAt : nowIso,
        updatedAt: nowIso,
      };
      setActiveStory(nextStory);
      setView('story-card');
    } catch {
      setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      setIsSynthesizing(false);
      requestInFlightRef.current = false;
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
    const mutation = upsertStoryInCollection(storyToSave);
    setSavedStories(mutation.stories);
    setActiveStory(storyToSave);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);

    if (cloudStorySync.isEnabled) {
      void cloudStorySync.saveStory(storyToSave).then((res) => {
        if (!res.synced) return;
        setCloudSyncActive(true);
        const syncedStory: KeepsakeStory = {
          ...storyToSave,
          cloudImageKey: res.cloudImageKey ?? storyToSave.cloudImageKey,
          cloudSyncedAt: res.cloudSyncedAt,
        };
        const updated = upsertStoryInCollection(syncedStory);
        setSavedStories(updated.stories);
        setActiveStory((curr) => (curr && curr.id === syncedStory.id ? syncedStory : curr));
      });
    }
  };

  const handleDeleteStoryFromCollection = (storyId: string) => {
    const mutation = deleteStoryFromCollection(storyId);
    setSavedStories(mutation.stories);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);
    setActiveStory(null);
    setView('collection');

    if (cloudStorySync.isEnabled) {
      void cloudStorySync.deleteStory(storyId);
    }
  };

  const handleOpenSavedStory = (story: KeepsakeStory) => {
    setActiveStory(story);
    setChoicesByInterview((prev) => takeStoryChoices(prev, story));
    setStorageError(null);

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
          userDescription: story.ownerNote,
          isCustom: true,
        };

    setActiveObject(restoredObject);
    if (story.conversation && story.conversation.length > 0) {
      setMessages(story.conversation);
    } else {
      storyEngine.getOpeningGreeting(restoredObject).then((res) => {
        setMessages([
          {
            id: makeId('msg'),
            sender: 'object',
            text: res.data.reply,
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
            onOpenExampleStory={handleOpenExampleStory}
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
            activeEngineMode={activeEngineMode}
            calmNotice={calmNotice}
            hasExistingDraft={Boolean(activeStory)}
            hasManualEditsOnDraft={Boolean(activeStory?.hasManualEdits)}
            onDismissNotice={() => setCalmNotice(null)}
            onSendMessage={handleSendUserMessage}
            onGenerateStory={() => {
              setCalmNotice(null);
              setView('before-we-write');
            }}
            onViewExistingDraft={() => {
              if (activeStory) setView('story-card');
            }}
            onChangeObject={() => setView('choose-object')}
          />
        )}

        {view === 'before-we-write' && activeObject && (
          <BeforeWeWritePage
            object={activeObject}
            messages={messages}
            choices={ownerChoices}
            previousStory={activeStory}
            isWriting={isSynthesizing}
            notice={calmNotice}
            onChangeChoices={(choices) =>
              setChoicesByInterview((prev) => ({ ...prev, [choicesKey]: choices }))
            }
            onWriteStory={handleGenerateStory}
            onBack={() => setView('conversation')}
          />
        )}

        {view === 'story-card' && activeStory && (
          <StoryCardPage
            key={activeStory.id}
            story={activeStory}
            isSavedInCollection={isCurrentStorySaved}
            storageError={storageError}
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
            cloudSynced={cloudSyncActive}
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
