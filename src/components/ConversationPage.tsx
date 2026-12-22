import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Feather, Send } from 'lucide-react';
import type {
  ConversationMessage,
  EngineExecutionMode,
  KeepsakeObject,
} from '../types/keepsake';

interface ConversationPageProps {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  isObjectThinking: boolean;
  isSynthesizing: boolean;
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
      return 'Local simulation (fallback)';
    default:
      return 'Local simulation';
  }
}

export function ConversationPage({
  object,
  messages,
  isObjectThinking,
  isSynthesizing,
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
  const [draftInput, setDraftInput] = useState('');
  const [showOverwritePrompt, setShowOverwritePrompt] = useState(false);
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const userTurnCount = messages.filter((m) => m.sender === 'person').length;
  const canGenerateStory = userTurnCount >= 1 && !isObjectThinking && !isSynthesizing;

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isObjectThinking]);

  const handleSend = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = draftInput.trim();
    if (!trimmed || isObjectThinking || isSynthesizing) return;
    setDraftInput('');
    onSendMessage(trimmed);
    setTimeout(() => textareaRef.current?.focus(), 20);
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
              <span>Speaking with you</span>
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
                ? 'Share at least one memory before creating a story'
                : 'Turn your shared memories into a story card'
            }
          >
            <Feather size={15} />
            <span>
              {isSynthesizing
                ? 'Shaping your story...'
                : hasExistingDraft
                  ? 'Rebuild Story Card'
                  : 'Create Story'}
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
              <span>Return to Story Card</span>
            </button>
          )}
        </div>

        {showOverwritePrompt && (
          <div className="overwrite-guard-box" role="alert">
            <p>
              You have manual edits on this story card. Rebuilding from the conversation will
              replace them.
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

        <div className="mode-indicator-row" aria-label="Story engine status">
          <span
            className={`mode-dot ${activeEngineMode === 'live-llm' ? 'live' : 'sim'}`}
            aria-hidden="true"
          />
          <span>{getUnobtrusiveModeLabel(activeEngineMode)}</span>
        </div>
      </aside>

      <section className="dialogue-sheet" aria-label={`Conversation with ${object.name}`}>
        <div className="dialogue-scroll">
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
              {object.name} is listening and remembering...
            </div>
          )}

          <div ref={endOfMessagesRef} />
        </div>

        <form onSubmit={handleSend} className="dialogue-composer">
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

          {userTurnCount >= 3 && !isSynthesizing && (
            <div className="composer-ready-banner">
              <span>
                Whenever you feel ready, there’s enough here for a story—or keep talking as long
                as you like.
              </span>
              <button
                id="composer-generate-story-btn"
                type="button"
                className="btn-secondary"
                style={{ padding: '0.45rem 0.85rem', fontSize: '0.82rem' }}
                onClick={handleRequestGenerateStory}
                disabled={isObjectThinking}
              >
                <Feather size={14} />
                <span>{hasExistingDraft ? 'Update Story' : 'Create Story'}</span>
              </button>
            </div>
          )}

          <div className="composer-row">
            <label
              htmlFor="conversation-reply-input"
              style={{ position: 'absolute', left: '-9999px' }}
            >
              Share your memory with {object.name}
            </label>
            <textarea
              ref={textareaRef}
              id="conversation-reply-input"
              className="textarea-input"
              rows={2}
              placeholder={
                userTurnCount === 0
                  ? 'Answer naturally—a single sentence or a small detail is plenty...'
                  : 'Tell me what comes to mind...'
              }
              value={draftInput}
              onChange={(e) => setDraftInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isObjectThinking || isSynthesizing}
              maxLength={2000}
            />
            <button
              id="send-memory-btn"
              type="submit"
              className="btn-primary"
              style={{ padding: '0.82rem 1.15rem', flexShrink: 0 }}
              disabled={!draftInput.trim() || isObjectThinking || isSynthesizing}
              aria-label="Send reply"
            >
              <Send size={16} />
              <span>Reply</span>
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
