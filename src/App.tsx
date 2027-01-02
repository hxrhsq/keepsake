import { useEffect, useRef, useState } from 'react';
import { BeforeWeWritePage } from './components/BeforeWeWritePage';
import { ChooseObjectPage } from './components/ChooseObjectPage';
import { CollectionPage } from './components/CollectionPage';
import { ConversationPage } from './components/ConversationPage';
import { FamilyArchivePage } from './components/FamilyArchivePage';
import { LandingPage } from './components/LandingPage';
import { LocalAiBar } from './components/LocalAiBar';
import { SiteHeader } from './components/SiteHeader';
import { StoryCardPage } from './components/StoryCardPage';
import { UnsavedChangesDialog } from './components/UnsavedChangesDialog';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from './data/exampleStory';
import { inferArchetypeFromName, SAMPLE_OBJECTS } from './data/sampleObjects';
import { CALM_FALLBACK_NOTICE, hasAnalyzablePhoto, storyEngine } from './services/aiEngine';
import {
  describeAiService,
  isNamedService,
  type AiServiceInfo,
  type AiServiceStatus,
} from './services/aiService';
import {
  interviewKey,
  settledCopyOf,
  takeStoryChoices,
  wordsForReply,
  writeReviewedStory,
} from './services/beforeWeWrite';
import { cloudStorySync } from './services/cloudSync';
import { demoDisclosureOf } from './services/demoLabel';
import { leaveFamily, useFamilyRoute } from './services/familyRoute';
import { OWN_SENTENCES_NOTICE, STANDARD_OPENING } from './services/ownerStory';
import {
  removeDetailFromStory,
  usablePhotoObservations,
  withdrawDismissedDetail,
} from './services/photoObservations';
import { createSessionGuard } from './services/interviewSession';
import { createStorySyncQueue, mergeCloudList, mergeSyncFields } from './services/storySyncQueue';
import {
  deleteStoryFromCollection,
  loadSavedStories,
  pendingDeletes,
  persistSavedStories,
  upsertStoryInCollection,
} from './services/storage';
import { findUnsavedWork, type UnsavedWork } from './services/unsavedWork';
import { addWaitingStory, isSameVersion } from './services/waitingStories';
import type {
  AppView,
  ConversationMessage,
  EngineExecutionMode,
  KeepsakeObject,
  KeepsakeStory,
  PhotoObservation,
  OwnerChoice,
} from './types/keepsake';

/** How long to wait to learn who receives the words before starting without AI. */
const AI_SERVICE_WAIT_MS = 2500;

/** Pages that are not about the current object or card. */
const isOtherPage = (view: AppView) =>
  view === 'landing' || view === 'choose-object' || view === 'collection';

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const familyRoute = useFamilyRoute();
  const isFamilyOpen = familyRoute !== null;
  const [view, setView] = useState<AppView>('landing');
  const viewRef = useRef(view);
  // A finished story that the owner has not seen yet, because they left while it was written.
  // It holds its own conversation, so it can be opened even after another interview began.
  const [waitingStories, setWaitingStories] = useState<KeepsakeStory[]>([]);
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

  // Who would receive the user's words and photo. Undefined while asking the backend.
  const [aiService, setAiService] = useState<AiServiceStatus | undefined>(
    storyEngine.hasBackend ? undefined : 'off'
  );
  // Who receives them in this interview. Null: nobody, it is simulated locally.
  const [interviewService, setInterviewService] = useState<AiServiceInfo | null>(null);
  const wasToldRef = useRef(false);
  const [openNotice, setOpenNotice] = useState<{
    object: KeepsakeObject;
    about: 'photo' | 'words';
    service: AiServiceInfo;
  } | null>(null);
  const [analyzePhoto, setAnalyzePhoto] = useState(true);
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
    }, pendingDeletes)
  );

  // The owner's choices on "Before we write", by interview, so they survive going back.
  const [choicesByInterview, setChoicesByInterview] = useState<Record<string, OwnerChoice[]>>({});
  // How long each interview was when the owner last settled something in it.
  const [reviewedCounts, setReviewedCounts] = useState<Record<string, number>>({});
  const choicesKey = interviewKey(messages);
  const ownerChoices = choicesByInterview[choicesKey] ?? activeStory?.ownerChoices ?? [];

  // What the owner wanted to do when the app asked about unsaved work first.
  const [leaving, setLeaving] = useState<{
    work: UnsavedWork;
    go: () => void;
    toOtherPage: boolean;
  } | null>(null);

  // Prevents accidental duplicate message submissions or overlapping async requests
  const requestInFlightRef = useRef(false);

  useEffect(() => {
    if (!cloudStorySync.isEnabled) return;
    let cancelled = false;

    void syncQueue.retryDeletes();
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

  /** Who receives the words, or null when nobody has been named in time. */
  const askAiService = async (): Promise<AiServiceInfo | null> => {
    const answer = storyEngine.getAiService().then((status) => {
      setAiService(status);
      return isNamedService(status) ? status : null;
    });
    const tooLate = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), AI_SERVICE_WAIT_MS);
    });
    return Promise.race([answer, tooLate]);
  };

  /** From here on the interview's words go to this service, whose notice has been shown. */
  const talkTo = (service: AiServiceInfo | null) => {
    storyEngine.startInterview(service);
    setInterviewService(service);
  };

  useEffect(() => {
    if (view === 'landing' || view === 'choose-object') void askAiService();
  }, [view]);

  useEffect(() => {
    if (view === 'choose-object' && isNamedService(aiService)) wasToldRef.current = true;
  }, [view, aiService]);

  useEffect(() => {
    // On a family page the owner is elsewhere, so a story that finishes meanwhile waits.
    viewRef.current = isFamilyOpen ? 'landing' : view;
  }, [view, isFamilyOpen]);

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
    setOpenNotice(null);
    setCalmNotice(null);
    setStorageError(null);
    talkTo(null);
    return session.begin();
  };

  /** Forgets the current interview and card. What is saved stays saved. */
  const closeInterview = () => {
    beginSession();
    setActiveObject(null);
    setActiveStory(null);
    setMessages([]);
  };

  /** Opens the static example card: one click, no login, no AI call. */
  const handleOpenExampleStory = () => {
    // The owner's saved copy has the same ID, so saving the original would replace it.
    const savedCopy = savedStories.find((s) => s.id === EXAMPLE_STORY.id);
    if (savedCopy) {
      handleOpenSavedStory(savedCopy);
      return;
    }
    void resumeInterview(beginSession());
    setActiveObject(EXAMPLE_OBJECT);
    setActiveStory(EXAMPLE_STORY);
    setMessages(EXAMPLE_STORY.conversation);
    setChoicesByInterview((prev) => takeStoryChoices(prev, EXAMPLE_STORY));
    setView('story-card');
  };

  /** Photo details for a new interview, from the one analysis of this photo. */
  const lookAtPhoto = async (
    object: KeepsakeObject,
    isCurrent: () => boolean
  ): Promise<PhotoObservation[] | undefined> => {
    if (!hasAnalyzablePhoto(object)) return undefined;
    const key = object.imageUrl;
    let attempt = photoAttemptsRef.current.get(key);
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
    if (storyEngine.hasBackend) return;
    setAiService('off');
    setInterviewService(null);
  };

  /** A reopened card: the notice appears by the reply box, before the next answer. */
  const resumeInterview = async (isCurrent: () => boolean) => {
    setActiveEngineMode('contextual-simulation');
    const service = await askAiService();
    if (!service || !isCurrent()) return;
    talkTo(service);
    setActiveEngineMode('live-llm');
  };

  /** `usePhoto` is the user's choice after seeing the photo notice; undefined means not shown yet. */
  const handleStartWithObject = async (
    object: KeepsakeObject,
    { usePhoto, withoutAi = false }: { usePhoto?: boolean; withoutAi?: boolean } = {}
  ) => {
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
      const service = withoutAi ? null : await askAiService();
      if (!isCurrent()) return;
      if (service) {
        const isNewPhoto =
          service.seesPhotos &&
          hasAnalyzablePhoto(object) &&
          !photoAttemptsRef.current.has(object.imageUrl);
        if (usePhoto === undefined && (isNewPhoto || !wasToldRef.current)) {
          setOpenNotice({ object, about: isNewPhoto ? 'photo' : 'words', service });
          return;
        }
        wasToldRef.current = true;
        talkTo(service);
        const observations = usePhoto === false ? undefined : await lookAtPhoto(object, isCurrent);
        if (!isCurrent()) return;
        if (observations) selected = { ...object, photoObservations: observations };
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
        // A dismissed detail can change the card, and the family archive compares versions by this.
        ...(status === 'dismissed' ? { updatedAt: new Date().toISOString() } : {}),
      };
      if (toCheck.length > 0) {
        setCalmNotice(
          `You edited this story card, so it was not changed. It may still mention the detail you removed: “${toCheck[0]}”`
        );
      }
      if (status === 'dismissed' && isCurrentStorySaved) {
        handleSaveStoryToCollection(updated);
      } else {
        changeActiveStory(updated);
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
      const words = wordsForReply(
        { messages: updatedHistory, note: activeObject.userDescription },
        ownerChoices,
        Math.max(
          reviewedCounts[choicesKey] ?? 0,
          activeStory?.ownerChoices ? activeStory.conversation.length : 0
        )
      );
      const result = await storyEngine.generateNextReply({
        object: { ...activeObject, userDescription: words.note },
        messages: words.messages,
        unsentIds: words.unsentIds,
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
      const nowIso = new Date().toISOString();
      const nextStory: KeepsakeStory = {
        ...result.data,
        id: activeStory ? activeStory.id : makeId('story'),
        createdAt: activeStory ? activeStory.createdAt : nowIso,
        updatedAt: nowIso,
      };
      // Someone who went to look at something else is told, not pulled back, and the finished
      // story is kept even if they have begun another interview.
      if (viewRef.current !== 'before-we-write' || !isCurrent()) {
        if (!syncQueue.isRemoved(nextStory.id)) {
          setWaitingStories((waiting) => addWaitingStory(waiting, nextStory));
        }
      }
      if (!isCurrent()) return;

      noteEngineMode(result.activeMode);
      if (result.fallbackNotice) {
        setCalmNotice(result.fallbackNotice);
      }
      setActiveStory(nextStory);
      if (viewRef.current === 'before-we-write') setView('story-card');
    } catch {
      if (isCurrent()) setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      if (isCurrent()) {
        setIsSynthesizing(false);
        requestInFlightRef.current = false;
      }
    }
  };

  /** Changes the open card, and its copy among the waiting stories. */
  const changeActiveStory = (updated: KeepsakeStory) => {
    setWaitingStories((waiting) => waiting.map((s) => (isSameVersion(s, activeStory) ? updated : s)));
    setActiveStory(updated);
  };

  const handleUpdateActiveStory = (updated: KeepsakeStory) => {
    changeActiveStory(updated);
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
    changeActiveStory(mutation.stories.find((s) => s.id === storyToSave.id) ?? storyToSave);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);

    if (cloudStorySync.isConfigured) void syncQueue.save(storyToSave);
    return mutation.persisted;
  };

  const handleDeleteStoryFromCollection = (storyId: string) => {
    closeInterview();
    setWaitingStories((waiting) => waiting.filter((s) => s.id !== storyId));
    const mutation = deleteStoryFromCollection(savedStories, storyId);
    setSavedStories(mutation.stories);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);
    setView('collection');

    // Also when the cloud could not be reached: the queue remembers it for the next visit.
    if (cloudStorySync.isConfigured) void syncQueue.remove(storyId);
  };

  const handleOpenSavedStory = (story: KeepsakeStory) => {
    void resumeInterview(beginSession());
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
      // A fixed greeting: looking at a card must not send anything to the AI.
      setMessages([
        {
          id: makeId('msg'),
          sender: 'object',
          text: STANDARD_OPENING,
          timestamp: story.createdAt,
          photoObservationIds: [],
        },
      ]);
    }

    setView('story-card');
  };

  const stopWaiting = (story: KeepsakeStory) =>
    setWaitingStories((waiting) => waiting.filter((s) => !isSameVersion(s, story)));

  const openWaitingStory = (story: KeepsakeStory) => {
    if (isSameVersion(story, activeStory)) {
      stopWaiting(story);
      setView('story-card');
      return;
    }
    leaveFor(() => {
      stopWaiting(story);
      handleOpenSavedStory(story);
    });
  };

  const hasUnsavedCard = findUnsavedWork(activeStory, [], savedStories) === 'changes';
  // A waiting story stays open to the owner whatever they do next, as if it were saved.
  const unsavedWork = findUnsavedWork(
    activeStory,
    messages,
    waitingStories.some((s) => isSameVersion(s, activeStory)) ? waitingStories : savedStories
  );
  const wouldLoseSomething = unsavedWork !== null || waitingStories.length > 0;

  /** Does something that gives up the current card or interview. Asks first when that loses work. */
  const leaveFor = (go: () => void) => {
    // Answers that are being written into a story are not lost: the finished story waits.
    if (!unsavedWork || (unsavedWork === 'answers' && isSynthesizing)) go();
    else setLeaving({ work: unsavedWork, go, toOtherPage: false });
  };

  // Closing the tab, reloading, and the browser's back button all leave the page.
  useEffect(() => {
    if (!wouldLoseSomething) return;
    const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', askFirst);
    return () => window.removeEventListener('beforeunload', askFirst);
  }, [wouldLoseSomething]);

  const handleNavigate = (target: AppView) => {
    // An unsaved card is asked about when it is left. An interview is not: the page leads back to it.
    if (isOtherPage(target) && !isOtherPage(view) && unsavedWork && unsavedWork !== 'answers') {
      setLeaving({ work: unsavedWork, go: () => setView(target), toOtherPage: true });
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
    if (!activeStory || !leaving) return;
    setLeaving(null);
    if (!handleSaveStoryToCollection(activeStory)) {
      // The browser storage is full, and the card page says so.
      fromFamily(() => setView('story-card'));
      return;
    }
    // The card is safe now. Answers given after it was written may not be.
    const left = findUnsavedWork(activeStory, messages, [activeStory]);
    if (left && !leaving.toOtherPage) setLeaving({ ...leaving, work: left });
    else leaving.go();
  };

  const handleLeaveWithoutSaving = () => {
    if (!leaving) return;
    setLeaving(null);
    closeInterview();
    leaving.go();
  };

  const isCurrentStorySaved = Boolean(
    activeStory && savedStories.some((s) => s.id === activeStory.id)
  );

  const namedService = openNotice?.service ?? interviewService;

  /** The family pages lie over the rest of the app, so going anywhere else leaves them first. */
  const fromFamily = (go: () => void) => {
    if (familyRoute) leaveFamily();
    go();
  };

  return (
    <div className="app-shell">
      {/* DEV is false in every build, so this never reaches the public site. */}
      {import.meta.env.DEV && import.meta.env.VITE_KEEPSAKE_LOCAL_AI && (
        <LocalAiBar
          apiBaseUrl={import.meta.env.VITE_KEEPSAKE_API_BASE_URL}
          isRecording={import.meta.env.VITE_KEEPSAKE_LOCAL_AI === 'recording'}
        />
      )}
      <SiteHeader
        currentView={view}
        savedCount={savedStories.length}
        isFamilyOpen={isFamilyOpen}
        onNavigate={(target) => fromFamily(() => handleNavigate(target))}
      />

      {waitingStories.length > 0 && (
        <div id="story-ready-notice" role="status">
          {waitingStories.map((story) => (
            <div className="calm-notice-banner app-notice" key={story.id}>
              <span>Your story about “{story.objectName}” is ready.</span>
              <button type="button" className="btn-ghost" onClick={() => fromFamily(() => openWaitingStory(story))}>
                Open it
              </button>
            </div>
          ))}
        </div>
      )}
      {unsavedWork && activeObject && (isFamilyOpen || isOtherPage(view)) && (
        <div className="calm-notice-banner app-notice" id="unfinished-notice" role="status">
          <span>
            {unsavedWork === 'answers'
              ? `Your answers about “${activeObject.name}” aren’t in a card yet.`
              : `Your card about “${activeObject.name}” isn’t saved yet.`}
          </span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => fromFamily(() => setView(unsavedWork === 'answers' ? 'conversation' : 'story-card'))}
          >
            {unsavedWork === 'answers' ? 'Back to the interview' : 'Back to the card'}
          </button>
        </div>
      )}

      {familyRoute && (
        <FamilyArchivePage
          route={familyRoute}
          browserStories={savedStories}
          onOpenStory={(story) => leaveFor(() => fromFamily(() => handleOpenSavedStory(story)))}
          onNavigate={(target) => fromFamily(() => handleNavigate(target))}
        />
      )}
      {/* Hidden, not removed: a card that is being edited is still there on the way back. */}
      <div className="main-stage" hidden={isFamilyOpen}>
        {view === 'landing' && (
          <LandingPage
            aiService={aiService}
            onStartStory={() => setView('choose-object')}
            onQuickSelectObject={(object) => leaveFor(() => void handleStartWithObject(object))}
            onOpenExampleStory={() => leaveFor(handleOpenExampleStory)}
          />
        )}

        {view === 'choose-object' && (
          <ChooseObjectPage
            aiService={aiService}
            analyzePhoto={analyzePhoto}
            onChangeAnalyzePhoto={setAnalyzePhoto}
            onSelectObject={(object, usePhoto) =>
              leaveFor(() => void handleStartWithObject(object, { usePhoto }))
            }
          />
        )}

        {view === 'conversation' && activeObject && (
          <ConversationPage
            object={activeObject}
            messages={messages}
            isObjectThinking={isObjectThinking}
            isLookingAtPhoto={isLookingAtPhoto}
            aiRecipient={namedService && describeAiService(namedService)}
            dataNotice={namedService?.dataNotice ?? ''}
            demoDisclosure={demoDisclosureOf(activeStory)}
            openNotice={openNotice?.about ?? null}
            onAnswerNotice={(answer) => {
              if (!openNotice) return;
              void handleStartWithObject(openNotice.object, {
                usePhoto: answer === 'with-photo',
                withoutAi: answer === 'without-ai',
              });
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
              if (!activeStory) return;
              stopWaiting(activeStory);
              setView('story-card');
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
        {view === 'story-card' &&
          cloudSyncActive &&
          isCurrentStorySaved &&
          !hasUnsavedCard &&
          !activeStory?.cloudSyncedAt && (
            <p className="not-ai-card-note" id="not-synced-note" role="status">
              This version is saved on this device only, not in your cloud archive.
            </p>
          )}
        {view === 'story-card' &&
          activeStory?.cloudSyncedAt &&
          aiService === null &&
          !hasUnsavedCard &&
          settledCopyOf(activeStory) !== activeStory && (
            <p className="not-ai-card-note" id="settled-copy-note" role="status">
              Your cloud archive has only the sentences you settled on. What you left out or
              reworded stays in this browser, as you first said it.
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
            onChangeChoices={(choices) => {
              setChoicesByInterview((prev) => ({ ...prev, [choicesKey]: choices }));
              setReviewedCounts((prev) => ({ ...prev, [choicesKey]: messages.length }));
            }}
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
            onOpenStory={(story) => leaveFor(() => handleOpenSavedStory(story))}
            onStartNewStory={() => setView('choose-object')}
          />
        )}
      </div>

      {leaving && (
        <UnsavedChangesDialog
          key={leaving.work}
          work={leaving.work}
          onSave={handleSaveAndLeave}
          onLeave={handleLeaveWithoutSaving}
          onStay={() => setLeaving(null)}
        />
      )}

      <footer className="site-footer">
        <span>Keepsake · Every object has a story. Every story deserves to be remembered.</span>
      </footer>
    </div>
  );
}

export default App;
