import { useRef, useState } from 'react';
import { Download, Plus, Upload } from 'lucide-react';
import {
  buildCollectionZipBlob,
  downloadBlob,
  readStoriesFromArchiveFile,
} from '../services/archiveExport';
import { formatEditorialDate } from '../services/storage';
import type { CloudSyncStatus, KeepsakeStory } from '../types/keepsake';

interface CollectionPageProps {
  stories: KeepsakeStory[];
  cloudSynced?: boolean;
  cloudSyncStatus?: CloudSyncStatus;
  onOpenStory: (story: KeepsakeStory) => void;
  onStartNewStory: () => void;
  onImportStories?: (stories: KeepsakeStory[]) => {
    imported: number;
    updated: number;
    skipped: number;
  };
}

export function CollectionPage({
  stories,
  cloudSynced = false,
  cloudSyncStatus,
  onOpenStory,
  onStartNewStory,
  onImportStories,
}: CollectionPageProps) {
  const effectiveSyncStatus: CloudSyncStatus =
    cloudSyncStatus ?? (cloudSynced ? 'synced' : 'off');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [archiveFeedback, setArchiveFeedback] = useState<string | null>(null);

  const handleExportArchive = async () => {
    if (stories.length === 0) return;
    setIsBusy(true);
    setArchiveFeedback(null);
    try {
      const blob = await buildCollectionZipBlob(stories);
      downloadBlob(blob, `keepsake-archive-${new Date().toISOString().slice(0, 10)}.zip`);
      setArchiveFeedback(
        `Exported ${stories.length} stor${stories.length === 1 ? 'y' : 'ies'} with conversations, fact sources and photos.`
      );
    } catch {
      setArchiveFeedback('This browser could not build the archive file.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !onImportStories) return;

    setIsBusy(true);
    setArchiveFeedback(null);
    try {
      const importedStories = await readStoriesFromArchiveFile(file);
      const result = onImportStories(importedStories);
      setArchiveFeedback(
        `Imported ${result.imported} new, updated ${result.updated}, kept ${result.skipped} newer local version${result.skipped === 1 ? '' : 's'}.`
      );
    } catch (err) {
      setArchiveFeedback(
        err instanceof Error ? err.message : 'That archive could not be imported.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <main className="collection-container page-transition">
      <header className="collection-header">
        <div>
          <p className="eyebrow">Personal Archive</p>
          <h1 className="page-title" style={{ marginBottom: '0.35rem' }}>
            My Keepsakes
          </h1>
          <p className="page-subtitle">
            Your saved object records—stored locally in this browser.
          </p>
          {effectiveSyncStatus === 'synced' && (
            <p className="grounding-note" style={{ marginTop: '0.35rem', textAlign: 'left' }}>
              Backed up to private cloud storage for this browser.
            </p>
          )}
          {effectiveSyncStatus === 'syncing' && (
            <p className="grounding-note" style={{ marginTop: '0.35rem', textAlign: 'left' }}>
              Syncing with your cloud backup—saved in this browser meanwhile.
            </p>
          )}
          {effectiveSyncStatus === 'error' && (
            <p className="grounding-note" style={{ marginTop: '0.35rem', textAlign: 'left' }}>
              Saved in this browser. Cloud backup is temporarily unreachable; your local copy is safe.
            </p>
          )}
        </div>

        <div className="collection-header-actions">
          {stories.length > 0 && (
            <button
              id="export-archive-btn"
              type="button"
              className="btn-secondary"
              disabled={isBusy}
              onClick={() => void handleExportArchive()}
            >
              <Download size={15} />
              <span>Export Archive</span>
            </button>
          )}

          {onImportStories && (
            <>
              <button
                id="import-archive-btn"
                type="button"
                className="btn-secondary"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} />
                <span>Import Archive</span>
              </button>
              <input
                ref={fileInputRef}
                id="import-archive-input"
                type="file"
                accept=".zip,.json,application/zip,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportFile(e)}
              />
            </>
          )}

          {stories.length > 0 && (
            <button
              id="collection-new-story-btn"
              type="button"
              className="btn-primary"
              onClick={onStartNewStory}
            >
              <Plus size={16} />
              <span>Start a New Story</span>
            </button>
          )}
        </div>
      </header>

      {archiveFeedback && (
        <p className="grounding-note" role="status" style={{ textAlign: 'left' }}>
          {archiveFeedback}
        </p>
      )}

      {stories.length === 0 ? (
        <section className="collection-empty-state" aria-label="Empty collection">
          <h2 className="empty-state-title">
            Your collection is waiting for its first story.
          </h2>
          <button
            id="create-first-story-btn"
            type="button"
            className="btn-primary"
            onClick={onStartNewStory}
          >
            <span>Create Your First Story</span>
          </button>
        </section>
      ) : (
        <section className="collection-grid" aria-label="Saved keepsake stories">
          {stories.map((story) => (
            <button
              key={story.id}
              id={`open-saved-story-${story.id}`}
              type="button"
              className="keepsake-archive-card"
              onClick={() => onOpenStory(story)}
            >
              <div className="archive-card-photo">
                <img src={story.imageUrl} alt={story.objectName} loading="lazy" />
              </div>
              <div className="archive-card-kicker">
                <span>{story.objectName}</span>
                <span>{formatEditorialDate(story.createdAt)}</span>
              </div>
              <h2 className="archive-card-title">{story.title}</h2>
              <p className="archive-card-excerpt">{story.body}</p>
            </button>
          ))}
        </section>
      )}
    </main>
  );
}
