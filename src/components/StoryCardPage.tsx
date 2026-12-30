import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkCheck,
  BookOpen,
  Check,
  Copy,
  Download,
  FileText,
  Pencil,
  Printer,
  ShieldCheck,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  buildStoryMarkdown,
  buildStoryZipBlob,
  downloadBlob,
  downloadTextFile,
  storySlug,
} from '../services/archiveExport';
import { collectStoryProvenanceFacts } from '../services/provenance';
import {
  buildCardNarration,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
} from '../services/speech';
import { formatEditorialDate } from '../services/storage';
import { ProvenanceText } from './ProvenanceText';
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
  onUpgradeFact?: (value: string) => void;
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
  onUpgradeFact,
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
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);
  const [upgradeFeedback, setUpgradeFeedback] = useState<string | null>(null);
  const [readingStoryId, setReadingStoryId] = useState<string | null>(null);
  const [canReadAloud] = useState(() => isSpeechSynthesisSupported());
  const readTokenRef = useRef(0);
  const isReadingAloud = readingStoryId === story.id;

  const provenanceFacts = useMemo(() => collectStoryProvenanceFacts(story), [story]);
  const uncertainFacts = provenanceFacts.filter((fact) => fact.confidence === 'uncertain');
  const droppedUnverified = story.memoryRecord?.verificationNotes?.droppedUnverified ?? [];
  const userExcluded = story.memoryRecord?.verificationNotes?.userExcluded ?? [];

  // Never leave speech playing after the page is closed or another card is opened.
  useEffect(() => {
    return () => {
      readTokenRef.current += 1;
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    readTokenRef.current += 1;
    stopSpeaking();
  }, [story.id]);

  const handleToggleReadAloud = () => {
    readTokenRef.current += 1;
    const token = readTokenRef.current;

    if (isReadingAloud) {
      stopSpeaking();
      setReadingStoryId(null);
      return;
    }

    const started = speakText(buildCardNarration(story), {
      onEnd: () => {
        if (readTokenRef.current === token) setReadingStoryId(null);
      },
      onError: () => {
        if (readTokenRef.current === token) setReadingStoryId(null);
      },
    });
    setReadingStoryId(started ? story.id : null);
  };

  const handleExportZip = async () => {
    try {
      const blob = await buildStoryZipBlob(story);
      downloadBlob(blob, `${storySlug(story)}.zip`);
      setExportFeedback(
        'Archive downloaded: story.json (full record), story.md (readable text) and your photo when it is stored in this browser.'
      );
    } catch {
      setExportFeedback('This browser could not build the archive file.');
    }
  };

  const handleExportMarkdown = () => {
    try {
      downloadTextFile(buildStoryMarkdown(story), `${storySlug(story)}.md`);
      setExportFeedback('Markdown downloaded.');
    } catch {
      setExportFeedback('This browser could not create the Markdown file.');
    }
  };

  const handleUpgradeFact = (value: string) => {
    onUpgradeFact?.(value);
    setUpgradeFeedback(
      `“${value}” is now marked as certain. Recompile the card to weave it into the story text.`
    );
  };

  const beginEditing = () => {
    readTokenRef.current += 1;
    stopSpeaking();
    setReadingStoryId(null);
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
      story.verification?.passed && !story.hasManualEdits
        ? '\nDrafted in Keepsake from your conversation — please review personal details before sharing.'
        : '\nDraft recorded in Keepsake — please review personal details before sharing.',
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

  const archivalStampLabel = story.hasManualEdits
    ? 'Edited by you · Personal draft'
    : story.verification && !story.verification.passed
      ? 'Needs review · Check flagged details'
      : story.factConfirmedAt
        ? 'Facts confirmed by you · Review the wording'
        : story.verification?.passed
          ? 'Traced to your words · Please review'
          : 'Draft · Review before saving';

  const factConfirmationNote = story.factConfirmedAt
    ? `You confirmed the fact list on ${formatEditorialDate(story.factConfirmedAt)}. `
    : '';

  const groundingNote = story.hasManualEdits
    ? 'Edited by you. Your own words are kept exactly as you wrote them.'
    : story.verification?.passed
      ? `${factConfirmationNote}Names, places, and dates passed automated checks against your messages. Please review the wording yourself—automated checks are not infallible.`
      : story.verification
        ? `${factConfirmationNote}A few details may not come from your conversation—please review: ${story.verification.issues
            .slice(0, 4)
            .map((i) => `“${i.value}”`)
            .join(', ')}.`
        : 'Composed strictly from details you shared during your conversation. You can edit any line before or after saving.';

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

              <h1 className="story-card-title">
                {provenanceFacts.length > 0 ? (
                  <ProvenanceText text={story.title} facts={provenanceFacts} />
                ) : (
                  story.title
                )}
              </h1>

              {story.introduction && (
                <p className="story-card-intro">
                  {provenanceFacts.length > 0 ? (
                    <ProvenanceText text={story.introduction} facts={provenanceFacts} />
                  ) : (
                    story.introduction
                  )}
                </p>
              )}

              <div className="story-prose">
                {paragraphs.map((para, idx) => (
                  <p key={idx}>
                    {provenanceFacts.length > 0 ? (
                      <ProvenanceText text={para} facts={provenanceFacts} />
                    ) : (
                      para
                    )}
                  </p>
                ))}
              </div>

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

              <details className="provenance-panel">
                <summary>Where this card came from</summary>

                {provenanceFacts.length > 0 ? (
                  <div className="provenance-panel-section">
                    <h2 className="provenance-panel-heading">Details used in this card</h2>
                    <ul className="provenance-list">
                      {provenanceFacts
                        .filter((fact) => fact.confidence === 'confirmed')
                        .map((fact) => (
                          <li key={`used-${fact.value}`}>
                            <span className="provenance-list-value">{fact.value}</span>
                            <span className="provenance-list-quote">“{fact.excerpt}”</span>
                            <span className="provenance-list-meta">
                              {fact.turnNumber !== null
                                ? `your answer #${fact.turnNumber}`
                                : 'your conversation'}
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                ) : (
                  <p className="provenance-panel-empty">
                    This card has no traceable fact list attached (older story or fully manual
                    edit), so there is nothing to link back to your messages.
                  </p>
                )}

                {uncertainFacts.length > 0 && (
                  <div className="provenance-panel-section">
                    <h2 className="provenance-panel-heading">Kept as uncertain</h2>
                    <ul className="provenance-list">
                      {uncertainFacts.map((fact) => (
                        <li key={`uncertain-${fact.value}`}>
                          <span className="provenance-list-value">{fact.value}</span>
                          <span className="provenance-list-quote">“{fact.excerpt}”</span>
                          {onUpgradeFact && (
                            <button
                              type="button"
                              className="btn-ghost fact-upgrade-btn"
                              onClick={() => handleUpgradeFact(fact.value)}
                            >
                              Actually, this is certain
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(droppedUnverified.length > 0 || userExcluded.length > 0) && (
                  <div className="provenance-panel-section">
                    <h2 className="provenance-panel-heading">Not written into this card</h2>
                    <ul className="provenance-list">
                      {droppedUnverified.map((value) => (
                        <li key={`dropped-${value}`}>
                          <span className="provenance-list-value">{value}</span>
                          <span className="provenance-list-meta">
                            not found in your own words
                          </span>
                        </li>
                      ))}
                      {userExcluded.map((value) => (
                        <li key={`excluded-${value}`}>
                          <span className="provenance-list-value">{value}</span>
                          <span className="provenance-list-meta">you chose to leave it out</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {upgradeFeedback && (
                  <p className="provenance-panel-note" role="status">
                    {upgradeFeedback}
                  </p>
                )}
              </details>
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

              {canReadAloud && (
                <button
                  id="read-story-aloud-btn"
                  type="button"
                  className="btn-secondary"
                  onClick={handleToggleReadAloud}
                  aria-pressed={isReadingAloud}
                >
                  {isReadingAloud ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  <span>{isReadingAloud ? 'Stop reading' : 'Read aloud'}</span>
                </button>
              )}

              <button
                id="export-story-zip-btn"
                type="button"
                className="btn-secondary"
                onClick={() => void handleExportZip()}
              >
                <Download size={15} />
                <span>Export Archive</span>
              </button>

              <button
                id="export-story-md-btn"
                type="button"
                className="btn-secondary"
                onClick={handleExportMarkdown}
              >
                <FileText size={15} />
                <span>Export Markdown</span>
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
                <span>Remove from Archive</span>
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

      {storageError && (
        <div className="error-banner" role="alert">
          {storageError}
        </div>
      )}

      {exportFeedback && (
        <p className="grounding-note" role="status">
          {exportFeedback}
        </p>
      )}

      <p className="grounding-note" id="story-grounding-note">
        {groundingNote}
      </p>
    </main>
  );
}
