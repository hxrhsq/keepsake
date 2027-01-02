import { Info, Plus } from 'lucide-react';
import { isOnlyObjectName } from '../services/retelling';
import { formatEditorialDate } from '../services/storage';
import type { KeepsakeStory } from '../types/keepsake';

interface CollectionPageProps {
  stories: KeepsakeStory[];
  cloudSynced?: boolean;
  onOpenStory: (story: KeepsakeStory) => void;
  onStartNewStory: () => void;
}

export function CollectionPage({
  stories,
  cloudSynced = false,
  onOpenStory,
  onStartNewStory,
}: CollectionPageProps) {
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
          {cloudSynced && (
            <p className="grounding-note" style={{ marginTop: '0.35rem', textAlign: 'left' }}>
              Synced to your cloud archive for this browser.
            </p>
          )}
        </div>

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
      </header>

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
              {story.isDemo && (
                <span className="demo-status-pill archive-card-demo">
                  <Info size={14} aria-hidden="true" />
                  <span>Fictional demo</span>
                </span>
              )}
              <div className="archive-card-kicker">
                {!isOnlyObjectName(story.title, story.objectName) && <span>{story.objectName}</span>}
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
