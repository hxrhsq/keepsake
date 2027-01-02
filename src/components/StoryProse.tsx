import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import type { TraceQuote, TracedSentence, TracedStory } from '../services/storyTrace';
import './StoryProse.css';

interface StoryProseProps {
  traced: TracedStory;
  isDemo: boolean;
  onEditCard: () => void;
}

/**
 * The introduction and body of a story card. Each sentence is a toggle that opens
 * the owner's own words right below it.
 */
export function StoryProse({ traced, isDemo, onEditCard }: StoryProseProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const baseId = useId();
  const sentenceRefs = useRef(new Map<string, HTMLElement>());
  const noteRef = useRef<HTMLElement>(null);
  const topBeforeToggle = useRef<number | null>(null);

  const toggle = (key: string) => {
    topBeforeToggle.current = sentenceRefs.current.get(key)?.getBoundingClientRect().top ?? null;
    setOpenKey((current) => (current === key ? null : key));
  };

  const close = () => {
    if (!openKey) return;
    sentenceRefs.current.get(openKey)?.focus();
    setOpenKey(null);
  };

  // Closing a note higher up must not move the sentence that was just selected,
  // and the new note should be visible without scrolling.
  useLayoutEffect(() => {
    const before = topBeforeToggle.current;
    topBeforeToggle.current = null;
    if (!openKey || before === null) return;
    const now = sentenceRefs.current.get(openKey)?.getBoundingClientRect().top ?? before;
    if (Math.abs(now - before) > 1) window.scrollBy({ top: now - before, behavior: 'instant' });
    noteRef.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [openKey]);

  const renderSentence = (sentence: TracedSentence, key: string) => {
    const isOpen = openKey === key;
    const { kind } = sentence.trace;
    const needsReview = kind === 'unsupported' && sentence.reason !== 'object-name';
    const look = kind === 'unsupported' && !needsReview ? 'plain' : kind;
    const status = needsReview ? `${baseId}-review` : kind === 'edited' ? `${baseId}-edited` : undefined;
    return (
      <Fragment key={key}>
        <span
          ref={(element) => {
            if (element) sentenceRefs.current.set(key, element);
            else sentenceRefs.current.delete(key);
          }}
          role="button"
          tabIndex={0}
          className={`story-sentence story-sentence-${look}`}
          aria-expanded={isOpen}
          aria-controls={isOpen ? `${baseId}-note` : undefined}
          aria-describedby={status}
          onClick={() => {
            // Selecting text with the mouse is not a request to open the note.
            if (window.getSelection()?.isCollapsed === false) return;
            toggle(key);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (!event.repeat) toggle(key);
          }}
        >
          {sentence.trace.sentence}
        </span>
        {isOpen && (
          <SourceNote
            id={`${baseId}-note`}
            noteRef={noteRef}
            sentence={sentence}
            isDemo={isDemo}
            mayBeEarlierEdit={traced.hasUnknownEdits}
            hasConversation={traced.hasConversation}
            onClose={close}
            onEditCard={onEditCard}
          />
        )}{' '}
      </Fragment>
    );
  };

  const hasOpenableSentence = traced.blocks.some((block) => block.sentences.length > 0);

  return (
    <div
      className="story-traced"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      {hasOpenableSentence && (
        <p className="story-trace-hint" id="story-trace-hint">
          <Quote size={14} aria-hidden="true" />
          <span>
            {isDemo
              ? 'Select any underlined sentence to see the words behind it.'
              : 'Select any sentence to see your own words behind it.'}
          </span>
        </p>
      )}
      <span id={`${baseId}-review`} hidden>
        No source found
      </span>
      <span id={`${baseId}-edited`} hidden>
        Edited by you
      </span>

      {traced.blocks.map((block, blockIndex) => (
        <div
          key={blockIndex}
          className={block.kind === 'introduction' ? 'story-card-intro' : 'story-prose story-paragraph'}
        >
          {block.fallbackLabel ? (
            <>
              <span className="provenance-label">{block.fallbackLabel}</span> {block.text}
            </>
          ) : (
            block.sentences.map((sentence, i) => renderSentence(sentence, `${blockIndex}-${i}`))
          )}
        </div>
      ))}
    </div>
  );
}

const REVIEW_ADVICE = 'Please check it, and edit it if it isn’t right.';

function explainMissingSource(sentence: TracedSentence, hasConversation: boolean): string {
  if (!hasConversation) return 'This card has no saved conversation to check against.';
  switch (sentence.reason) {
    case 'object-name':
      return 'This line only names the object, so there is no quote behind it.';
    case 'uncertain':
      return `You weren’t sure about this, but the sentence states it as fact. ${REVIEW_ADVICE}`;
    case 'corrected':
      return `You corrected a detail in this sentence during the conversation. ${REVIEW_ADVICE}`;
    case 'separate':
      return `You used these words, but never together in one answer, so they don’t show that this happened. ${REVIEW_ADVICE}`;
    case 'different':
      return `Your answers use these words, but may say something different. ${REVIEW_ADVICE}`;
    default: {
      const words = sentence.missingWords.slice(0, 4).map((word) => `“${word}”`);
      return words.length > 0
        ? `Keepsake couldn’t find ${words.join(', ')} in what you said. ${REVIEW_ADVICE}`
        : `Keepsake couldn’t match this sentence to anything you said. ${REVIEW_ADVICE}`;
    }
  }
}

interface SourceNoteProps {
  id: string;
  noteRef: React.RefObject<HTMLElement | null>;
  sentence: TracedSentence;
  isDemo: boolean;
  mayBeEarlierEdit: boolean;
  hasConversation: boolean;
  onClose: () => void;
  onEditCard: () => void;
}

function SourceNote({
  id,
  noteRef,
  sentence,
  isDemo,
  mayBeEarlierEdit,
  hasConversation,
  onClose,
  onEditCard,
}: SourceNoteProps) {
  const { kind } = sentence.trace;
  const isObjectName = sentence.reason === 'object-name';
  const quotesHeading = isDemo ? 'From the sample conversation' : 'You said';
  const heading =
    kind === 'said'
      ? quotesHeading
      : kind === 'photo'
        ? 'Seen in the photo'
        : kind === 'edited'
          ? 'Edited by you'
          : isObjectName
            ? 'The object’s name'
            : 'No source found';

  return (
    <aside ref={noteRef} id={id} className={`source-note source-note-${isObjectName ? 'plain' : kind}`} aria-label={heading}>
      <div className="source-note-heading">{heading}</div>

      {sentence.photos.map((photo) => (
        <div key={photo.id} className="source-note-quote">
          <p>{photo.detail}</p>
          <p className="source-note-remark">
            {photo.status === 'confirmed'
              ? 'You confirmed this detail.'
              : 'Keepsake noticed this in the photo. You haven’t confirmed it.'}
          </p>
        </div>
      ))}

      {kind === 'photo' && sentence.quotes.length > 0 && (
        <div className="source-note-heading">{quotesHeading}</div>
      )}
      {sentence.quotes.map((quote) => (
        <SourceQuote key={quote.messageId} quote={quote} />
      ))}

      {kind === 'edited' && <p>You changed this sentence, so it no longer has a quote from the conversation.</p>}
      {kind === 'unsupported' && (
        <>
          <p>
            {explainMissingSource(sentence, hasConversation)}
            {mayBeEarlierEdit && !isObjectName && ' You edited this card before, so these may be your own words.'}
          </p>
          {!isObjectName && !isDemo && (
            <button type="button" className="source-note-edit" onClick={onEditCard}>
              Edit this card
            </button>
          )}
        </>
      )}

      <button type="button" className="source-note-close" aria-label="Close note" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </button>
    </aside>
  );
}

function SourceQuote({ quote }: { quote: TraceQuote }) {
  return (
    <div className="source-note-quote">
      <blockquote>
        {quote.parts.map((part, i) =>
          part.highlighted ? <mark key={i}>{part.text}</mark> : <Fragment key={i}>{part.text}</Fragment>
        )}
      </blockquote>
      {quote.correctedLater && (
        <p className="source-note-remark">
          Corrected later: “{quote.correctedLater.from}” became “{quote.correctedLater.to}”.
        </p>
      )}
      {quote.isCorrection && <p className="source-note-remark">This is the correction.</p>}
      {quote.isUncertain && <p className="source-note-remark">Said with some doubt.</p>}
    </div>
  );
}
