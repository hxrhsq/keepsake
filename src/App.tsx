import { useEffect, useRef, useState } from 'react';
import { BeforeWeWritePage } from './components/BeforeWeWritePage';
import { ChooseObjectPage } from './components/ChooseObjectPage';
import { CollectionPage } from './components/CollectionPage';
import { ConversationPage } from './components/ConversationPage';
import { LandingPage } from './components/LandingPage';
import { SiteHeader } from './components/SiteHeader';
import { StoryCardPage } from './components/StoryCardPage';
import { UnsavedChangesDialog } from './components/UnsavedChangesDialog';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from './data/exampleStory';
import { inferArchetypeFromName, SAMPLE_OBJECTS } from './data/sampleObjects';
import { CALM_FALLBACK_NOTICE, hasAnalyzablePhoto, storyEngine } from './services/aiEngine';
import {
  canSeePhotos,
  dataNoticeOf,
  describeAiService,
  type AiServiceStatus,
} from './services/aiService';
import { interviewKey, takeStoryChoices, writeReviewedStory } from './services/beforeWeWrite';
import { cloudStorySync } from './services/cloudSync';
import { demoDisclosureOf } from './services/demoLabel';
import { OWN_SENTENCES_NOTICE } from './services/ownerStory';
import {
  removeDetailFromStory,
  usablePhotoObservations,
  withdrawDismissedDetail,
} from './services/photoObservations';
import { createSessionGuard } from './services/interviewSession';
import { createStorySyncQueue, mergeCloudList, mergeSyncFields } from './services/storySyncQueue';
import {
  deleteStoryFromCollection,
  hasUnsavedChanges,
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
  PhotoObservation,
  OwnerChoice,
} from './types/keepsake';

/** How long to wait to learn whether photos are analysed before opening without. */
const AI_SERVICE_WAIT_MS = 2500;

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

  // Who receives the user's words and photo. Undefined while asking the backend.
  const [aiService, setAiService] = useState<AiServiceStatus | undefined>(
    storyEngine.configuredMode === 'live-llm' ? undefined : 'off'
  );
  const aiServiceRef = useRef<Promise<AiServiceStatus>>(Promise.resolve(null));
  const isLiveMode = aiService !== 'off';
  const [photoNoticeObject, setPhotoNoticeObject] = useState<KeepsakeObject | null>(null);
  const [isLookingAtPhoto, setIsLookingAtPhoto] = useState(false);
  // One analysis per photo, including ones still running and ones that failed.
  const photoAttemptsRef = useRef(new Map<string, Promise<PhotoObservation[] | undefined>>());
  // What the owner confirmed or dismissed, which always wins over an analysis result.
  const photoReviewsRef = useRef(new Map<string, PhotoObservation[]>());
  const [session] = useState(createSessionGuard);
  const openingObjectIdRef = useRef<string | null>(null);

  const [syncQueue] = useState(() =>
    createStorySyncQueue(cloudStorySync, (storyId, fields) => {
      setCloudSyncActive(true);
      setSavedStories((current) => {
        const merged = mergeSyncFields(current, storyId, fields);
        if (!merged) return current;
        persistSavedStories(merged);
        return merged;
      });
      setActiveStory((current) =>
        current?.id === storyId ? { ...current, ...fields } : current
      );
    })
  );

  // The owner's choices on "Before we write", by interview, so they survive going back.
  const [choicesByInterview, setChoicesByInterview] = useState<Record<string, OwnerChoice[]>>({});
  const choicesKey = interviewKey(messages);
  const ownerChoices = choicesByInterview[choicesKey] ?? activeStory?.ownerChoices ?? [];

  // Where the owner wants to go while the card has changes that are not saved yet.
  const [leavingFor, setLeavingFor] = useState<AppView | null>(null);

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
        const merged = mergeCloudList(local, remoteStories, syncQueue.isRemoved);
        if (!merged) return local;
        persistSavedStories(merged);
        return merged;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [syncQueue]);

  useEffect(() => {
    aiServiceRef.current = storyEngine.getAiService();
    void aiServiceRef.current.then((status) => {
      setAiService(status);
      if (status === 'off') setActiveEngineMode('contextual-simulation');
    });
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

  /**
   * Every switch to another object goes through here. Work started for the previous one
   * can no longer write anything, so its flags are cleared now rather than when it ends.
   */
  const beginSession = (): (() => boolean) => {
    requestInFlightRef.current = false;
    openingObjectIdRef.current = null;
    setIsObjectThinking(false);
    setIsSynthesizing(false);
    setIsLookingAtPhoto(false);
    setPhotoNoticeObject(null);
    setCalmNotice(null);
    setStorageError(null);
    return session.begin();
  };

  /** Opens the static example card: one click, no login, no AI call. */
  const handleOpenExampleStory = () => {
    // The owner's saved copy has the same ID, so saving the original would replace it.
    const savedCopy = savedStories.find((s) => s.id === EXAMPLE_STORY.id);
    if (savedCopy) {
      handleOpenSavedStory(savedCopy);
      return;
    }
    beginSession();
    setActiveObject(EXAMPLE_OBJECT);
    setActiveStory(EXAMPLE_STORY);
    setMessages(EXAMPLE_STORY.conversation);
    setChoicesByInterview((prev) => takeStoryChoices(prev, EXAMPLE_STORY));
    setView('story-card');
  };

  /**
   * Photo details for a new interview. Returns 'ask' when the user has not yet been
   * told that the photo would be sent, and undefined when it is not analysed.
   */
  const lookAtPhoto = async (
    object: KeepsakeObject,
    usePhoto: boolean | undefined,
    isCurrent: () => boolean
  ): Promise<PhotoObservation[] | undefined | 'ask'> => {
    if (usePhoto === false || !hasAnalyzablePhoto(object)) return undefined;
    const key = object.imageUrl;
    let attempt = photoAttemptsRef.current.get(key);
    if (!attempt && usePhoto === undefined) {
      const service = await Promise.race([
        aiServiceRef.current,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), AI_SERVICE_WAIT_MS)),
      ]);
      return canSeePhotos(service) ? 'ask' : undefined;
    }

    if (!attempt) {
      attempt = storyEngine.observePhoto(object);
      photoAttemptsRef.current.set(key, attempt);
    }
    setIsLookingAtPhoto(true);
    const observations = await attempt;
    if (isCurrent()) setIsLookingAtPhoto(false);
    return photoReviewsRef.current.get(key) ?? observations;
  };

  /** Once AI stops for the visit, the app must not say that answers still go to it. */
  const noteEngineMode = (mode: EngineExecutionMode) => {
    setActiveEngineMode(mode);
    if (storyEngine.configuredMode === 'live-llm') return;
    setAiService('off');
    aiServiceRef.current = Promise.resolve('off');
  };

  /** `usePhoto` is the user's choice after seeing the photo notice; undefined means not shown yet. */
  const handleStartWithObject = async (object: KeepsakeObject, usePhoto?: boolean) => {
    // A second click on the same card while it opens is ignored.
    if (openingObjectIdRef.current === object.id) return;
    const isCurrent = beginSession();
    requestInFlightRef.current = true;
    openingObjectIdRef.current = object.id;

    let selected = object;
    setActiveObject(selected);
    setActiveStory(null);
    setMessages([]);
    setIsObjectThinking(true);
    setView('conversation');

    try {
      const observations = await lookAtPhoto(object, usePhoto, isCurrent);
      if (!isCurrent()) return;
      if (observations === 'ask') {
        setPhotoNoticeObject(object);
        return;
      }
      if (observations) {
        selected = { ...object, photoObservations: observations };
      }

      const result = await storyEngine.getOpeningGreeting(selected);
      if (!isCurrent()) return;
      setActiveObject(selected);
      noteEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }

      const openingMsg: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: result.data.reply,
        timestamp: new Date().toISOString(),
        photoObservationIds: result.data.photo_detail_ids ?? [],
      };
      setMessages([openingMsg]);
    } catch {
      if (isCurrent()) setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      if (isCurrent()) {
        setIsObjectThinking(false);
        requestInFlightRef.current = false;
        openingObjectIdRef.current = null;
      }
    }
  };

  const handleReviewPhotoDetail = (id: string, status: 'confirmed' | 'dismissed') => {
    if (!activeObject?.photoObservations || requestInFlightRef.current) return;
    const next = activeObject.photoObservations.map((o) => (o.id === id ? { ...o, status } : o));
    const reviewed = next.find((o) => o.id === id);
    if (!reviewed) return;

    photoReviewsRef.current.set(activeObject.imageUrl, next);
    setActiveObject({ ...activeObject, photoObservations: next });

    const usable = usablePhotoObservations(next);
    const withdraw = (list: ConversationMessage[]) =>
      status === 'dismissed'
        ? withdrawDismissedDetail(list, reviewed, usable, activeObject.name)
        : list;
    setMessages(withdraw(messages));

    if (activeStory) {
      const { story, toCheck } =
        status === 'dismissed'
          ? removeDetailFromStory(activeStory, reviewed, activeObject.userDescription)
          : { story: activeStory, toCheck: [] };
      const updated: KeepsakeStory = {
        ...story,
        conversation: withdraw(activeStory.conversation),
        photoObservations: usable.length > 0 ? usable : undefined,
      };
      if (toCheck.length > 0) {
        setCalmNotice(
          `You edited this story card, so it was not changed. It may still mention the detail you removed: “${toCheck[0]}”`
        );
      }
      if (status === 'dismissed' && isCurrentStorySaved) {
        handleSaveStoryToCollection(updated);
      } else {
        setActiveStory(updated);
      }
    }
  };

  const handleSendUserMessage = async (text: string) => {
    const cleaned = text.trim();
    if (!activeObject || !cleaned || requestInFlightRef.current) return;

    const isCurrent = session.current();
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
      const result = await storyEngine.generateNextReply({
        object: activeObject,
        messages: updatedHistory,
      });
      if (!isCurrent()) return;

      noteEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }

      const objectReply: ConversationMessage = {
        id: makeId('msg'),
        sender: 'object',
        text: result.data.reply,
        timestamp: new Date().toISOString(),
        photoObservationIds: result.data.photo_detail_ids ?? [],
      };
      setMessages((prev) => [...prev, objectReply]);
    } catch {
      if (isCurrent()) setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      if (isCurrent()) {
        setIsObjectThinking(false);
        requestInFlightRef.current = false;
      }
    }
  };

  const handleGenerateStory = async () => {
    if (!activeObject || requestInFlightRef.current) return;
    const isCurrent = session.current();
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
      if (!isCurrent()) return;

      noteEngineMode(result.activeMode);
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
      if (isCurrent()) setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      if (isCurrent()) {
        setIsSynthesizing(false);
        requestInFlightRef.current = false;
      }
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

  const handleSaveStoryToCollection = (storyToSave: KeepsakeStory): boolean => {
    const mutation = upsertStoryInCollection(savedStories, storyToSave);
    setSavedStories(mutation.stories);
    setActiveStory(mutation.stories.find((s) => s.id === storyToSave.id) ?? storyToSave);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);

    if (cloudStorySync.isEnabled) void syncQueue.save(storyToSave);
    return mutation.persisted;
  };

  const handleDeleteStoryFromCollection = (storyId: string) => {
    beginSession();
    const mutation = deleteStoryFromCollection(savedStories, storyId);
    setSavedStories(mutation.stories);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);
    setActiveStory(null);
    setView('collection');

    if (cloudStorySync.isEnabled) void syncQueue.remove(storyId);
  };

  const handleOpenSavedStory = (story: KeepsakeStory) => {
    const isCurrent = beginSession();
    setActiveStory(story);
    setChoicesByInterview((prev) => takeStoryChoices(prev, story));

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

    if (story.photoObservations) {
      restoredObject.photoObservations = usablePhotoObservations(story.photoObservations);
    }

    setActiveObject(restoredObject);
    if (story.conversation && story.conversation.length > 0) {
      setMessages(story.conversation);
    } else {
      setMessages([]);
      storyEngine.getOpeningGreeting(restoredObject).then((res) => {
        if (!isCurrent()) return;
        setMessages([
          {
            id: makeId('msg'),
            sender: 'object',
            text: res.data.reply,
            timestamp: story.createdAt,
            photoObservationIds: res.data.photo_detail_ids ?? [],
          },
        ]);
      });
    }

    setView('story-card');
  };

  const hasUnsavedCard = hasUnsavedChanges(activeStory, savedStories);

  // Closing the tab, reloading, and the browser's back button all leave the page.
  useEffect(() => {
    if (!hasUnsavedCard) return;
    const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', askFirst);
    return () => window.removeEventListener('beforeunload', askFirst);
  }, [hasUnsavedCard]);

  const handleNavigate = (target: AppView) => {
    // These pages lead to another card, and then the changes on this one would be gone.
    if (hasUnsavedCard && (target === 'landing' || target === 'choose-object' || target === 'collection')) {
      setLeavingFor(target);
      return;
    }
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

  const handleSaveAndLeave = () => {
    const target = leavingFor;
    setLeavingFor(null);
    if (!activeStory || !target) return;
    // When the browser storage is full, the card page says so.
    setView(handleSaveStoryToCollection(activeStory) ? target : 'story-card');
  };

  const handleLeaveWithoutSaving = () => {
    const target = leavingFor;
    setLeavingFor(null);
    const savedVersion = savedStories.find((s) => s.id === activeStory?.id);
    if (!savedVersion || !target) return;
    setActiveStory(savedVersion);
    setChoicesByInterview((prev) => takeStoryChoices(prev, savedVersion));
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
            aiService={aiService}
            onStartStory={() => setView('choose-object')}
            onQuickSelectObject={(object) => handleStartWithObject(object)}
            onOpenExampleStory={handleOpenExampleStory}
          />
        )}

        {view === 'choose-object' && (
          <ChooseObjectPage
            isLiveMode={isLiveMode}
            aiService={aiService}
            onSelectObject={handleStartWithObject}
          />
        )}

        {view === 'conversation' && activeObject && (
          <ConversationPage
            object={activeObject}
            messages={messages}
            isObjectThinking={isObjectThinking}
            isLookingAtPhoto={isLookingAtPhoto}
            aiRecipient={isLiveMode ? describeAiService(aiService) : null}
            dataNotice={dataNoticeOf(aiService)}
            demoDisclosure={demoDisclosureOf(activeStory)}
            isPhotoNoticeOpen={photoNoticeObject !== null}
            onAnswerPhotoNotice={(usePhoto) => {
              if (photoNoticeObject) void handleStartWithObject(photoNoticeObject, usePhoto);
            }}
            onReviewPhotoDetail={handleReviewPhotoDetail}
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
            onChangeObject={() => handleNavigate('choose-object')}
          />
        )}

        {view === 'story-card' &&
          activeStory?.engineMode === 'fallback-simulation' &&
          !activeStory.isDemo &&
          !activeStory.hasManualEdits && (
            <p className="not-ai-card-note" id="not-ai-card-note" role="status">
              {OWN_SENTENCES_NOTICE}
            </p>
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
            hasUnsavedChanges={hasUnsavedCard}
            storageError={storageError}
            onUpdateStory={handleUpdateActiveStory}
            onSaveToCollection={handleSaveStoryToCollection}
            onDeleteFromCollection={handleDeleteStoryFromCollection}
            onReturnToConversation={() => setView('conversation')}
            onGoToCollection={() => handleNavigate('collection')}
          />
        )}

        {view === 'collection' && (
          <CollectionPage
            stories={savedStories}
            cloudSynced={cloudSyncActive && savedStories.every((s) => s.cloudSyncedAt)}
            onOpenStory={handleOpenSavedStory}
            onStartNewStory={() => setView('choose-object')}
          />
        )}
      </div>

      {leavingFor && (
        <UnsavedChangesDialog
          onSave={handleSaveAndLeave}
          onLeave={handleLeaveWithoutSaving}
          onStay={() => setLeavingFor(null)}
        />
      )}

      <footer className="site-footer">
        <span>Keepsake · Every object has a story. Every story deserves to be remembered.</span>
      </footer>
    </div>
  );
}

export default App;
