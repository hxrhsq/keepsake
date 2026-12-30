import { useCallback, useEffect, useRef, useState } from 'react';
import { ChooseObjectPage } from './components/ChooseObjectPage';
import { CollectionPage } from './components/CollectionPage';
import { ConversationPage } from './components/ConversationPage';
import { FactConfirmationPage } from './components/FactConfirmationPage';
import { LandingPage } from './components/LandingPage';
import { SiteHeader } from './components/SiteHeader';
import { StoryCardPage } from './components/StoryCardPage';
import { inferArchetypeFromName, SAMPLE_OBJECTS } from './data/sampleObjects';
import { CALM_FALLBACK_NOTICE, storyEngine } from './services/aiEngine';
import { cloudStorySync, mergeRemoteStories } from './services/cloudSync';
import {
  clearInterviewDraft,
  loadInterviewDraft,
  saveInterviewDraft,
  type InterviewDraft,
} from './services/draftStore';
import {
  applyFactDecisions,
  buildFactConfirmationItems,
  EMPTY_FACT_DECISIONS,
  markFactsConfirmed,
  normalizeFactValue,
} from './services/factConfirmation';
import { buildConversationMemoryState } from './services/memoryExtractor';
import {
  deleteStoryFromCollection,
  formatEditorialDate,
  loadDeletionTombstones,
  loadSavedStories,
  mergeImportedStories,
  mergeStorySyncMetadata,
  persistSavedStories,
  upsertStoryInCollection,
} from './services/storage';
import type {
  AppView,
  CloudSyncStatus,
  ConfirmedMemoryRecord,
  ConversationMessage,
  EngineExecutionMode,
  FactDecisions,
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
  const [factGateRecord, setFactGateRecord] = useState<ConfirmedMemoryRecord | null>(null);
  const [factDecisions, setFactDecisions] = useState<FactDecisions>(EMPTY_FACT_DECISIONS);
  const [resumeDraft, setResumeDraft] = useState<InterviewDraft | null>(null);
  const [activeEngineMode, setActiveEngineMode] = useState<EngineExecutionMode>(
    storyEngine.configuredMode
  );
  const [calmNotice, setCalmNotice] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatus>(() =>
    cloudStorySync.isEnabled ? 'syncing' : 'off'
  );

  // Prevents accidental duplicate message submissions or overlapping async requests
  const requestInFlightRef = useRef(false);
  const savedStoriesRef = useRef<KeepsakeStory[]>(savedStories);
  // Monotonic sequence per story so late cloud-save responses never clobber newer saves.
  const saveSeqRef = useRef(new Map<string, number>());
  // Once the interview is safely in My Keepsakes we stop re-writing the recovery draft.
  const skipDraftRef = useRef(false);

  const applySyncMetadata = useCallback(
    (
      storyId: string,
      fields: {
        cloudImageKey?: string;
        cloudImageDataSignature?: string;
        cloudSyncedAt?: string;
      }
    ) => {
      const mutation = mergeStorySyncMetadata(storyId, fields);
      savedStoriesRef.current = mutation.stories;
      setSavedStories(mutation.stories);
      setActiveStory((curr) =>
        curr && curr.id === storyId ? { ...curr, ...fields } : curr
      );
    },
    []
  );

  useEffect(() => {
    if (!cloudStorySync.isEnabled) return;
    let cancelled = false;

    const runInitialSync = async () => {
      const remoteStories = await cloudStorySync.listStories();
      if (cancelled) return;
      if (!remoteStories) {
        setCloudSyncStatus(cloudStorySync.isEnabled ? 'error' : 'off');
        return;
      }

      const merge = mergeRemoteStories(
        savedStoriesRef.current,
        remoteStories,
        loadDeletionTombstones()
      );
      savedStoriesRef.current = merge.stories;
      setSavedStories(merge.stories);
      persistSavedStories(merge.stories);
      setCloudSyncStatus('synced');

      // Sequential follow-ups stay well below per-IP API throttling.
      for (const storyId of merge.toRedeleteIds) {
        if (cancelled) return;
        await cloudStorySync.deleteStory(storyId);
      }
      for (const item of merge.toUpload) {
        if (cancelled) return;
        const res = await cloudStorySync.saveStory(item);
        if (res.synced && !cancelled) {
          applySyncMetadata(item.id, {
            cloudImageKey: res.cloudImageKey,
            cloudImageDataSignature: res.cloudImageDataSignature,
            cloudSyncedAt: res.cloudSyncedAt,
          });
        }
      }
    };

    void runInitialSync().catch(() => {
      if (!cancelled) {
        setCloudSyncStatus(cloudStorySync.isEnabled ? 'error' : 'off');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [applySyncMetadata]);

  // Offer to resume an interview that was interrupted by a refresh or a closed tab.
  useEffect(() => {
    let cancelled = false;
    void loadInterviewDraft().then((draft) => {
      if (!cancelled && draft) setResumeDraft(draft);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced draft autosave (IndexedDB) so a refresh never loses an in-progress interview.
  useEffect(() => {
    if (!activeObject || messages.length === 0 || skipDraftRef.current) return;
    const timer = window.setTimeout(() => {
      void saveInterviewDraft({
        object: activeObject,
        messages,
        activeStory,
        factDecisions,
        updatedAt: new Date().toISOString(),
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeObject, messages, activeStory, factDecisions]);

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
      case 'fact-confirm':
        document.title = 'Confirm the Facts — Keepsake';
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

  const hasUnsavedInterview =
    messages.length > 0 &&
    !(activeStory && savedStories.some((s) => s.id === activeStory.id));

  const handleStartWithObject = async (selected: KeepsakeObject) => {
    if (requestInFlightRef.current) return;
    if (
      hasUnsavedInterview &&
      !window.confirm(
        'Start a new interview? Your current conversation is not in My Keepsakes yet and will be replaced.'
      )
    ) {
      return;
    }

    requestInFlightRef.current = true;

    setActiveObject(selected);
    setActiveStory(null);
    setFactGateRecord(null);
    setFactDecisions(EMPTY_FACT_DECISIONS);
    setMessages([]);
    setCalmNotice(null);
    setStorageError(null);
    setIsObjectThinking(true);
    setView('conversation');
    skipDraftRef.current = false;
    setResumeDraft(null);
    void clearInterviewDraft();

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
    skipDraftRef.current = false;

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

  /** Stage A only: extract the traceable facts and show them for owner confirmation. */
  const handleGenerateStory = async (allowOverwriteManualEdits = false) => {
    if (!activeObject || requestInFlightRef.current) return;

    // Never recompile over manual edits without explicit consent—just show the card.
    if (activeStory?.hasManualEdits && !allowOverwriteManualEdits) {
      setView('story-card');
      return;
    }

    requestInFlightRef.current = true;
    setIsSynthesizing(true);
    setCalmNotice(null);

    try {
      const extraction = await storyEngine.extractConfirmedMemory({
        object: activeObject,
        messages,
      });
      setActiveEngineMode(extraction.activeMode);
      if (extraction.fallbackNotice) {
        setCalmNotice(extraction.fallbackNotice);
      }
      setFactGateRecord(extraction.data);
      setView('fact-confirm');
    } catch {
      setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      setIsSynthesizing(false);
      requestInFlightRef.current = false;
    }
  };

  /** Stage B: write the card from the facts the owner just reviewed and confirmed. */
  const handleConfirmFacts = async (decisions: FactDecisions) => {
    if (!activeObject || !factGateRecord || requestInFlightRef.current) return;

    requestInFlightRef.current = true;
    setIsSynthesizing(true);
    setFactDecisions(decisions);

    try {
      const confirmedAt = new Date().toISOString();
      const effectiveRecord = markFactsConfirmed(
        applyFactDecisions(factGateRecord, decisions),
        confirmedAt
      );
      const result = await storyEngine.synthesizeStoryFromRecord({
        object: activeObject,
        messages,
        memoryRecord: effectiveRecord,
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
        hasManualEdits: false,
        factDecisions: decisions,
        factConfirmedAt: confirmedAt,
      };
      setActiveStory(nextStory);
      setFactGateRecord(null);
      setView('story-card');
    } catch {
      setCalmNotice(CALM_FALLBACK_NOTICE);
    } finally {
      setIsSynthesizing(false);
      requestInFlightRef.current = false;
    }
  };

  const handleUpgradeFact = (value: string) => {
    const norm = normalizeFactValue(value);
    if (!norm || factDecisions.upgraded.includes(norm)) return;

    const next: FactDecisions = {
      excluded: factDecisions.excluded.filter((v) => v !== norm),
      upgraded: [...factDecisions.upgraded, norm],
    };
    setFactDecisions(next);
    setActiveStory((curr) =>
      curr
        ? {
            ...curr,
            memoryRecord: curr.memoryRecord
              ? applyFactDecisions(curr.memoryRecord, next)
              : curr.memoryRecord,
            factDecisions: next,
            updatedAt: new Date().toISOString(),
          }
        : curr
    );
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
    // Explicit save gets a fresh updatedAt so local intent wins last-write-wins merge.
    const storyToPersist: KeepsakeStory = {
      ...storyToSave,
      updatedAt: new Date().toISOString(),
    };
    const mutation = upsertStoryInCollection(storyToPersist);
    savedStoriesRef.current = mutation.stories;
    setSavedStories(mutation.stories);
    setActiveStory(storyToPersist);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);

    // The interview is now safely archived, so the recovery draft is no longer needed.
    skipDraftRef.current = true;
    setResumeDraft(null);
    void clearInterviewDraft();

    if (cloudStorySync.isEnabled) {
      const seq = (saveSeqRef.current.get(storyToPersist.id) ?? 0) + 1;
      saveSeqRef.current.set(storyToPersist.id, seq);
      setCloudSyncStatus('syncing');

      void cloudStorySync
        .saveStory(storyToPersist)
        .then((res) => {
          // Ignore responses superseded by a newer save (or a deletion) of this story.
          if (seq !== saveSeqRef.current.get(storyToPersist.id)) return;
          if (!res.synced) {
            setCloudSyncStatus(cloudStorySync.isEnabled ? 'error' : 'off');
            return;
          }
          setCloudSyncStatus('synced');
          applySyncMetadata(storyToPersist.id, {
            cloudImageKey: res.cloudImageKey,
            cloudImageDataSignature: res.cloudImageDataSignature,
            cloudSyncedAt: res.cloudSyncedAt,
          });
        })
        .catch(() => {
          if (seq === saveSeqRef.current.get(storyToPersist.id)) {
            setCloudSyncStatus(cloudStorySync.isEnabled ? 'error' : 'off');
          }
        });
    }
  };

  const handleDeleteStoryFromCollection = (storyId: string) => {
    const existing = savedStoriesRef.current.find((s) => s.id === storyId);
    // Invalidate any in-flight save so a late response cannot re-apply metadata.
    saveSeqRef.current.set(storyId, (saveSeqRef.current.get(storyId) ?? 0) + 1);

    const mutation = deleteStoryFromCollection(storyId);
    savedStoriesRef.current = mutation.stories;
    setSavedStories(mutation.stories);
    setStorageError(mutation.persisted ? null : mutation.error ?? null);
    if (activeStory?.id === storyId) {
      setActiveStory(null);
      setFactGateRecord(null);
      skipDraftRef.current = true;
      void clearInterviewDraft();
    }
    setView('collection');

    if (cloudStorySync.isEnabled) {
      void cloudStorySync
        .deleteStory(storyId, existing?.cloudImageKey)
        .then((ok) => {
          if (!ok && cloudStorySync.isEnabled) setCloudSyncStatus('error');
        })
        .catch(() => {
          if (cloudStorySync.isEnabled) setCloudSyncStatus('error');
        });
    }
  };

  const handleOpenSavedStory = (story: KeepsakeStory) => {
    setActiveStory(story);
    setFactGateRecord(null);
    setFactDecisions(story.factDecisions ?? EMPTY_FACT_DECISIONS);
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

  const handleResumeDraft = () => {
    if (!resumeDraft) return;
    setActiveObject(resumeDraft.object);
    setMessages(resumeDraft.messages);
    setActiveStory(resumeDraft.activeStory);
    setFactGateRecord(null);
    setFactDecisions(resumeDraft.factDecisions ?? EMPTY_FACT_DECISIONS);
    setCalmNotice(null);
    setStorageError(null);
    skipDraftRef.current = false;
    setResumeDraft(null);
    setView(resumeDraft.activeStory ? 'story-card' : 'conversation');
  };

  const handleDiscardDraft = () => {
    setResumeDraft(null);
    void clearInterviewDraft();
  };

  const handleImportStories = (imported: KeepsakeStory[]) => {
    const result = mergeImportedStories(imported);
    savedStoriesRef.current = result.stories;
    setSavedStories(result.stories);
    setStorageError(result.persisted ? null : result.error ?? null);
    return {
      imported: result.imported,
      updated: result.updated,
      skipped: result.skipped,
    };
  };

  const handleNavigate = (target: AppView) => {
    if (target === 'conversation' && !activeObject) {
      setView('choose-object');
      return;
    }
    if (target === 'fact-confirm' && !factGateRecord) {
      setView('conversation');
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

  const resumeAnswerCount = resumeDraft
    ? resumeDraft.messages.filter((m) => m.sender === 'person').length
    : 0;

  return (
    <div className="app-shell">
      <SiteHeader
        currentView={view}
        savedCount={savedStories.length}
        onNavigate={handleNavigate}
      />

      <div className="main-stage">
        {resumeDraft && (view === 'landing' || view === 'choose-object') && (
          <div className="draft-resume-banner" role="status">
            <div className="draft-resume-text">
              <strong>Unfinished interview</strong>
              <span>
                {' '}
                — {resumeDraft.object.name}, {resumeAnswerCount} answer
                {resumeAnswerCount === 1 ? '' : 's'} saved in this browser on{' '}
                {formatEditorialDate(resumeDraft.updatedAt)}.
              </span>
            </div>
            <div className="draft-resume-actions">
              <button
                id="resume-draft-btn"
                type="button"
                className="btn-primary"
                onClick={handleResumeDraft}
              >
                Resume
              </button>
              <button
                id="discard-draft-btn"
                type="button"
                className="btn-ghost"
                onClick={handleDiscardDraft}
              >
                Discard
              </button>
            </div>
          </div>
        )}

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
            activeEngineMode={activeEngineMode}
            calmNotice={calmNotice}
            hasExistingDraft={Boolean(activeStory)}
            hasManualEditsOnDraft={Boolean(activeStory?.hasManualEdits)}
            onDismissNotice={() => setCalmNotice(null)}
            onSendMessage={handleSendUserMessage}
            onGenerateStory={handleGenerateStory}
            onViewExistingDraft={() => {
              if (activeStory) setView('story-card');
            }}
            onChangeObject={() => setView('choose-object')}
          />
        )}

        {view === 'fact-confirm' && activeObject && factGateRecord && (
          <FactConfirmationPage
            object={activeObject}
            items={buildFactConfirmationItems(factGateRecord, messages, factDecisions)}
            droppedUnverified={factGateRecord.verificationNotes?.droppedUnverified ?? []}
            demotedToUncertain={factGateRecord.verificationNotes?.demotedToUncertain ?? []}
            isCompiling={isSynthesizing}
            notice={calmNotice}
            onConfirm={(decisions) => void handleConfirmFacts(decisions)}
            onBackToConversation={() => setView('conversation')}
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
            onUpgradeFact={handleUpgradeFact}
          />
        )}

        {view === 'collection' && (
          <CollectionPage
            stories={savedStories}
            cloudSyncStatus={cloudSyncStatus}
            onOpenStory={handleOpenSavedStory}
            onStartNewStory={() => setView('choose-object')}
            onImportStories={handleImportStories}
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
