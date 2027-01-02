import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import { STOPWORDS } from '../services/evidence';
import type { CheckReason, ClosestStatement } from '../services/ownerWords';
import type { TracedSentence, TracedStory } from '../services/storyTrace';
import './StoryProse.css';

interface StoryProseProps {
  traced: TracedStory;
  isDemo: boolean;
  onEditCard: () => void;
}

/**
 * The introduction and body of a story card. Each sentence is a toggle that opens the
 * owner's own words right below it, for the reader to compare.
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
    const look = sentence.needsCheck ? 'check' : kind === 'edited' || sentence.isObjectName ? 'quiet' : 'quoted';
    const hints = [
      sentence.needsCheck && `${baseId}-check`,
      kind === 'edited' && `${baseId}-edited`,
      kind === 'photo' && `${baseId}-photo`,
    ].filter(Boolean);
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
          aria-describedby={hints.join(' ') || undefined}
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

  return (
    <div
      className="story-traced"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      {traced.blocks.length > 0 && (
        <p className="story-trace-hint" id="story-trace-hint">
          <Quote size={14} aria-hidden="true" />
          <span>
            {isDemo
              ? 'Select any sentence to compare it with the sample conversation.'
              : 'Select any sentence to compare it with what you said.'}
          </span>
        </p>
      )}
      <span id={`${baseId}-check`} hidden>
        Please check
      </span>
      <span id={`${baseId}-edited`} hidden>
        Edited by you
      </span>
      <span id={`${baseId}-photo`} hidden>
        Seen in the photo
      </span>

      {traced.blocks.map((block, blockIndex) => (
        <div
          key={blockIndex}
          className={block.kind === 'introduction' ? 'story-card-intro' : 'story-prose story-paragraph'}
        >
          {block.sentences.map((sentence, i) => renderSentence(sentence, `${blockIndex}-${i}`))}
        </div>
      ))}
    </div>
  );
}

/** Most useful explanation first. */
const EXPLANATIONS: Array<[CheckReason, string]> = [
  ['correction', 'You corrected something here or later on.'],
  ['doubt', 'You may have been unsure, or repeating what someone else said or thought.'],
  ['negation', 'A word such as “not” or “only” nearby may change the meaning.'],
  ['several-quotes', 'This sentence joins things you said separately.'],
  ['new-words', 'It is worded differently from the quote.'],
  ['reordered', 'The words are in a different order, or some are left out.'],
  ['several', 'More than one person, place or number could be meant.'],
];

function explainCheck(closest: ClosestStatement): string {
  const newWords = closest.newWords.filter((word) => !STOPWORDS.has(word)).slice(0, 4);
  return EXPLANATIONS.filter(([reason]) => closest.reasons.includes(reason))
    .slice(0, 2)
    .map(([reason, text]) =>
      reason === 'new-words' && newWords.length > 0
        ? `The quote doesn’t have ${newWords.map((word) => `“${word}”`).join(', ')}.`
        : text
    )
    .join(' ');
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
  const { closest, photo, needsCheck, isObjectName } = sentence;
  const isEdited = sentence.trace.kind === 'edited';
  const source = closest?.statement.source;
  const heading = photo
    ? 'Seen in the photo'
    : closest
      ? isDemo
        ? 'From the sample conversation'
        : source === 'edited'
          ? 'You said, edited by you'
          : source === 'note'
            ? 'From your note'
            : 'You said'
      : isEdited
        ? 'Edited by you'
        : isObjectName
          ? 'The object’s name'
          : 'Please check';

  return (
    <aside ref={noteRef} id={id} className={`source-note${needsCheck ? ' source-note-check' : ''}`} aria-label={heading}>
      <div className="source-note-heading">{heading}</div>

      {closest && (
        <blockquote className={photo ? undefined : 'is-quoted'}>
          <HighlightedText closest={closest} />
        </blockquote>
      )}
      {photo && (
        <p className="source-note-remark">
          {photo.status === 'confirmed' ? 'You said this detail is right.' : 'Keepsake noticed this. You haven’t looked at it yet.'}
        </p>
      )}
      {isEdited && <p>You changed this sentence, so there is no quote to compare it with.</p>}
      {isObjectName && <p>This line only names the object, so there is nothing to compare.</p>}

      {needsCheck && (
        <p>
          {closest ? (
            <>
              <strong>Please check.</strong> {explainCheck(closest)}
            </>
          ) : hasConversation ? (
            'We couldn’t find this in what you said. Please check it.'
          ) : (
            'This card has no saved conversation to compare with.'
          )}
        </p>
      )}
      {mayBeEarlierEdit && !isEdited && !isObjectName && (
        <p className="source-note-remark">You edited this card before, so these may be your own words.</p>
      )}
      {needsCheck && !isDemo && (
        <button type="button" className="source-note-edit" onClick={onEditCard}>
          Edit this card
        </button>
      )}

      <button type="button" className="source-note-close" aria-label="Close note" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </button>
    </aside>
  );
}

function HighlightedText({ closest }: { closest: ClosestStatement }) {
  const { text } = closest.statement;
  let position = 0;
  return (
    <>
      {closest.highlights.map(({ start, end }) => {
        const before = text.slice(position, start);
        position = end;
        return (
          <Fragment key={start}>
            {before}
            <mark>{text.slice(start, end)}</mark>
          </Fragment>
        );
      })}
      {text.slice(position)}
    </>
  );
}
