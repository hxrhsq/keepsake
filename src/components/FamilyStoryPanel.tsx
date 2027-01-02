import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import {
  findArchivedCopy,
  getAccount,
  isFamilyArchiveConfigured,
  saveStoryToArchive,
  type Account,
  type ArchiveListItem,
} from '../services/familyArchive';
import { openFamilyHome, openFamilyStory } from '../services/familyRoute';
import type { KeepsakeStory } from '../types/keepsake';
import '../family.css';

/**
 * Sits under a saved story card and offers the family archive. It draws nothing when
 * the site has no backend, or when the backend can't be reached.
 */
export function FamilyStoryPanel({ story }: { story: KeepsakeStory }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [copy, setCopy] = useState<ArchiveListItem | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isFamilyArchiveConfigured || story.isDemo) return;
    let cancelled = false;
    (async () => {
      const found = await getAccount();
      const archived = found ? await findArchivedCopy(found.id, story.id) : null;
      if (cancelled) return;
      setAccount(found);
      setCopy(archived);
      setIsReady(true);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [story.id, story.isDemo]);

  if (!isReady || story.isDemo) return null;

  const isBehind = copy !== null && Date.parse(copy.sourceUpdatedAt) < Date.parse(story.updatedAt);

  const handleSave = async () => {
    if (!account) return;
    setIsBusy(true);
    setMessage(null);
    try {
      const { id, photoMissing } = await saveStoryToArchive(story, account);
      if (!copy && !photoMissing) {
        openFamilyStory(id);
        return;
      }
      setCopy(await findArchivedCopy(account.id, story.id));
      setMessage(
        photoMissing ? 'Saved, but the photo couldn’t be copied to the archive.' : 'The archive copy is up to date.'
      );
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <aside className="family-panel" id="family-story-panel" aria-label="Family archive">
      <Users size={20} aria-hidden="true" />
      <div>
        <h2>{copy ? 'In your family archive' : 'Who else remembers this?'}</h2>
        <p>
          {!account
            ? 'Keep this story in an archive that follows you to any device, and invite family to add their own memory of it.'
            : !copy
              ? 'Add this story to your archive, then invite someone to remember it with you. Only you see it until you do.'
              : isBehind
                ? 'You’ve changed this card since you added it. The archive, and anyone you invited, still has the earlier version.'
                : copy.memberNames.length > 0
                  ? `Shared with ${copy.memberNames.length} ${copy.memberNames.length === 1 ? 'person' : 'people'}. ${copy.memoryCount} ${copy.memoryCount === 1 ? 'memory' : 'memories'} added.`
                  : 'Only you can see it so far.'}
        </p>
        {message && <p role="status">{message}</p>}
      </div>
      <div className="family-panel-actions">
        {!account && (
          <button id="family-panel-sign-in" type="button" className="btn-secondary" onClick={openFamilyHome}>
            Sign in or create an account
          </button>
        )}
        {account && (!copy || isBehind) && (
          <button
            id="family-panel-save"
            type="button"
            className="btn-secondary"
            disabled={isBusy}
            onClick={handleSave}
          >
            {isBusy ? 'Saving…' : copy ? 'Update the archive copy' : 'Add to my archive'}
          </button>
        )}
        {copy && (
          <button
            id="family-panel-open"
            type="button"
            className="btn-secondary"
            onClick={() => openFamilyStory(copy.id)}
          >
            See everyone’s memories
          </button>
        )}
      </div>
    </aside>
  );
}
