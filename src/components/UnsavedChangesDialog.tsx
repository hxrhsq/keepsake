import { useLayoutEffect, useRef } from 'react';

interface UnsavedChangesDialogProps {
  onSave: () => void;
  onLeave: () => void;
  onStay: () => void;
}

/** Asks before a card that differs from its saved version is left. */
export function UnsavedChangesDialog({ onSave, onLeave, onStay }: UnsavedChangesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // A modal <dialog> keeps the focus inside. It returns the focus only when it is closed before
  // it leaves the page, and a plain effect would clean up too late for that.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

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
      <h2 id="unsaved-dialog-title">Save your changes?</h2>
      <p id="unsaved-dialog-text">
        This card is different from the one in My Keepsakes. If you leave without saving, the saved
        version stays as it was.
      </p>
      <div className="unsaved-dialog-actions">
        <button id="unsaved-save-btn" type="button" className="btn-primary" onClick={onSave}>
          Save Changes
        </button>
        <button id="unsaved-leave-btn" type="button" className="btn-secondary" onClick={onLeave}>
          Leave Without Saving
        </button>
        <button id="unsaved-stay-btn" type="button" className="btn-ghost" onClick={onStay}>
          Stay Here
        </button>
      </div>
    </dialog>
  );
}
