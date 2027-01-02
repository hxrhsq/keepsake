import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Eye, Feather, Send } from 'lucide-react';
import { REPLACE_EDITS_NOTICE } from '../services/beforeWeWrite';
import type {
  ConversationMessage,
  EngineExecutionMode,
  KeepsakeObject,
} from '../types/keepsake';
import { usablePhotoObservations } from '../services/photoObservations';
import { DemoDisclosure } from './DemoDisclosure';

interface ConversationPageProps {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  isObjectThinking: boolean;
  isSynthesizing: boolean;
  isLookingAtPhoto: boolean;
  /** Describes who receives the user's answers, or null when nothing leaves the browser. */
  aiRecipient: string | null;
  /** What the recipient does with the data. */
  dataNotice: string;
  /**
   * What the user must first be told about: the photo and their words, only their words, or
   * that what they said earlier would be sent too.
   */
  openNotice: 'photo' | 'words' | 'earlier-words' | null;
  onAnswerNotice: (answer: 'with-photo' | 'without-photo' | 'without-ai') => void;
  /** Set while the conversation belongs to a made-up example. */
  demoDisclosure: string | null;
  onReviewPhotoDetail: (id: string, status: 'confirmed' | 'dismissed') => void;
  activeEngineMode: EngineExecutionMode;
  calmNotice: string | null;
  hasExistingDraft: boolean;
  hasManualEditsOnDraft: boolean;
  onDismissNotice: () => void;
  onSendMessage: (text: string) => void;
  onGenerateStory: (allowOverwriteManualEdits?: boolean) => void;
  onViewExistingDraft: () => void;
  onChangeObject: () => void;
}

function getUnobtrusiveModeLabel(mode: EngineExecutionMode): string {
  switch (mode) {
    case 'live-llm':
      return 'AI mode';
    case 'fallback-simulation':
      return 'Not written by AI (fallback)';
    default:
      return 'Built-in questions';
  }
}

function describeNotice(about: 'photo' | 'words' | 'earlier-words', recipient: string | null) {
  switch (about) {
    case 'photo':
      return {
        text: `This photo will be sent to ${recipient}, so the object can ask about marks and materials it sees. The AI is never asked to identify people. Your answers are sent to it too.`,
        yes: 'Send photo and start',
        no: 'Start without the photo',
      };
    case 'words':
      return {
        text: `The object’s replies are written by ${recipient}. The object’s name, your note and your answers are sent to it.`,
        yes: 'Start',
        no: 'Start without AI',
      };
    case 'earlier-words':
      return {
        text: `From here, the object’s replies and your next card can be written by ${recipient}. Then it also receives your earlier answers and your note, except what you left out. Nothing from this interview is sent unless you choose it here.`,
        yes: 'Continue with AI',
        no: 'Continue without AI',
      };
  }
}

export function ConversationPage({
  object,
  messages,
  isObjectThinking,
  isSynthesizing,
  isLookingAtPhoto,
  aiRecipient,
  dataNotice,
  openNotice,
  onAnswerNotice,
  demoDisclosure,
  onReviewPhotoDetail,
  activeEngineMode,
  calmNotice,
  hasExistingDraft,
  hasManualEditsOnDraft,
  onDismissNotice,
  onSendMessage,
  onGenerateStory,
  onViewExistingDraft,
  onChangeObject,
}: ConversationPageProps) {
  const isNoticeOpen = openNotice !== null;
  const notice = openNotice && describeNotice(openNotice, aiRecipient);
  const [draftInput, setDraftInput] = useState('');
  const [showOverwritePrompt, setShowOverwritePrompt] = useState(false);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const hasAnsweredHereRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const userTurnCount = messages.filter((m) => m.sender === 'person').length;
  const photoDetails = usablePhotoObservations(object.photoObservations);
  const isComposerDisabled =
    isObjectThinking || isSynthesizing || isNoticeOpen;
  const canGenerateStory = userTurnCount >= 1 && !isObjectThinking && !isSynthesizing;

  // After each turn the reply box is in view with the new question right above it, ready to type.
  // Until the first answer the page stays at the top, where the interview is introduced.
  useEffect(() => {
    if (!hasAnsweredHereRef.current) return;
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    if (!isComposerDisabled) textareaRef.current?.focus({ preventScroll: true });
  }, [messages.length, isComposerDisabled]);

  const handleSend = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = draftInput.trim();
    if (!trimmed || isComposerDisabled) return;
    setDraftInput('');
    hasAnsweredHereRef.current = true;
    onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleRequestGenerateStory = () => {
    if (!canGenerateStory) return;
    if (hasExistingDraft && hasManualEditsOnDraft) {
      setShowOverwritePrompt(true);
      return;
    }
    onGenerateStory(false);
  };

  return (
    <main className="conversation-layout page-transition">
      <aside className="object-presence-rail" aria-label="Selected object">
        <div style={{ marginBottom: '0.7rem' }}>
          <button
            id="change-object-btn"
            type="button"
            className="btn-ghost"
            onClick={onChangeObject}
          >
            <ArrowLeft size={15} />
            <span>Choose another object</span>
          </button>
        </div>

        <div className="presence-mobile-row">
          <div className="presence-photo-wrap">
            <img src={object.imageUrl} alt={object.name} />
          </div>
          <div className="presence-meta">
            <div className="presence-speaking-tag">
              <span className="speaking-dot" />
              <span>Interview in progress</span>
            </div>
            <h1 className="presence-object-title">{object.name}</h1>
            <p className="presence-object-sub">{object.subtitle}</p>
          </div>
        </div>

        <div className="presence-actions">
          <button
            id="generate-story-btn"
            type="button"
            className="btn-terracotta"
            disabled={!canGenerateStory}
            onClick={handleRequestGenerateStory}
            title={
              userTurnCount === 0
                ? 'Answer at least one question first'
                : 'You look over your sentences first, then your story is written'
            }
          >
            <Feather size={15} />
            <span>
              {isSynthesizing
                ? 'Writing your story…'
                : hasExistingDraft
                  ? 'Write my story again'
                  : 'Write my story'}
            </span>
          </button>

          {hasExistingDraft && !isSynthesizing && (
            <button
              id="view-current-draft-btn"
              type="button"
              className="btn-secondary"
              onClick={onViewExistingDraft}
            >
              <BookOpen size={15} />
              <span>Open my card</span>
            </button>
          )}
        </div>

        {showOverwritePrompt && (
          <div className="overwrite-guard-box" role="alert">
            <p>
              {REPLACE_EDITS_NOTICE}
            </p>
            <div className="overwrite-guard-actions">
              <button
                id="confirm-rebuild-story-btn"
                type="button"
                className="btn-terracotta"
                style={{ padding: '0.45rem 0.75rem', fontSize: '0.8rem' }}
                onClick={() => {
                  setShowOverwritePrompt(false);
                  onGenerateStory(true);
                }}
              >
                Replace with New Draft
              </button>
              <button
                id="keep-manual-edits-btn"
                type="button"
                className="btn-secondary"
                style={{ padding: '0.45rem 0.75rem', fontSize: '0.8rem' }}
                onClick={() => {
                  setShowOverwritePrompt(false);
                  onViewExistingDraft();
                }}
              >
                Keep My Edits
              </button>
            </div>
          </div>
        )}

        <p className="rail-truth-note">
          {photoDetails.length > 0
            ? 'Your card is built from what you say here, with photo details kept separate. You can check every line before you keep it.'
            : 'Your card is built from what you say here. You can check every line before you keep it.'}
        </p>

        {/* Before the first message it is not yet decided who asks. In an example nobody did. */}
        {messages.length > 0 && !isNoticeOpen && !demoDisclosure && (
          <div className="mode-indicator-row" aria-label="Story engine status">
            <span
              className={`mode-dot ${activeEngineMode === 'live-llm' ? 'live' : 'sim'}`}
              aria-hidden="true"
            />
            <span>{getUnobtrusiveModeLabel(activeEngineMode)}</span>
          </div>
        )}
      </aside>

      <section className="dialogue-sheet" aria-label={`Conversation with ${object.name}`}>
        <div className="dialogue-scroll">
          <DemoDisclosure text={demoDisclosure} />
          {/* Waits for the first message: until then the app is still asking who would answer. */}
          {!aiRecipient && !demoDisclosure && messages.length > 0 && (
            <p className="ai-disclosure builtin-note" id="builtin-questions-note">
              The object is asking built-in questions, without live AI. What you write is not sent to
              an AI. It becomes your card, in your own words.
            </p>
          )}
          {notice && (
            <section className="photo-panel" aria-labelledby="photo-notice-heading">
              <h2 id="photo-notice-heading" className="photo-panel-heading">
                <Eye size={15} aria-hidden="true" />
                <span>Before we start</span>
              </h2>
              <p className="photo-panel-text">
                {notice.text} {dataNotice}
              </p>
              <div className="photo-panel-actions">
                <button
                  id="use-photo-btn"
                  type="button"
                  className={openNotice === 'earlier-words' ? 'btn-secondary' : 'btn-primary'}
                  onClick={() => onAnswerNotice(openNotice === 'photo' ? 'with-photo' : 'without-photo')}
                >
                  {notice.yes}
                </button>
                <button
                  id="skip-photo-btn"
                  type="button"
                  className="btn-secondary"
                  onClick={() => onAnswerNotice(openNotice === 'photo' ? 'without-photo' : 'without-ai')}
                >
                  {notice.no}
                </button>
              </div>
            </section>
          )}

          {photoDetails.length > 0 && (
            <section className="photo-panel" aria-labelledby="photo-details-heading">
              <h2 id="photo-details-heading" className="photo-panel-heading">
                <Eye size={15} aria-hidden="true" />
                <span>Seen in the photo</span>
              </h2>
              <p className="photo-panel-text">
                An AI noticed these. They are not your words. Mark anything
                it got wrong to remove it.
              </p>
              <ul className="photo-detail-list">
                {photoDetails.map((o) => (
                  <li key={o.id} className="photo-detail">
                    <span className="photo-detail-text">{o.detail}</span>
                    <span className="photo-detail-actions">
                      <button
                        type="button"
                        className="photo-detail-btn"
                        aria-label={`Yes, this is there: ${o.detail}`}
                        aria-pressed={o.status === 'confirmed'}
                        disabled={isComposerDisabled || o.status === 'confirmed'}
                        onClick={() => onReviewPhotoDetail(o.id, 'confirmed')}
                      >
                        {o.status === 'confirmed' ? 'Confirmed' : "It's there"}
                      </button>
                      <button
                        type="button"
                        className="photo-detail-btn"
                        aria-label={`Wrong, remove: ${o.detail}`}
                        disabled={isComposerDisabled}
                        onClick={() => onReviewPhotoDetail(o.id, 'dismissed')}
                      >
                        Wrong
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {messages.map((msg) => (
            <article
              key={msg.id}
              className={`dialogue-turn ${
                msg.sender === 'object' ? 'from-object' : 'from-person'
              }`}
            >
              <div className="dialogue-speaker-label">
                {msg.sender === 'object' ? object.name : 'You'}
              </div>
              <div className="dialogue-text">{msg.text}</div>
            </article>
          ))}

          {isObjectThinking && (
            <div className="thinking-indicator" aria-live="polite">
              {isLookingAtPhoto ? 'Looking at the photo...' : `${object.name} is replying...`}
            </div>
          )}

        </div>

        <form ref={composerRef} onSubmit={handleSend} className="dialogue-composer">
          {calmNotice && (
            <div className="calm-notice-banner" role="status">
              <span>{calmNotice}</span>
              <button
                type="button"
                className="btn-ghost"
                style={{ padding: '0.2rem 0.45rem', fontSize: '0.78rem' }}
                onClick={onDismissNotice}
              >
                Dismiss
              </button>
            </div>
          )}

          {aiRecipient && !isNoticeOpen && (
            <p id="ai-recipient-note" className="ai-disclosure composer-disclosure">
              Your answers are sent to {aiRecipient}, which writes the replies. {dataNotice}
            </p>
          )}

          <div className="composer-row">
            <label
              htmlFor="conversation-reply-input"
              style={{ position: 'absolute', left: '-9999px' }}
            >
              Answer {object.name}
            </label>
            <textarea
              ref={textareaRef}
              id="conversation-reply-input"
              aria-describedby={aiRecipient && !isNoticeOpen ? 'ai-recipient-note' : undefined}
              className="textarea-input"
              rows={2}
              placeholder={
                userTurnCount === 0
                  ? 'Your answer, or “I don’t remember”'
                  : 'Add a detail, or choose “Write my story”'
              }
              value={draftInput}
              onChange={(e) => setDraftInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isComposerDisabled}
              maxLength={2000}
            />
            <button
              id="send-memory-btn"
              type="submit"
              className="btn-primary"
              style={{ padding: '0.82rem 1.15rem', flexShrink: 0 }}
              disabled={!draftInput.trim() || isComposerDisabled}
              aria-label="Send answer"
            >
              <Send size={16} />
              <span>Send</span>
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
