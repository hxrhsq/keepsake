import { useLayoutEffect, useRef } from 'react';
import type { UnsavedWork } from '../services/unsavedWork';

interface UnsavedChangesDialogProps {
  work: UnsavedWork;
  onSave: () => void;
  onLeave: () => void;
  onStay: () => void;
}

const TEXTS: Record<UnsavedWork, { title: string; text: string }> = {
  changes: {
    title: 'Save your changes?',
    text: 'This card is different from the one in My Keepsakes. If you leave without saving, the saved version stays as it was and everything since then is gone.',
  },
  'new-card': {
    title: 'Save this card?',
    text: 'This card isn’t in My Keepsakes yet. If you leave without saving, it will be gone, and so will your answers.',
  },
  answers: {
    title: 'Leave this interview?',
    text: 'Your answers aren’t in a card yet. If you leave now, they will be gone.',
  },
  choices: {
    title: 'Leave your sentences as they were?',
    text: 'What you left out or reworded isn’t in the card yet. If you leave now, the card and its sentences stay as they were.',
  },
};

/** Asks before the owner gives up a card or answers that are not saved. */
export function UnsavedChangesDialog({ work, onSave, onLeave, onStay }: UnsavedChangesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // A modal <dialog> keeps the focus inside. It returns the focus only when it is closed before
  // it leaves the page, and a plain effect would clean up too late for that.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const { title, text } = TEXTS[work];
  const isCard = work === 'changes' || work === 'new-card';
  return (
    <dialog
      ref={dialogRef}
      className="unsaved-dialog"
      aria-labelledby="unsaved-dialog-title"
      aria-describedby="unsaved-dialog-text"
      onCancel={(event) => {
        event.preventDefault();
        onStay();
      }}
    >
      <h2 id="unsaved-dialog-title">{title}</h2>
      <p id="unsaved-dialog-text">{text}</p>
      <div className="unsaved-dialog-actions">
        {isCard && (
          <button id="unsaved-save-btn" type="button" className="btn-primary" onClick={onSave}>
            {work === 'changes' ? 'Save Changes' : 'Save Card'}
          </button>
        )}
        {!isCard && (
          <button id="unsaved-stay-btn" type="button" className="btn-primary" onClick={onStay}>
            Stay
          </button>
        )}
        <button id="unsaved-leave-btn" type="button" className="btn-secondary" onClick={onLeave}>
          {isCard ? 'Leave Without Saving' : 'Leave'}
        </button>
        {isCard && (
          <button id="unsaved-stay-btn" type="button" className="btn-ghost" onClick={onStay}>
            Stay Here
          </button>
        )}
      </div>
    </dialog>
  );
}
