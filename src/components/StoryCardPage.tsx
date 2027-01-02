import { useState } from 'react';
import {
  ArrowLeft,
  BookmarkCheck,
  BookOpen,
  Check,
  Copy,
  Info,
  Pencil,
  Printer,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { DEMO_STORY_DISCLOSURE } from '../data/exampleStory';
import { FamilyStoryPanel } from './FamilyStoryPanel';
import { formatEditorialDate } from '../services/storage';
import type { KeepsakeStory } from '../types/keepsake';

interface StoryCardPageProps {
  story: KeepsakeStory;
  isSavedInCollection: boolean;
  storageError?: string | null;
  onUpdateStory: (updated: KeepsakeStory) => void;
  onSaveToCollection: (storyToSave: KeepsakeStory) => void;
  onDeleteFromCollection: (storyId: string) => void;
  onReturnToConversation: () => void;
  onGoToCollection: () => void;
}

export function StoryCardPage({
  story,
  isSavedInCollection,
  storageError,
  onUpdateStory,
  onSaveToCollection,
  onDeleteFromCollection,
  onReturnToConversation,
  onGoToCollection,
}: StoryCardPageProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(story.title);
  const [editObjectName, setEditObjectName] = useState(story.objectName);
  const [editIntro, setEditIntro] = useState(story.introduction);
  const [editBody, setEditBody] = useState(story.body);
  const [editPeopleInput, setEditPeopleInput] = useState(story.people.join(', '));
  const [editPlacesInput, setEditPlacesInput] = useState(story.places.join(', '));
  const [justSavedFeedback, setJustSavedFeedback] = useState(false);
  const [justCopiedFeedback, setJustCopiedFeedback] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const beginEditing = () => {
    setEditTitle(story.title);
    setEditObjectName(story.objectName);
    setEditIntro(story.introduction);
    setEditBody(story.body);
    setEditPeopleInput(story.people.join(', '));
    setEditPlacesInput(story.places.join(', '));
    setIsEditing(true);
  };

  const parseCommaList = (raw: string): string[] =>
    raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const buildUpdatedStoryObject = (): KeepsakeStory => ({
    ...story,
    title: editTitle.trim() || story.title,
    objectName: editObjectName.trim() || story.objectName,
    introduction: editIntro.trim(),
    body: editBody.trim() || story.body,
    people: parseCommaList(editPeopleInput),
    places: parseCommaList(editPlacesInput),
    hasManualEdits: true,
    updatedAt: new Date().toISOString(),
  });

  const handleApplyEdits = (e: React.FormEvent) => {
    e.preventDefault();
    const updated = buildUpdatedStoryObject();
    onUpdateStory(updated);
    onSaveToCollection(updated);
    setIsEditing(false);
    setJustSavedFeedback(true);
    setTimeout(() => setJustSavedFeedback(false), 3200);
  };

  const handleSaveClick = () => {
    const storyToSave = isEditing ? buildUpdatedStoryObject() : story;
    if (isEditing) {
      onUpdateStory(storyToSave);
      setIsEditing(false);
    }
    onSaveToCollection(storyToSave);
    setJustSavedFeedback(true);
    setTimeout(() => setJustSavedFeedback(false), 3200);
  };

  const handleCopyStoryText = async () => {
    const lines = [
      story.title,
      `${story.objectName} · ${formatEditorialDate(story.createdAt)}`,
      '',
      story.introduction ? `${story.introduction}\n` : '',
      story.body,
      story.people.length > 0 ? `\nPeople: ${story.people.join(', ')}` : '',
      story.places.length > 0 ? `Places: ${story.places.join(', ')}` : '',
      '\nRecorded in Keepsake — Confirmed by you, no invented details.',
    ]
      .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
      .join('\n')
      .trim();

    try {
      await navigator.clipboard.writeText(lines);
      setJustCopiedFeedback(true);
      setTimeout(() => setJustCopiedFeedback(false), 2600);
    } catch {
      // Fallback: silent no-op if clipboard permission is unavailable
    }
  };

  const paragraphs = story.body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const archivalStampLabel = story.isDemo
    ? 'Fictional demo · Invented details'
    : story.hasManualEdits
      ? 'Edited by you · Confirmed record'
      : story.verification && !story.verification.passed
        ? 'Needs review · Check flagged details'
        : 'Confirmed by you · No invented details';

  const demoDisclosure = story.isDemo
    ? story.demoDisclosure ?? DEMO_STORY_DISCLOSURE
    : null;

  const showProvenanceLines =
    !isEditing && !story.hasManualEdits && (story.provenanceLines?.length ?? 0) > 0;

  return (
    <main className="story-page-container page-transition">
      <div className="story-top-bar">
        <button
          id="return-to-conversation-btn"
          type="button"
          className="btn-ghost"
          onClick={onReturnToConversation}
        >
          <ArrowLeft size={15} />
          <span>Return to Conversation</span>
        </button>

        {isSavedInCollection && (
          <span className="saved-status-pill">
            <BookmarkCheck size={15} />
            <span>{justSavedFeedback ? 'Saved to My Keepsakes' : 'In My Keepsakes'}</span>
          </span>
        )}

        {story.isDemo && (
          <span className="demo-status-pill">
            <Info size={15} />
            <span>Fictional demo card</span>
          </span>
        )}
      </div>

      <article className="story-archival-card">
        <div className="story-photo-header">
          <div className="story-photo-mat">
            <img src={story.imageUrl} alt={story.objectName} />
          </div>
        </div>

        <div className="story-content-body">
          {!isEditing ? (
            <>
              <div className="story-meta-kicker">
                <span>{story.objectName}</span>
                <span className="meta-dot">·</span>
                <span>{formatEditorialDate(story.createdAt)}</span>
                <span className="archival-verify-stamp" id="story-archival-stamp">
                  <ShieldCheck size={13} />
                  <span>{archivalStampLabel}</span>
                </span>
              </div>

              <h1 className="story-card-title">{story.title}</h1>

              {demoDisclosure && (
                <p className="story-demo-disclosure" id="story-demo-disclosure">
                  <Info size={15} />
                  <span>{demoDisclosure}</span>
                </p>
              )}

              {story.introduction && (
                <p className="story-card-intro">{story.introduction}</p>
              )}

              {showProvenanceLines ? (
                <ol className="story-provenance-list" aria-label="Story lines with provenance labels">
                  {story.provenanceLines?.map((line, idx) => (
                    <li key={idx} className="story-provenance-line">
                      <span
                        className={`provenance-label provenance-${line.label
                          .toLowerCase()
                          .replace(/\s+/g, '-')}`}
                      >
                        {line.label}
                      </span>
                      <p>{line.text}</p>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="story-prose">
                  {paragraphs.map((para, idx) => (
                    <p key={idx}>{para}</p>
                  ))}
                </div>
              )}

              <footer className="story-index-footer" aria-label="Story details">
                <div>
                  <div className="index-cell-label">People Mentioned</div>
                  {story.people.length > 0 ? (
                    <div className="tag-list">
                      {story.people.map((person) => (
                        <span key={person} className="archival-tag">
                          {person}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="index-cell-value" style={{ color: 'var(--ink-muted)' }}>
                      None mentioned
                    </div>
                  )}
                </div>

                <div>
                  <div className="index-cell-label">Places Mentioned</div>
                  {story.places.length > 0 ? (
                    <div className="tag-list">
                      {story.places.map((place) => (
                        <span key={place} className="archival-tag">
                          {place}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="index-cell-value" style={{ color: 'var(--ink-muted)' }}>
                      None mentioned
                    </div>
                  )}
                </div>

                <div>
                  <div className="index-cell-label">Date Recorded</div>
                  <div className="index-cell-value">
                    {formatEditorialDate(story.createdAt)}
                  </div>
                </div>
              </footer>
            </>
          ) : (
            <form onSubmit={handleApplyEdits} className="story-edit-stack">
              <div className="eyebrow" style={{ marginBottom: 0 }}>
                Edit Story Card
              </div>

              <div className="edit-row-two">
                <div>
                  <label htmlFor="edit-story-title-input" className="field-label">
                    Story Title
                  </label>
                  <input
                    id="edit-story-title-input"
                    type="text"
                    className="text-input"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="edit-object-name-input" className="field-label">
                    Object Name
                  </label>
                  <input
                    id="edit-object-name-input"
                    type="text"
                    className="text-input"
                    value={editObjectName}
                    onChange={(e) => setEditObjectName(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="edit-story-intro-input" className="field-label">
                  Short Introduction
                </label>
                <input
                  id="edit-story-intro-input"
                  type="text"
                  className="text-input"
                  value={editIntro}
                  onChange={(e) => setEditIntro(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="edit-story-body-input" className="field-label">
                  Story Text (separate paragraphs with a blank line)
                </label>
                <textarea
                  id="edit-story-body-input"
                  className="textarea-input story-body-textarea"
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  required
                />
              </div>

              <div className="edit-row-two">
                <div>
                  <label htmlFor="edit-people-input" className="field-label">
                    People Mentioned (comma-separated)
                  </label>
                  <input
                    id="edit-people-input"
                    type="text"
                    className="text-input"
                    placeholder="e.g., My dad, My best friend"
                    value={editPeopleInput}
                    onChange={(e) => setEditPeopleInput(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="edit-places-input" className="field-label">
                    Places Mentioned (comma-separated)
                  </label>
                  <input
                    id="edit-places-input"
                    type="text"
                    className="text-input"
                    placeholder="e.g., California, Big Sur"
                    value={editPlacesInput}
                    onChange={(e) => setEditPlacesInput(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginTop: '0.35rem' }}>
                <button id="apply-story-edits-btn" type="submit" className="btn-primary">
                  <Check size={16} />
                  <span>Confirm & Save Card</span>
                </button>
                <button
                  id="cancel-story-edits-btn"
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setEditTitle(story.title);
                    setEditObjectName(story.objectName);
                    setEditIntro(story.introduction);
                    setEditBody(story.body);
                    setEditPeopleInput(story.people.join(', '));
                    setEditPlacesInput(story.places.join(', '));
                    setIsEditing(false);
                  }}
                >
                  <X size={15} />
                  <span>Cancel</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </article>

      <div className="story-action-bar">
        <div className="story-action-group">
          {!isEditing && (
            <button
              id="edit-story-btn"
              type="button"
              className="btn-secondary"
              onClick={beginEditing}
            >
              <Pencil size={15} />
              <span>Edit Card</span>
            </button>
          )}

          {!isEditing && (
            <button
              id="save-story-btn"
              type="button"
              className="btn-primary"
              onClick={handleSaveClick}
            >
              <BookmarkCheck size={16} />
              <span>{isSavedInCollection ? 'Save Changes' : 'Confirm & Save Card'}</span>
            </button>
          )}

          {!isEditing && (
            <>
              <button
                id="copy-story-btn"
                type="button"
                className="btn-secondary"
                onClick={handleCopyStoryText}
              >
                {justCopiedFeedback ? <Check size={15} /> : <Copy size={15} />}
                <span>{justCopiedFeedback ? 'Copied' : 'Copy Text'}</span>
              </button>

              <button
                id="print-story-btn"
                type="button"
                className="btn-secondary"
                onClick={() => window.print()}
              >
                <Printer size={15} />
                <span>Print / PDF</span>
              </button>
            </>
          )}

          {isSavedInCollection && (
            <button
              id="view-in-collection-btn"
              type="button"
              className="btn-secondary"
              onClick={onGoToCollection}
            >
              <BookOpen size={15} />
              <span>My Keepsakes</span>
            </button>
          )}
        </div>

        {isSavedInCollection && (
          <div>
            {!confirmDelete ? (
              <button
                id="remove-story-trigger-btn"
                type="button"
                className="btn-ghost"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} />
                <span>Remove from My Keepsakes</span>
              </button>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <button
                  id="confirm-remove-story-btn"
                  type="button"
                  className="btn-terracotta"
                  style={{ padding: '0.45rem 0.85rem', fontSize: '0.82rem' }}
                  onClick={() => onDeleteFromCollection(story.id)}
                >
                  Confirm Remove
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setConfirmDelete(false)}
                >
                  Keep
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {(isSavedInCollection || story.isDemo) && <FamilyStoryPanel story={story} />}

      {storageError && (
        <div className="error-banner" role="alert">
          {storageError}
        </div>
      )}

      <p className="grounding-note" id="story-grounding-note">
        {demoDisclosure
          ? demoDisclosure
          : story.hasManualEdits
          ? 'Edited by you. Your own words are kept exactly as you wrote them.'
          : story.verification?.passed
            ? 'Every name, place, and date in this story is traced to something you said. You can edit any line before or after saving.'
            : story.verification
              ? `A few details may not come from your conversation—please review: ${story.verification.issues
                  .slice(0, 4)
                  .map((i) => `“${i.value}”`)
                  .join(', ')}.`
              : 'Composed strictly from details you shared during your conversation. You can edit any line before or after saving.'}
      </p>
    </main>
  );
}
