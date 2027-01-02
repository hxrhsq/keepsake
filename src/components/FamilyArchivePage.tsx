import { useCallback, useEffect, useMemo, useState } from 'react';
import { EXAMPLE_VISITOR_ID, exampleStore } from '../services/exampleFamily';
import {
  acceptInvite,
  compareBrowserCopy,
  archiveStore,
  deleteMemory,
  getAccount,
  INVITE_CLOSED_MESSAGE,
  isFamilyArchiveConfigured,
  isFictionalExample,
  joinNames,
  listArchive,
  listOwnStrandedMemories,
  loadPhoto,
  peekInvite,
  saveStoryToArchive,
  signOut,
  UNREACHABLE_MESSAGE,
  type Account,
  type ArchiveListItem,
  type Contribution,
  type InvitePreview,
} from '../services/familyArchive';
import {
  openFamilyHome,
  openFamilyStory,
  leaveFamily,
  readPendingInvite,
  setPendingInvite,
  type FamilyRoute,
} from '../services/familyRoute';
import { memoryDrafts } from '../services/memoryDraft';
import { formatEditorialDate } from '../services/storage';
import type { AppView, KeepsakeStory } from '../types/keepsake';
import { ExampleFamilyLink } from './ExampleFamilyLink';
import { FamilyAuthForm, FamilyResetForm } from './FamilyAuthForm';
import { ConfirmButton, FamilyStoryView } from './FamilyStoryView';
import '../family.css';

interface FamilyArchivePageProps {
  route: FamilyRoute;
  browserStories: KeepsakeStory[];
  /** Opens a card in the rest of the app. Asks first if that would lose unsaved work. */
  onOpenStory: (story: KeepsakeStory) => void;
  onNavigate: (view: AppView) => void;
}

/** The family pages, shown under the site header while the URL points at them. */
export function FamilyArchivePage({ route, browserStories, onOpenStory, onNavigate }: FamilyArchivePageProps) {
  // undefined while we find out whether someone is signed in
  const [account, setAccount] = useState<Account | null | undefined>(
    isFamilyArchiveConfigured ? undefined : null
  );
  const [isUnreachable, setIsUnreachable] = useState(!isFamilyArchiveConfigured);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Part of what useFamilyRoute watches, so a new link redraws this page.
  const inviteToken = readPendingInvite();
  const isExample = route.kind === 'example';
  const storyId = route.kind === 'story' ? route.storyId : null;
  const accountId = account?.id ?? null;
  const store = useMemo(() => (storyId && accountId ? archiveStore(storyId, accountId) : null), [storyId, accountId]);

  useEffect(() => {
    const previous = document.title;
    document.title = isExample ? 'Example family story (fictional demo) — Keepsake' : 'Family Archive — Keepsake';
    return () => {
      document.title = previous;
    };
  }, [isExample]);

  useEffect(() => {
    // The example makes no request at all, not even to ask who is signed in.
    if (!isFamilyArchiveConfigured || isExample) return;
    let cancelled = false;
    getAccount().then(
      (found) => !cancelled && setAccount(found),
      () => {
        if (cancelled) return;
        setAccount(null);
        setIsUnreachable(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, isExample]);

  const handleSignIn = (signedIn: Account) => {
    setNotice(null);
    setAccount(signedIn);
  };

  const handleSignOut = async () => {
    try {
      await signOut();
      if (accountId) memoryDrafts.clearAllOf(accountId);
      setNotice('You’re signed out. Cards saved in this browser are still in My Keepsakes.');
      // The next person at this computer shouldn't be handed this one's invitation.
      setPendingInvite(null);
      setAccount(null);
      openFamilyHome();
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  const renderContent = () => {
    if (isExample) {
      return (
        <FamilyStoryView
          key="example"
          isExample
          store={exampleStore}
          viewerId={EXAMPLE_VISITOR_ID}
          browserStories={browserStories}
          onOpenInBrowser={onOpenStory}
          onBack={leaveFamily}
        />
      );
    }
    if (isUnreachable) {
      return (
        <div className="family-gate">
          <h1 className="page-title">Family Archive</h1>
          <p className="family-notice" role="alert" id="family-unreachable">
            {isFamilyArchiveConfigured
              ? UNREACHABLE_MESSAGE
              : 'This site doesn’t have a family archive yet. The stories in this browser still work.'}
          </p>
          <div className="family-form-actions">
            {isFamilyArchiveConfigured && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setIsUnreachable(false);
                  setAccount(undefined);
                  setAttempt(attempt + 1);
                }}
              >
                Try again
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={() => onNavigate('collection')}>
              Go to My Keepsakes
            </button>
            <ExampleFamilyLink />
          </div>
        </div>
      );
    }
    if (route.kind === 'reset') {
      return (
        <div className="family-gate">
          <FamilyResetForm
            token={route.token}
            onDone={() => {
              setNotice('Your new password is saved. Sign in with it.');
              setAccount(null);
              openFamilyHome();
            }}
          />
        </div>
      );
    }
    if (account === undefined) {
      return (
        <p className="family-quiet" role="status">
          Checking whether you’re signed in…
        </p>
      );
    }
    if (inviteToken) {
      return (
        <InviteLanding
          key={inviteToken}
          token={inviteToken}
          account={account}
          onSignedIn={handleSignIn}
          onDone={(storyId) => {
            setPendingInvite(null);
            if (storyId) openFamilyStory(storyId);
            else openFamilyHome();
          }}
        />
      );
    }
    if (!account) {
      return (
        <div className="family-gate family-gate-split">
          <div>
            <p className="eyebrow">Family Archive</p>
            <h1 className="page-title">One object. Everyone who remembers it.</h1>
            <p className="page-subtitle">
              Keep a story here and it follows you to any device. Then invite someone who knew the object
              too, and read their memory beside yours, in their own words.
            </p>
            <p className="family-quiet">
              You don’t need an account to talk to an object or keep its story in this browser.
            </p>
            <ExampleFamilyLink />
          </div>
          <FamilyAuthForm onSignedIn={handleSignIn} />
        </div>
      );
    }
    if (store) {
      return (
        <FamilyStoryView
          key={storyId}
          store={store}
          viewerId={account.id}
          browserStories={browserStories}
          onOpenInBrowser={onOpenStory}
          onBack={openFamilyHome}
        />
      );
    }
    return <ArchiveHome account={account} browserStories={browserStories} />;
  };

  return (
    <main className="family-container page-transition" id="family-archive">
        {account && !isUnreachable && !isExample && (
          <div className="family-account">
            <span>
              Signed in as <strong>{account.name}</strong> ({account.email})
            </span>
            <ConfirmButton
              id="family-sign-out"
              label="Sign out"
              question="Sign out now? The memory you were writing isn’t saved, and will be gone."
              isNeeded={() => memoryDrafts.hasAnyOf(account.id)}
              confirmLabel="Sign out"
              isBusy={false}
              onConfirm={() => void handleSignOut()}
            />
          </div>
        )}
        {notice && !isExample && (
          <p className="family-notice" role="status">
            {notice}
          </p>
        )}
        {route.kind === 'confirmed' && account !== undefined && (
          <p className="family-notice" role="status" id="family-confirmed">
            Your email address is confirmed.{account ? '' : ' Sign in to continue.'}
          </p>
        )}
        {renderContent()}
    </main>
  );
}

function InviteLanding({
  token,
  account,
  onSignedIn,
  onDone,
}: {
  token: string;
  account: Account | null;
  onSignedIn: (account: Account) => void;
  onDone: (storyId: string | null) => void;
}) {
  const [preview, setPreview] = useState<InvitePreview | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [relation, setRelation] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    peekInvite(token).then(
      (found) => !cancelled && setPreview(found),
      (err: Error) => !cancelled && setError(err.message)
    );
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  if (preview === undefined) {
    return error ? (
      <div className="family-gate" id="invite-failed">
        <h1 className="page-title">We couldn’t open your invitation</h1>
        <p className="page-subtitle" role="alert">
          {error} The link itself may still be good.
        </p>
        <div className="family-form-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setError(null);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
          <button type="button" className="btn-secondary" onClick={() => onDone(null)}>
            Not now
          </button>
        </div>
      </div>
    ) : (
      <p className="family-quiet" role="status">
        Opening your invitation…
      </p>
    );
  }

  if (preview === null) {
    return (
      <div className="family-gate" id="invite-closed">
        <h1 className="page-title">This invitation is closed</h1>
        <p className="page-subtitle">{INVITE_CLOSED_MESSAGE}</p>
        <p className="family-quiet">
          If you already joined with it, you don’t need it any more: the story is in your Family Archive.
        </p>
        <button type="button" className="btn-secondary" onClick={() => onDone(null)}>
          Go to the Family Archive
        </button>
      </div>
    );
  }

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    setError(null);
    try {
      onDone(await acceptInvite(token, displayName ?? (preview.label || account?.name || ''), relation));
    } catch (err) {
      setError((err as Error).message);
      setIsBusy(false);
    }
  };

  return (
    <div className="family-gate family-gate-split" id="invite-landing">
      <div>
        <p className="eyebrow">An invitation from {preview.ownerName}</p>
        <h1 className="page-title">You remember this one too.</h1>
        <p className="page-subtitle">
          {preview.ownerName} kept a story about “{preview.objectName}” and would like your memory of it beside
          theirs.
        </p>
        <p className="family-quiet">
          What you write appears under your name, exactly as you type it. {preview.ownerName} and the people
          invited to this story can read it. Only you can change it. It is never sent to an AI.
        </p>
        <button id="invite-dismiss" type="button" className="family-text-link" onClick={() => onDone(null)}>
          Not now. The link works until it’s used or expires.
        </button>
      </div>

      {account ? (
        <form id="invite-join-form" className="family-auth-form" onSubmit={handleJoin}>
          <h2 className="family-form-title">How should we name you?</h2>
          <div>
            <label htmlFor="join-name" className="field-label">
              The name this family knows you by
            </label>
            <input
              id="join-name"
              className="text-input"
              maxLength={60}
              value={displayName ?? (preview.label || account.name)}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="join-relation" className="field-label">
              Who you are to this object (optional)
            </label>
            <input
              id="join-relation"
              className="text-input"
              placeholder="His little sister"
              maxLength={80}
              value={relation}
              onChange={(e) => setRelation(e.target.value)}
            />
          </div>
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <button id="invite-join" type="submit" className="btn-primary" disabled={isBusy}>
            {isBusy ? 'One moment…' : 'Open the story'}
          </button>
        </form>
      ) : (
        <FamilyAuthForm initialMode="sign-up" isInvited onSignedIn={onSignedIn} />
      )}
    </div>
  );
}

function ArchiveHome({ account, browserStories }: { account: Account; browserStories: KeepsakeStory[] }) {
  const [items, setItems] = useState<ArchiveListItem[] | null>(null);
  const [stranded, setStranded] = useState<Contribution[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [list, orphans] = await Promise.all([listArchive(), listOwnStrandedMemories(account.id)]);
    setItems(list);
    setStranded(orphans);
  }, [account.id]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listArchive(), listOwnStrandedMemories(account.id)]).then(
      ([list, orphans]) => {
        if (cancelled) return;
        setItems(list);
        setStranded(orphans);
      },
      (err: Error) => !cancelled && setError(err.message)
    );
    return () => {
      cancelled = true;
    };
  }, [account.id]);

  const run = async (id: string, change: () => Promise<string | null>) => {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      setNotice(await change());
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  if (!items) {
    return error ? (
      <div className="error-banner" role="alert">
        {error}
      </div>
    ) : (
      <p className="family-quiet" role="status">
        Opening your archive…
      </p>
    );
  }

  const own = items.filter((i) => i.ownerId === account.id);
  const shared = items.filter((i) => i.ownerId !== account.id);
  const archivedLocalIds = new Set(own.map((i) => i.localId));
  const changedIds = new Set(
    own
      .filter((i) => compareBrowserCopy(browserStories.find((s) => s.id === i.localId), i.sourceUpdatedAt) === 'browser-newer')
      .map((i) => i.id)
  );
  const notYetArchived = browserStories.filter((s) => !isFictionalExample(s) && !archivedLocalIds.has(s.id));

  return (
    <>
      <header className="collection-header">
        <div>
          <p className="eyebrow">Family Archive</p>
          <h1 className="page-title" style={{ marginBottom: '0.35rem' }}>
            Kept together
          </h1>
          <p className="page-subtitle">Each story here is seen only by you and the people you invite to it.</p>
          {own.length > 0 && (
            <p className="family-quiet">
              These are copies. Removing a card from My Keepsakes doesn’t remove it here: open the story to do that.
            </p>
          )}
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="family-notice" role="status">
          {notice}
        </p>
      )}

      {own.length > 0 ? (
        <StoryGrid label="Stories you keep" items={own} changedIds={changedIds} />
      ) : (
        <p className="family-quiet" id="family-empty">
          You haven’t added a story yet.
          {notYetArchived.length === 0 &&
            ' Save one from a conversation with an object, then come back to add it.'}
        </p>
      )}

      {shared.length > 0 && (
        <section className="family-section">
          <h2 className="family-section-title">Shared with you</h2>
          <StoryGrid label="Stories shared with you" items={shared} />
        </section>
      )}

      {notYetArchived.length > 0 && (
        <section className="family-section" id="family-browser-stories">
          <h2 className="family-section-title">Saved in this browser, not in your archive</h2>
          <p className="family-quiet">
            Add the ones you want to keep here. The copy in this browser stays. Sentences you left out never go into
            the archive.
          </p>
          <ul className="family-people">
            {notYetArchived.map((story) => (
              <li key={story.id}>
                <span>
                  <strong>{story.title}</strong>
                  <span className="family-person-detail"> · {story.objectName}</span>
                </span>
                <button
                  type="button"
                  className="btn-secondary family-small-btn"
                  disabled={busyId !== null}
                  onClick={() =>
                    void run(story.id, async () => {
                      const { photoMissing } = await saveStoryToArchive(story, account, null);
                      return photoMissing
                        ? `“${story.title}” is in your archive, but its photo couldn’t be copied.`
                        : `“${story.title}” is in your archive.`;
                    })
                  }
                >
                  {busyId === story.id ? 'Adding…' : 'Add to archive'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {stranded.length > 0 && (
        <section className="family-section" id="family-stranded">
          <h2 className="family-section-title">Your words, on stories you’ve left</h2>
          <p className="family-quiet">
            You no longer have access to these stories, so nobody there sees these memories. They’re still yours
            to delete, and they return if you’re invited again.
          </p>
          <div className="memory-grid">
            {stranded.map((memory) => (
              <article key={memory.id} className="voice-card">
                <blockquote className="memory-words memory-verbatim">{memory.body}</blockquote>
                <button
                  type="button"
                  className="family-text-link"
                  disabled={busyId !== null}
                  onClick={() =>
                    void run(memory.id, async () => {
                      await deleteMemory(memory.id);
                      return 'Your memory is deleted.';
                    })
                  }
                >
                  Delete this memory
                </button>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function StoryGrid({
  label,
  items,
  changedIds,
}: {
  label: string;
  items: ArchiveListItem[];
  /** Stories whose card in this browser is newer than the archive copy. */
  changedIds?: Set<string>;
}) {
  return (
    <section className="collection-grid" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="keepsake-archive-card"
          onClick={() => openFamilyStory(item.id)}
        >
          <ArchivePhoto item={item} />
          <div className="archive-card-kicker">
            <span>{item.objectName}</span>
            <span>{formatEditorialDate(item.toldAt)}</span>
          </div>
          <h3 className="archive-card-title">{item.title}</h3>
          <p className="archive-card-excerpt">{item.body}</p>
          <p className="family-card-people">
            {item.memberNames.length > 0
              ? `${joinNames([item.ownerName, ...item.memberNames])} · ${item.memoryCount} ${item.memoryCount === 1 ? 'memory' : 'memories'} added`
              : 'Only you can see this'}
          </p>
          {changedIds?.has(item.id) && (
            <p className="family-card-people family-card-changed">Your card has changed since this copy</p>
          )}
        </button>
      ))}
    </section>
  );
}

/** Photos load one by one after the list, so the archive opens quickly. */
function ArchivePhoto({ item }: { item: ArchiveListItem }) {
  const [photo, setPhoto] = useState<string | null>(item.imageUrl);

  useEffect(() => {
    if (item.imageUrl) return;
    let cancelled = false;
    loadPhoto(item.id).then(
      (loaded) => !cancelled && setPhoto(loaded),
      () => undefined
    );
    return () => {
      cancelled = true;
    };
  }, [item.id, item.imageUrl]);

  return (
    <div className="archive-card-photo">{photo && <img src={photo} alt={item.objectName} loading="lazy" />}</div>
  );
}
