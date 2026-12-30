import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Feather, Mic, MicOff, Send, Volume2, VolumeX } from 'lucide-react';
import {
  createSpeechSession,
  grantVoiceConsent,
  hasVoiceConsent,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mergeTranscript,
  speakText,
  stopSpeaking,
} from '../services/speech';
import type { SpeechSession } from '../services/speech';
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
  const [isListening, setIsListening] = useState(false);
  const [readQuestionsAloud, setReadQuestionsAloud] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [showVoiceConsent, setShowVoiceConsent] = useState(false);
  const [speechInputSupported] = useState(() => isSpeechRecognitionSupported());
  const [speechOutputSupported] = useState(() => isSpeechSynthesisSupported());
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const speechSessionRef = useRef<SpeechSession | null>(null);
  const speechBaseRef = useRef('');
  const spokenMessageIdRef = useRef<string | null>(null);

  const userTurnCount = messages.filter((m) => m.sender === 'person').length;
  const canGenerateStory = userTurnCount >= 1 && !isObjectThinking && !isSynthesizing;

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isObjectThinking]);

  // Voice is always optional: release the microphone and any playback on unmount.
  useEffect(() => {
    return () => {
      speechSessionRef.current?.stop();
      speechSessionRef.current = null;
      stopSpeaking();
    };
  }, []);

  // Read each new object question aloud, at most once per message.
  useEffect(() => {
    if (!readQuestionsAloud || !speechOutputSupported) return;

    let latestObjectMessage: ConversationMessage | null = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].sender === 'object') {
        latestObjectMessage = messages[i];
        break;
      }
    }

    if (!latestObjectMessage || spokenMessageIdRef.current === latestObjectMessage.id) return;
    spokenMessageIdRef.current = latestObjectMessage.id;
    speakText(latestObjectMessage.text);
  }, [messages, readQuestionsAloud, speechOutputSupported]);

  const stopListening = () => {
    speechSessionRef.current?.stop();
    speechSessionRef.current = null;
    setIsListening(false);
  };

  const startListening = () => {
    if (!speechInputSupported || isObjectThinking || isSynthesizing) return;
    speechBaseRef.current = draftInput;
    setVoiceNotice(null);

    const session = createSpeechSession({
      onTranscript: (text, isFinal) => {
        if (isFinal) {
          speechBaseRef.current = mergeTranscript(speechBaseRef.current, text);
          setDraftInput(speechBaseRef.current);
        } else {
          setDraftInput(mergeTranscript(speechBaseRef.current, text));
        }
      },
      onError: (message) => {
        setVoiceNotice(message);
        stopListening();
      },
      onEnd: () => {
        speechSessionRef.current = null;
        setIsListening(false);
      },
    });

    if (!session) {
      setVoiceNotice('Speech input is not available in this browser. You can keep typing.');
      return;
    }

    speechSessionRef.current = session;
    setIsListening(true);
  };

  const handleVoiceButtonClick = () => {
    if (isListening) {
      stopListening();
      return;
    }
    if (hasVoiceConsent()) {
      startListening();
      return;
    }
    setShowVoiceConsent(true);
  };

  const handleToggleReadAloud = () => {
    if (readQuestionsAloud) {
      stopSpeaking();
      setReadQuestionsAloud(false);
      return;
    }
    setReadQuestionsAloud(true);
  };

  const handleSend = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = draftInput.trim();
    if (!trimmed || isObjectThinking || isSynthesizing) return;
    if (isListening) stopListening();
    speechBaseRef.current = '';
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
                ? 'Share at least one answer before compiling your story card'
                : 'Compile confirmed details into an archival story card'
            }
          >
            <Feather size={15} />
            <span>
              {isSynthesizing
                ? 'Compiling card...'
                : hasExistingDraft
                  ? 'Recompile Story Card'
                  : 'Compile Story Card'}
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
              <span>Open Story Card</span>
            </button>
          )}

          {speechOutputSupported && (
            <button
              id="toggle-read-aloud-btn"
              type="button"
              className="btn-ghost"
              aria-pressed={readQuestionsAloud}
              onClick={handleToggleReadAloud}
            >
              {readQuestionsAloud ? <VolumeX size={15} /> : <Volume2 size={15} />}
              <span>{readQuestionsAloud ? 'Stop reading aloud' : 'Read questions aloud'}</span>
            </button>
          )}
        </div>

        {showOverwritePrompt && (
          <div className="overwrite-guard-box" role="alert">
            <p>
              You have manual edits on this story card. Recompiling from the interview will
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

        <p className="rail-truth-note">
          Only details you confirm here will be included—nothing is invented.
        </p>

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
              {object.name} is replying...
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
              className="textarea-input"
              rows={2}
              placeholder={
                userTurnCount === 0
                  ? 'Type a sentence or a quick detail—or say "I don\'t remember"...'
                  : 'Add a detail, or compile your card whenever you\'re ready...'
              }
              value={draftInput}
              onChange={(e) => {
                setDraftInput(e.target.value);
                // Keep the spoken-text anchor in sync when the user types mid-recording.
                if (isListening) speechBaseRef.current = e.target.value;
              }}
              onKeyDown={handleKeyDown}
              disabled={isObjectThinking || isSynthesizing}
              maxLength={2000}
            />
            {speechInputSupported && (
              <button
                id="voice-input-btn"
                type="button"
                className={`btn-secondary${isListening ? ' voice-listening' : ''}`}
                style={{ padding: '0.82rem 0.95rem', flexShrink: 0 }}
                onClick={handleVoiceButtonClick}
                disabled={isObjectThinking || isSynthesizing}
                aria-pressed={isListening}
                aria-label={isListening ? 'Stop speaking' : 'Speak your answer'}
              >
                {isListening ? <MicOff size={16} /> : <Mic size={16} />}
                <span>{isListening ? 'Stop' : 'Speak'}</span>
              </button>
            )}
            <button
              id="send-memory-btn"
              type="submit"
              className="btn-primary"
              style={{ padding: '0.82rem 1.15rem', flexShrink: 0 }}
              disabled={!draftInput.trim() || isObjectThinking || isSynthesizing}
              aria-label="Send answer"
            >
              <Send size={16} />
              <span>Send</span>
            </button>
          </div>

          {showVoiceConsent && (
            <div className="voice-consent-box" role="alert">
              <p>
                Speaking uses your browser&apos;s built-in speech recognition. Keepsake does not
                record or upload audio, but your browser vendor (for example Google in Chrome)
                may process the audio on its own servers. You can keep typing instead.
              </p>
              <div className="voice-consent-actions">
                <button
                  id="voice-consent-accept-btn"
                  type="button"
                  className="btn-terracotta"
                  onClick={() => {
                    grantVoiceConsent();
                    setShowVoiceConsent(false);
                    startListening();
                  }}
                >
                  Start speaking
                </button>
                <button
                  id="voice-consent-cancel-btn"
                  type="button"
                  className="btn-ghost"
                  onClick={() => setShowVoiceConsent(false)}
                >
                  Keep typing
                </button>
              </div>
            </div>
          )}

          {isListening && (
            <p className="voice-notice" role="status">
              Listening… your words appear in the box above. Edit anything before sending.
            </p>
          )}

          {voiceNotice && (
            <p className="voice-notice" role="status">
              {voiceNotice}
            </p>
          )}
        </form>
      </section>
    </main>
  );
}
