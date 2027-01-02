import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import type { ClosestStatement } from '../services/ownerWords';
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
    return (
      <Fragment key={key}>
        <span
          ref={(element) => {
            if (element) sentenceRefs.current.set(key, element);
            else sentenceRefs.current.delete(key);
          }}
          role="button"
          tabIndex={0}
          className="story-sentence"
          aria-expanded={isOpen}
          aria-controls={isOpen ? `${baseId}-note` : undefined}
          aria-describedby={kind === 'edited' || kind === 'photo' ? `${baseId}-${kind}` : undefined}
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
  const { closest, alsoClosest, photo, isObjectName } = sentence;
  const isEdited = sentence.trace.kind === 'edited';
  const source = closest?.statement.source;
  const isMissing = !closest && !isEdited && !isObjectName;
  const heading = photo
    ? 'Seen in the photo'
    : closest
      ? isDemo
        ? 'The closest thing in the sample conversation'
        : source === 'edited'
          ? closest.statement.messageId
            ? 'The closest thing you said, edited by you'
            : 'The closest thing in your note, edited by you'
          : source === 'note'
            ? 'The closest thing in your note'
            : 'The closest thing you said'
      : isEdited
        ? 'Edited by you'
        : isObjectName
          ? 'The object’s name'
          : 'Nothing found';
  const alsoSource = alsoClosest?.statement.source;
  const alsoHeading = isDemo
    ? 'Also in the sample conversation'
    : alsoSource === 'edited'
      ? alsoClosest?.statement.messageId
        ? 'You also said, edited by you'
        : 'Also in your note, edited by you'
      : alsoSource === 'note'
        ? 'Also in your note'
        : 'You also said';

  return (
    <aside ref={noteRef} id={id} className={`source-note${isMissing ? ' source-note-missing' : ''}`} aria-label={heading}>
      <div className="source-note-heading">{heading}</div>

      {closest && (
        <blockquote className={photo ? undefined : 'is-quoted'}>
          <HighlightedText closest={closest} />
        </blockquote>
      )}
      {alsoClosest && !photo && (
        <>
          <div className="source-note-heading">{alsoHeading}</div>
          <blockquote className="is-quoted">
            <HighlightedText closest={alsoClosest} />
          </blockquote>
        </>
      )}
      {photo && (
        <p className="source-note-remark">
          {photo.status === 'confirmed' ? 'You said this detail is right.' : 'Keepsake noticed this. You haven’t looked at it yet.'}
        </p>
      )}
      {isEdited && <p>You changed this sentence, so there is no quote to compare it with.</p>}
      {isObjectName && <p>This line only names the object, so there is nothing to compare.</p>}

      {isMissing && (
        <p>
          {hasConversation
            ? 'We couldn’t find this in what you said.'
            : 'This card has no saved conversation to compare with.'}
        </p>
      )}
      {mayBeEarlierEdit && !isEdited && !isObjectName && (
        <p className="source-note-remark">You edited this card before, so these may be your own words.</p>
      )}
      {isMissing && !isDemo && (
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

/** The whole statement, with the words the sentence shares with it marked. */
function HighlightedText({ closest }: { closest: ClosestStatement }) {
  const { text } = closest.statement;
  // Marking "I lost it" in "I never said I lost it" would draw the eye away from the "never".
  if (closest.reasons.some((reason) => /^(?:doubt|negation|correction)$/.test(reason))) return text;
  const { highlights } = closest;
  return (
    <>
      {highlights.map(({ start, end }, i) => (
        <Fragment key={start}>
          {text.slice(highlights[i - 1]?.end ?? 0, start)}
          <mark>{text.slice(start, end)}</mark>
        </Fragment>
      ))}
      {text.slice(highlights[highlights.length - 1]?.end ?? 0)}
    </>
  );
}
