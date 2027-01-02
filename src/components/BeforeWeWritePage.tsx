import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Feather, Pencil, X } from 'lucide-react';
import {
  chooseForSentence,
  isEmptyWording,
  listReviewSentences,
  roomForEdit,
  type ReviewSentence,
} from '../services/beforeWeWrite';
import type {
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  OwnerChoice,
} from '../types/keepsake';
import { demoDisclosureOf } from '../services/demoLabel';
import { DemoDisclosure } from './DemoDisclosure';
import './BeforeWeWritePage.css';

interface BeforeWeWritePageProps {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  choices: OwnerChoice[];
  previousStory: KeepsakeStory | null;
  isWriting: boolean;
  notice: string | null;
  onChangeChoices: (choices: OwnerChoice[]) => void;
  onWriteStory: () => void;
  onBack: () => void;
}

interface OpenEditor {
  id: string;
  draft: string;
  /** What to go back to when the owner cancels. */
  before: Pick<ReviewSentence, 'action' | 'edited'>;
}

const sentences = (count: number) => `${count} ${count === 1 ? 'sentence' : 'sentences'}`;

const inWords = (count: number) =>
  ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][count - 2] ?? String(count);

const STATUS: Record<OwnerChoice['action'], string> = {
  keep: 'We’ll use this as you said it.',
  edit: 'We’ll use your new wording.',
  'leave-out': 'Left out. What you said stays as it was, but this won’t be in your story.',
};
const EMPTY_ANSWER_STATUS = 'Left out, because it says little without the question.';

export function BeforeWeWritePage({
  object,
  messages,
  choices,
  previousStory,
  isWriting,
  notice,
  onChangeChoices,
  onWriteStory,
  onBack,
}: BeforeWeWritePageProps) {
  const [editor, setEditor] = useState<OpenEditor | null>(null);
  // The folded list stays plain reading, so each sentence shows its buttons on request.
  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const editedIdRef = useRef<string | null>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  // The text field is gone once the editor closes, so focus returns to the button that opened it.
  useEffect(() => {
    if (editor || !editedIdRef.current) return;
    const button = document.getElementById(`edit-${editedIdRef.current}`);
    const group = button?.closest('details');
    if (group) group.open = true;
    button?.focus();
    editedIdRef.current = null;
  }, [editor]);

  const words = { messages, note: object.userDescription };
  const all = listReviewSentences(words, choices, previousStory);
  // Decided once, so a sentence does not jump to the other list when the owner chooses.
  const [toCheckIds] = useState(
    () => new Set(all.filter((s) => s.reason || (s.isNew && !s.isEmptyAnswer)).map((s) => s.statement.id))
  );
  const toCheck = all.filter((s) => toCheckIds.has(s.statement.id));
  const rest = all.filter((s) => !toCheckIds.has(s.statement.id));
  const leftOutCount = all.filter((s) => s.action === 'leave-out').length;
  const usedCount = all.length - leftOutCount;

  const restAsSaid = rest.filter((s) => s.action !== 'edit' && s.action !== 'leave-out').length;
  const restEdited = rest.filter((s) => s.action === 'edit').length;
  const emptyLeftOut = rest.filter((s) => s.isEmptyAnswer && s.action === 'leave-out').length;
  const restLeftOut = rest.length - restAsSaid - restEdited - emptyLeftOut;
  const restSummary = [
    restAsSaid > 0 &&
      `${restAsSaid}${toCheck.length > 0 ? ' more' : ''} ${restAsSaid === 1 ? 'sentence' : 'sentences'} we’ll use as you said ${restAsSaid === 1 ? 'it' : 'them'}`,
    restAsSaid === 0 && restEdited + restLeftOut > 0 && 'The rest of your sentences',
    restEdited > 0 && `${restEdited} edited`,
    restLeftOut > 0 && `${restLeftOut} left out`,
    emptyLeftOut > 0 && `${emptyLeftOut} short ${emptyLeftOut === 1 ? 'answer is' : 'answers are'} left out`,
  ].filter(Boolean);
  const hasOnlyEmptyAnswers = usedCount === 0 && all.every((s) => s.isEmptyAnswer);

  const choose = (
    sentence: ReviewSentence,
    action: OwnerChoice['action'] | undefined,
    edited?: string
  ) => onChangeChoices(chooseForSentence(words, choices, sentence.statement, action, edited));

  const isEmptyEdit = editor !== null && isEmptyWording(editor.draft);

  const closeEditor = (id: string) => {
    editedIdRef.current = id;
    setEditor(null);
    // Another row may be open by now, which hides the buttons of this one.
    if (rest.some((s) => s.statement.id === id)) setOpenRowId(id);
  };

  const renderSentence = (sentence: ReviewSentence, isRow = false) => {
    const { statement, action, edited, reason, isNew } = sentence;
    const isEditing = editor?.id === statement.id;
    const shown = action === 'edit' && edited ? edited : statement.text;
    const showsActions = !isRow || openRowId === statement.id;
    const isNote = !statement.messageId;
    // One click brings a short answer back. After that it has the same button as the others.
    const offersKeep = sentence.isEmptyAnswer && action === 'leave-out' && !showsActions;
    return (
      <li
        key={statement.id}
        className={`owner-sentence ${isRow ? 'is-row' : ''} ${action === 'leave-out' ? 'is-left-out' : ''}`}
      >
        {(isNote || isNew) && (
          <p className="owner-sentence-source">{isNote ? 'From your note' : 'New since your last card'}</p>
        )}
        {/* Once the owner rewords it or leaves it out, the question is settled. */}
        {reason && !isEditing && action !== 'edit' && action !== 'leave-out' && (
          <p className="owner-sentence-reason">{reason}</p>
        )}

        {isEditing ? (
          <div className="owner-sentence-editor">
            <label htmlFor={`wording-${statement.id}`}>How would you put it?</label>
            <textarea
              id={`wording-${statement.id}`}
              className="textarea-input"
              rows={3}
              autoFocus
              value={editor.draft}
              maxLength={roomForEdit(all, statement)}
              disabled={isWriting}
              aria-invalid={isEmptyEdit}
              aria-describedby={isEmptyEdit ? `empty-${statement.id}` : undefined}
              onFocus={(e) => {
                e.target.setSelectionRange(e.target.value.length, e.target.value.length);
                // Plain focus can leave the field under the sticky header.
                e.target.scrollIntoView({ block: 'nearest' });
              }}
              onChange={(e) => {
                setEditor({ ...editor, draft: e.target.value });
                // While the field is empty, the earlier choice stands. Write my story stays off.
                if (isEmptyWording(e.target.value)) choose(sentence, editor.before.action, editor.before.edited);
                else choose(sentence, 'edit', e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!isEmptyEdit) closeEditor(statement.id);
                }
                if (e.key === 'Escape') {
                  choose(sentence, editor.before.action, editor.before.edited);
                  closeEditor(statement.id);
                }
              }}
            />
            {isEmptyEdit && (
              <p id={`empty-${statement.id}`} className="owner-sentence-reason" role="alert">
                Write your new wording, or choose Cancel. To drop this sentence, cancel and choose Leave out.
              </p>
            )}
            <div className="owner-sentence-actions">
              <button
                type="button"
                className="sentence-btn"
                disabled={isWriting || isEmptyEdit}
                onClick={() => closeEditor(statement.id)}
              >
                Done
              </button>
              <button
                type="button"
                className="sentence-btn"
                disabled={isWriting}
                onClick={() => {
                  choose(sentence, editor.before.action, editor.before.edited);
                  closeEditor(statement.id);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="owner-sentence-line">
            <p className="owner-sentence-text">{isRow ? shown : `“${shown}”`}</p>
            {isRow && (
              <button
                type="button"
                className="owner-sentence-change"
                aria-expanded={offersKeep ? undefined : showsActions}
                aria-label={`${offersKeep ? 'Keep' : 'Change'}: ${shown}`}
                disabled={isWriting}
                onClick={() =>
                  offersKeep ? choose(sentence, 'keep') : setOpenRowId(showsActions ? null : statement.id)
                }
              >
                {offersKeep ? 'Keep' : 'Change'}
              </button>
            )}
          </div>
        )}

        {(isEditing || action === 'edit') && (
          <p className="owner-sentence-original">{isNote ? 'You wrote' : 'You said'}: “{statement.text}”</p>
        )}

        {/* Stays in the page while editing, so focus can return to it. */}
        <div
          className="owner-sentence-actions"
          role="group"
          aria-label={`Your choice for ${isNote ? 'this line from your note' : 'this sentence'}: ${statement.text}`}
          hidden={isEditing || !showsActions}
        >
          <button
            type="button"
            className="sentence-btn"
            aria-pressed={action === 'keep'}
            disabled={isWriting}
            onClick={() => choose(sentence, 'keep')}
          >
            <Check size={15} aria-hidden="true" />
            <span>Keep</span>
          </button>
          <button
            id={`edit-${statement.id}`}
            type="button"
            className="sentence-btn"
            aria-pressed={action === 'edit'}
            disabled={isWriting}
            onClick={() =>
              setEditor({ id: statement.id, draft: shown, before: { action, edited } })
            }
          >
            <Pencil size={14} aria-hidden="true" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            className="sentence-btn"
            aria-pressed={action === 'leave-out'}
            disabled={isWriting}
            onClick={() => choose(sentence, 'leave-out')}
          >
            <X size={15} aria-hidden="true" />
            <span>Leave out</span>
          </button>
        </div>

        {action && !isEditing && (
          <p className="owner-sentence-status">
            {sentence.isEmptyAnswer && action === 'leave-out' ? EMPTY_ANSWER_STATUS : STATUS[action]}
          </p>
        )}
      </li>
    );
  };

  return (
    <main className="before-write page-transition">
      <button
        id="back-to-conversation-btn"
        type="button"
        className="btn-ghost"
        disabled={isWriting}
        onClick={onBack}
      >
        <ArrowLeft size={15} aria-hidden="true" />
        <span>Back to the conversation</span>
      </button>

      <header className="before-write-header">
        <img src={object.imageUrl} alt="" className="before-write-photo" />
        <div className="before-write-heading">
          <p className="eyebrow">Before we write</p>
          <h1 ref={headingRef} tabIndex={-1} className="before-write-title">
            You have the last word
          </h1>
        </div>
        <p className="before-write-lead">
          {toCheck.length > 0
            ? `Your story is written from the sentences you keep. Take a look at ${toCheck.length === 1 ? 'this one' : `these ${inWords(toCheck.length)}`}, or leave ${toCheck.length === 1 ? 'it' : 'them'} just as you said ${toCheck.length === 1 ? 'it' : 'them'}.`
            : hasOnlyEmptyAnswers
            ? 'Your story is written from the sentences you keep. So far there are only short answers, which say little without the question.'
            : 'Your story is written from the sentences you keep. Nothing stood out to us, so you can go ahead or look through them first.'}
        </p>
      </header>

      <DemoDisclosure text={demoDisclosureOf(previousStory)} />

      {toCheck.length > 0 && (
        <section aria-labelledby="sentences-to-check-heading">
          <h2 id="sentences-to-check-heading" className="before-write-subheading">
            Worth a look
          </h2>
          <ul className="owner-sentence-list">{toCheck.map((s) => renderSentence(s))}</ul>
        </section>
      )}

      {rest.length > 0 && (
        <details className="before-write-rest">
          <summary>
            <span>{restSummary.join(' · ')}</span>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <ul className="owner-sentence-list">{rest.map((s) => renderSentence(s, true))}</ul>
        </details>
      )}

      {notice && (
        <div className="calm-notice-banner" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="before-write-bar">
        <p id="before-write-tally" role="status">
          {isEmptyEdit
            ? 'One sentence is empty. Finish or cancel that edit first.'
            : hasOnlyEmptyAnswers
            ? 'Everything is left out. Go back and tell a little more, or keep one of your short answers.'
            : usedCount === 0
            ? 'Everything is left out. Keep at least one sentence to write a story.'
            : leftOutCount > 0
              ? `${sentences(usedCount)} for your story, ${leftOutCount} left out`
              : 'Ready when you are.'}
        </p>
        <button
          id="write-story-btn"
          type="button"
          className="btn-terracotta"
          aria-describedby="before-write-tally"
          disabled={isWriting || usedCount === 0 || isEmptyEdit}
          onClick={onWriteStory}
        >
          <Feather size={16} aria-hidden="true" />
          <span>{isWriting ? 'Writing your story…' : 'Write my story'}</span>
        </button>
      </div>
    </main>
  );
}
