import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { EXAMPLE_STORY } from '../data/exampleStory';
import { hasOnlyKeptSentences } from '../services/archiveSnapshot';
import {
  findArchivedCopy,
  getAccount,
  isFamilyArchiveConfigured,
  isFictionalExample,
  isKnownArchiveVersion,
  joinNames,
  mayHaveArchiveCopy,
  saveStoryToArchive,
  type Account,
  type ArchiveError,
  type ArchiveListItem,
} from '../services/familyArchive';
import { openFamilyHome, openFamilyStory } from '../services/familyRoute';
import { formatEditorialDate } from '../services/storage';
import type { KeepsakeStory } from '../types/keepsake';
import { ExampleFamilyLink } from './ExampleFamilyLink';
import '../family.css';

/**
 * Sits under a saved story card and offers the family archive. It draws nothing when
 * the site has no backend, or when the backend can't be reached. Under the fictional example
 * it points to the example family story instead, which needs neither.
 */
export function FamilyStoryPanel({
  story,
  isSaved,
  hasUnsavedChanges = false,
}: {
  story: KeepsakeStory;
  isSaved: boolean;
  hasUnsavedChanges?: boolean;
}) {
  const [account, setAccount] = useState<Account | null>(null);
  const [copy, setCopy] = useState<ArchiveListItem | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isUnreachable, setIsUnreachable] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const isExample = isFictionalExample(story);

  useEffect(() => {
    if (!isFamilyArchiveConfigured || isExample || !isSaved) return;
    let cancelled = false;
    (async () => {
      const found = await getAccount();
      const archived = found ? await findArchivedCopy(found.id, story.id) : null;
      if (cancelled) return;
      setAccount(found);
      setCopy(archived);
      setIsReady(true);
    })().catch(() => !cancelled && setIsUnreachable(true));
    return () => {
      cancelled = true;
    };
  }, [story.id, isExample, isSaved]);

  // Cards saved from an earlier example aren't about this bear.
  if (story.id === EXAMPLE_STORY.id) {
    return (
      <aside className="family-panel" id="example-family-panel" aria-label="Example family story">
        <Users size={20} aria-hidden="true" />
        <div>
          <h2>Who else remembers this bear?</h2>
          <p>This card is one person’s story. See it with Helen, Frank and Ines beside it. They’re fictional too.</p>
        </div>
        <div className="family-panel-actions">
          <ExampleFamilyLink />
        </div>
      </aside>
    );
  }
  // Says what "Return to Conversation" will show, for a card that came from the archive.
  const keptNote = hasOnlyKeptSentences(story) && (
    <p className="family-panel-note" id="kept-sentences-note">
      This card came from your archive, which has only the sentences you kept. The whole interview stayed in the
      browser where you gave it.
    </p>
  );
  if (isExample) return null;
  // Said even when nobody is signed in or the archive is out of reach, so that nobody removes
  // the card here and believes that the other copy is gone too.
  const mayHaveCopy = isSaved && mayHaveArchiveCopy(story.id);
  const otherCopyNote = mayHaveCopy && (
    <p className="family-panel-note" id="other-copy-note">
      This card was in your family archive when this browser last looked. Removing it from My Keepsakes doesn’t
      remove that copy.
    </p>
  );
  if (!isReady || !isSaved) {
    const note = isUnreachable ? otherCopyNote : null;
    if (!keptNote && !note) return null;
    return (
      <aside className="family-panel-plain" aria-label="About this copy">
        {keptNote}
        {note}
      </aside>
    );
  }

  const isBehind = copy !== null && Date.parse(copy.sourceUpdatedAt) < Date.parse(story.updatedAt);
  // Another device may have updated the archive since this browser last did.
  const isReplacing = isBehind && !isKnownArchiveVersion(story.id, copy.sourceUpdatedAt);

  const handleSave = async () => {
    if (!account) return;
    setIsBusy(true);
    setMessage(null);
    try {
      const { id, photoMissing } = await saveStoryToArchive(story, account, copy?.sourceUpdatedAt ?? null);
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
      // Show the version that got there first, so the next press is an informed one.
      if ((err as ArchiveError).code === 'archive_changed') {
        await findArchivedCopy(account.id, story.id).then(setCopy, () => undefined);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const describe = (): string => {
    if (!account && mayHaveCopy) return 'Sign in to see the copy in your archive, update it or remove it.';
    if (!account) {
      return 'Keep this story in an archive that follows you to any device, and invite family to add their own memory of it.';
    }
    if (!copy) {
      return 'Add this story to your archive, then invite someone to remember it with you. Only you see it until you do.';
    }
    if (hasUnsavedChanges) {
      return 'Save your changes first. Then you can bring the archive copy up to date.';
    }
    if (isReplacing) {
      return `The archive has a different version of this card, from ${formatEditorialDate(copy.sourceUpdatedAt)}. Look at it before you replace it: replacing removes that version for everyone.`;
    }
    if (isBehind) {
      return 'You’ve changed this card since you added it. The archive, and anyone you invited, still has the earlier version.';
    }
    if (Date.parse(copy.sourceUpdatedAt) > Date.parse(story.updatedAt)) {
      return 'The archive has a newer version of this card than this browser.';
    }
    if (copy.memberNames.length === 0) return 'Only you can see it so far.';
    const people = copy.memberNames.length === 1 ? 'person' : 'people';
    const memories = copy.memoryCount === 1 ? 'memory' : 'memories';
    return `Shared with ${copy.memberNames.length} ${people}. ${copy.memoryCount} ${memories} added.`;
  };

  const saveLabel = isReplacing ? 'Replace the archive copy' : copy ? 'Update the archive copy' : 'Add to my archive';

  return (
    <aside className="family-panel" id="family-story-panel" aria-label="Family archive">
      <Users size={20} aria-hidden="true" />
      <div>
        <h2>{copy ? 'In your family archive' : 'Who else remembers this?'}</h2>
        <p>{describe()}</p>
        {(!copy || isBehind) && (
          <p className="family-panel-note">
            {copy
              ? 'Updating also takes out any sentence you’ve left out since.'
              : 'Sentences you left out never go into the archive.'}
          </p>
        )}
        {keptNote}
        {!account && otherCopyNote}
        {copy && (
          <p className="family-panel-note">
            Removing this card from My Keepsakes leaves the archive copy in place.{' '}
            {copy.memberNames.length > 0
              ? `${joinNames(copy.memberNames)} can still read it.`
              : 'You can still open it there.'}
          </p>
        )}
        {message && <p role="status">{message}</p>}
      </div>
      <div className="family-panel-actions">
        {!account && (
          <button id="family-panel-sign-in" type="button" className="btn-secondary" onClick={openFamilyHome}>
            Sign in or create an account
          </button>
        )}
        {account && (!copy || isBehind) && !(copy && hasUnsavedChanges) && (
          <button
            id="family-panel-save"
            type="button"
            className="btn-secondary"
            disabled={isBusy}
            onClick={handleSave}
          >
            {isBusy ? 'Saving…' : saveLabel}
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
