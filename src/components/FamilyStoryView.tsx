import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Info, Link2, Lock, Pencil } from 'lucide-react';
import { DEMO_STORY_DISCLOSURE } from '../data/exampleStory';
import {
  asReplacementFor,
  asSeparateCard,
  compareBrowserCopy,
  countPeople,
  createInvite,
  deleteArchiveStory,
  forgetArchiveVersion,
  joinNames,
  loadOwnStory,
  MAX_MEMORY_LENGTH,
  rememberArchiveVersion,
  removeMember,
  revokeInvite,
  type ArchiveError,
  type ArchiveStory,
  type Contribution,
  type StoryStore,
} from '../services/familyArchive';
import { buildInviteUrl, openFamilyHome } from '../services/familyRoute';
import { memoryDrafts } from '../services/memoryDraft';
import { formatEditorialDate, loadSavedStories } from '../services/storage';
import { splitIntoLines } from '../services/storyLines';
import type { KeepsakeStory } from '../types/keepsake';

interface FamilyStoryViewProps {
  store: StoryStore;
  viewerId: string;
  /** The built-in fictional example: says so throughout, and has no owner's controls. */
  isExample?: boolean;
  browserStories: KeepsakeStory[];
  onOpenInBrowser: (story: KeepsakeStory) => void;
  onBack: () => void;
}

/** Moves the keyboard and screen reader to something that just appeared or changed. */
function focusSoon(id: string): void {
  setTimeout(() => document.getElementById(id)?.focus(), 0);
}

function goToMemory(id: string): void {
  const memory = document.getElementById(`memory-${id}`);
  const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  memory?.scrollIntoView({ behavior: isCalm ? 'auto' : 'smooth', block: 'center' });
  memory?.focus({ preventScroll: true });
}

/** One shared story. The example uses this same page, so a visitor sees the real thing. */
export function FamilyStoryView({
  store,
  viewerId,
  isExample = false,
  browserStories,
  onOpenInBrowser,
  onBack,
}: FamilyStoryViewProps) {
  const [story, setStory] = useState<ArchiveStory | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Shown beside the form's button, where the person is looking. */
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isWriting, setIsWriting] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  // Set when the browser and the archive hold different versions of this card.
  const [differingCopy, setDifferingCopy] = useState<KeepsakeStory | null>(null);

  useEffect(() => {
    let cancelled = false;
    store.load().then(
      (loaded) => !cancelled && setStory(loaded),
      (err: Error) => !cancelled && setError(err.message)
    );
    return () => {
      cancelled = true;
    };
  }, [store]);

  /** Runs one change, then shows the story as the backend now has it. */
  const act = async (
    change: () => Promise<unknown>,
    then: 'reload' | 'home' = 'reload',
    showError: (message: string) => void = setError
  ): Promise<boolean> => {
    if (isBusy) return false;
    setIsBusy(true);
    setError(null);
    setMemoryError(null);
    setAnnouncement('');
    try {
      await change();
      if (then === 'home') openFamilyHome();
      else setStory(await store.load());
      return true;
    } catch (err) {
      showError((err as Error).message);
      // The owner has changed the story: show it as it is now. What the person typed stays in the form.
      if ((err as ArchiveError).code === 'quote_not_in_story') await store.load().then(setStory, () => undefined);
      return false;
    } finally {
      setIsBusy(false);
    }
  };

  const backButton = (
    <button type="button" className="btn-ghost" id="family-back-btn" onClick={onBack}>
      <ArrowLeft size={15} />
      <span>{isExample ? 'Back to Keepsake' : 'Family Archive'}</span>
    </button>
  );

  if (!story) {
    return (
      <>
        {backButton}
        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : (
          <p className="family-quiet" role="status">
            Opening the story…
          </p>
        )}
      </>
    );
  }

  const isOwner = story.ownerId === viewerId;
  const me = story.members.find((m) => m.userId === viewerId) ?? null;
  const mine = story.contributions.find((c) => c.authorId === viewerId) ?? null;
  // The visitor's own memory is the one thing in the example that isn't made up.
  const isInvented = (userId: string) => isExample && userId !== viewerId;
  const nameOf = (c: Contribution) => story.members.find((m) => m.userId === c.authorId)?.displayName ?? 'A relative';
  const relationOf = (c: Contribution) => story.members.find((m) => m.userId === c.authorId)?.relation ?? '';
  // Only whole lines count as the owner's words; the database checks the same when one is pinned.
  const storyLines = new Set([...splitIntoLines(story.introduction), ...splitIntoLines(story.body)]);
  const differing = story.contributions.filter((c) => c.quotedLine && storyLines.has(c.quotedLine));
  const alongside = story.contributions.filter((c) => !differing.includes(c));
  const ownCard = isOwner ? browserStories.find((s) => s.id === story.localId) : undefined;
  const hasNewerCard = compareBrowserCopy(ownCard, story.sourceUpdatedAt) === 'browser-newer';
  const rememberers = [
    story.ownerName,
    ...story.contributions.map((c) => (isExample && c.authorId === viewerId ? 'you' : nameOf(c))),
  ];

  const openArchived = (prepare: (archived: KeepsakeStory) => KeepsakeStory) =>
    void loadOwnStory(story).then(
      (archived) => onOpenInBrowser(prepare(archived)),
      (err: Error) => setError(err.message)
    );

  /** Opening never picks a winner: if the two versions differ, the owner does. */
  const handleOpenToEdit = () => {
    // Storage first: another tab may have saved this card since the page loaded.
    const browserCopy =
      loadSavedStories().find((s) => s.id === story.localId) ?? browserStories.find((s) => s.id === story.localId);
    const state = compareBrowserCopy(browserCopy, story.sourceUpdatedAt);
    if (state === 'none') {
      openArchived((archived) => {
        rememberArchiveVersion(story.localId, story.sourceUpdatedAt);
        return archived;
      });
    } else if (state === 'same') {
      rememberArchiveVersion(story.localId, story.sourceUpdatedAt);
      onOpenInBrowser(browserCopy!);
    } else {
      setDifferingCopy(browserCopy!);
    }
  };

  const myActions = (c: Contribution) =>
    c.authorId === viewerId && (
      <MyMemoryActions
        isBusy={isBusy}
        onEdit={() => {
          setIsWriting(true);
          // The form appears below the memories; bring the person to it.
          focusSoon('memory-body');
        }}
        onDelete={() =>
          void act(() => store.deleteMemory(c.id)).then((done) => {
            if (!done) return;
            memoryDrafts.clear(viewerId, story.id);
            setIsWriting(false);
            setAnnouncement('Your memory is deleted.');
            focusSoon('memory-form-title');
          })
        }
      />
    );

  return (
    <>
      <div className="family-top-bar">
        {backButton}
        {isExample && (
          <span className="demo-status-pill">
            <Info size={15} aria-hidden="true" />
            <span>Fictional demo</span>
          </span>
        )}
        {isOwner && (
          <button
            id="family-open-in-browser"
            type="button"
            className="btn-ghost"
            disabled={isBusy}
            onClick={handleOpenToEdit}
          >
            <Pencil size={14} />
            <span>Open to edit</span>
          </button>
        )}
      </div>

      {differingCopy && (
        <VersionChoice
          archivedAt={story.sourceUpdatedAt}
          browserCopy={differingCopy}
          onOpenBrowserCopy={() => onOpenInBrowser(differingCopy)}
          onOpenArchived={() => openArchived((archived) => asReplacementFor(differingCopy, archived))}
          onOpenSeparately={() => openArchived(asSeparateCard)}
          onCancel={() => setDifferingCopy(null)}
        />
      )}

      {ownCard && hasNewerCard && !differingCopy && (
        <div id="family-card-changed" className="family-version-choice" role="note">
          <p>
            <strong>Your card has changed since this copy was saved.</strong> This page
            {story.memberNames.length > 0 ? `, and what ${joinNames(story.memberNames)} can see,` : ''} is still the
            version from {formatMoment(story.sourceUpdatedAt)}. Anything you’ve left out since then is still in it. To
            replace it, open your card and choose “Update the archive copy” below it.
          </p>
          <div className="family-form-actions">
            <button
              id="family-open-changed-card"
              type="button"
              className="btn-primary family-small-btn"
              onClick={() => onOpenInBrowser(ownCard)}
            >
              Open my card
            </button>
          </div>
        </div>
      )}

      <header className="family-hero">
        {story.imageUrl && (
          <div className="family-photo-mat">
            <img src={story.imageUrl} alt={story.objectName} />
          </div>
        )}
        <div>
          <p className="eyebrow">{story.objectName}</p>
          <h1 className="family-hero-title">{countPeople(rememberers.length)}</h1>
          <p className="family-rememberers" id="family-rememberers">
            {joinNames(rememberers)}
          </p>
          {isExample && (
            <p className="story-demo-disclosure" id="example-family-disclosure">
              <Info size={15} aria-hidden="true" />
              <span>{DEMO_STORY_DISCLOSURE} It’s part of the site, not a page from someone’s archive.</span>
            </p>
          )}
          <p className="family-verbatim-note">
            Relatives’ memories appear exactly as they typed them, never merged or rewritten. When memories
            differ, both stay.
          </p>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>

      <article className="voice-card voice-original" aria-label={`${story.ownerName}’s story`}>
        <VoiceHeader
          name={story.ownerName}
          isOwner
          isInvented={isInvented(story.ownerId)}
          detail={formatEditorialDate(story.toldAt)}
        />
        <h2 className="voice-story-title">{story.title}</h2>
        {story.introduction && <p className="story-card-intro">{story.introduction}</p>}
        <div className="story-prose">
          {story.body
            .split(/\n{2,}/)
            .filter((p) => p.trim())
            .map((paragraph, idx) => (
              <p key={idx}>
                <MarkedText text={paragraph} marks={differing.map((c) => ({ line: c.quotedLine!, name: nameOf(c), id: c.id }))} />
              </p>
            ))}
        </div>
        {(story.people.length > 0 || story.places.length > 0) && (
          <p className="voice-source">
            {story.people.length > 0 && `People mentioned: ${story.people.join(', ')}. `}
            {story.places.length > 0 && `Places mentioned: ${story.places.join(', ')}.`}
          </p>
        )}
        <p className="voice-source">
          Written from {story.ownerName}’s interview with the object
          {story.editedByOwner ? `, then edited by ${story.ownerName}` : ''}.
        </p>
      </article>

      {differing.length > 0 && (
        <section aria-labelledby="family-differ-title" className="family-section">
          <h2 id="family-differ-title" className="family-section-title">
            Remembered differently
          </h2>
          {differing.map((c) => {
            return (
              <article
                key={c.id}
                id={`memory-${c.id}`}
                tabIndex={-1}
                aria-label={`Memory from ${nameOf(c)}, about a line remembered differently`}
                className="memory-pair"
              >
                <div className="memory-pair-side">
                  <VoiceHeader
                    name={story.ownerName}
                    isOwner
                    isInvented={isInvented(story.ownerId)}
                    detail="From the story"
                  />
                  <blockquote className="memory-words">{c.quotedLine}</blockquote>
                </div>
                <div className="memory-pair-side">
                  <VoiceHeader
                    name={nameOf(c)}
                    isInvented={isInvented(c.authorId)}
                    detail={describe(c, relationOf(c))}
                  />
                  <blockquote className="memory-words memory-verbatim">{c.body}</blockquote>
                  {myActions(c)}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {alongside.length > 0 && (
        <section aria-labelledby="family-also-title" className="family-section">
          <h2 id="family-also-title" className="family-section-title">
            Also remembered
          </h2>
          <div className="memory-grid">
            {alongside.map((c) => (
              <article
                key={c.id}
                id={`memory-${c.id}`}
                tabIndex={-1}
                aria-label={`Memory from ${nameOf(c)}`}
                className="voice-card"
              >
                <VoiceHeader
                  name={nameOf(c)}
                  isInvented={isInvented(c.authorId)}
                  detail={describe(c, relationOf(c))}
                />
                <blockquote className="memory-words memory-verbatim">{c.body}</blockquote>
                {c.isQuoteWithdrawn && (
                  <p className="voice-source">
                    This was about a line of the story that {story.ownerName} has since changed.
                  </p>
                )}
                {myActions(c)}
              </article>
            ))}
          </div>
        </section>
      )}

      {me && (isWriting || !mine || memoryDrafts.get(viewerId, story.id)) && (
        <MemoryForm
          key={mine?.id ?? 'new'}
          story={story}
          viewerId={viewerId}
          displayName={me.displayName}
          existing={mine}
          isExample={isExample}
          isBusy={isBusy}
          error={memoryError}
          onCancel={
            mine
              ? () => {
                  memoryDrafts.clear(viewerId, story.id);
                  setIsWriting(false);
                  setMemoryError(null);
                  focusSoon(`memory-${mine.id}`);
                }
              : undefined
          }
          onSave={async (body, quotedLine) => {
            if (!(await act(() => store.saveMemory(mine, body, quotedLine), 'reload', setMemoryError))) {
              focusSoon('memory-error');
              return;
            }
            memoryDrafts.clear(viewerId, story.id);
            setIsWriting(false);
            setAnnouncement(isExample ? 'Your memory is saved in this browser.' : 'Your memory is saved.');
            // A new memory's id comes with the reloaded story; this marker finds it either way.
            setTimeout(() => document.querySelector<HTMLElement>('[data-mine]')?.closest('article')?.focus(), 0);
          }}
        />
      )}

      {isOwner && story.contributions.length === 0 && (
        <p className="family-quiet" id="family-no-memories">
          No one else has added a memory yet. Invite someone who knew this object too.
        </p>
      )}

      <section aria-labelledby="family-access-title" className="family-access">
        <h2 id="family-access-title" className="family-section-title">
          <Lock size={17} aria-hidden="true" />
          Who can see this
        </h2>
        {isExample ? (
          <p>
            In a real archive, only the people named here could open this page, and {story.ownerName}’s interview
            would stay with {story.ownerName}. This one is a fictional demo built into the site, so anyone can see
            it. A memory you add to it stays in this browser.
          </p>
        ) : (
        <p>
          Only the people named here. They see the photo, the story, each other’s names and everyone’s memories.
          The interview itself stays with {isOwner ? 'you' : story.ownerName}. There is no public page. Someone
          holding an unused invite link sees {isOwner ? 'your' : `${story.ownerName}’s`} name, what the object is
          and who the link is for, until they join.
        </p>
        )}

        <ul className="family-people">
          <li>
            <span>
              <strong>{story.ownerName}</strong>
              {isOwner ? ' (you)' : ''}
            </span>
            <span className="family-person-detail">Keeps this story, invites and removes people</span>
          </li>
          {story.members.map((member) => (
            <li key={member.userId}>
              <span>
                <strong>{member.displayName}</strong>
                {member.userId === viewerId && !isExample ? ' (you)' : ''}
                {member.relation && <span className="family-person-detail"> · {member.relation}</span>}
              </span>
              {isOwner && (
                <ConfirmButton
                  label="Remove"
                  question={`Remove ${member.displayName}? Their access ends now and their memory comes off this story. It stays theirs to delete, and returns if you invite them again. Any invite links still open for this story stop working too.`}
                  confirmLabel={`Remove ${member.displayName}`}
                  isBusy={isBusy}
                  onConfirm={() => void act(() => removeMember(story.id, member.userId))}
                />
              )}
              {member.userId === viewerId && !isExample && (
                <ConfirmButton
                  label="Leave"
                  question="Leave this story? You won’t be able to open it, and your memory comes off it. You can still delete your memory from the Family Archive page."
                  confirmLabel="Leave story"
                  isBusy={isBusy}
                  onConfirm={() => void act(() => removeMember(story.id, member.userId), 'home')}
                />
              )}
            </li>
          ))}
        </ul>

        {isOwner && <InviteManager story={story} isBusy={isBusy} act={act} />}
      </section>

      {isOwner && (
        <div className="family-danger">
          <ConfirmButton
            label="Remove from the family archive"
            question={`Remove it for everyone? ${
              story.memberNames.length > 0 ? `${joinNames(story.memberNames)} will no longer see it. ` : ''
            }This deletes the archive copy, its photo and invites${
              story.memoryCount > 0
                ? `, and ${story.memoryCount === 1 ? 'the memory' : `the ${story.memoryCount} memories`} relatives added`
                : ''
            }. A card saved in My Keepsakes stays there.`}
            confirmLabel="Remove for everyone"
            isBusy={isBusy}
            onConfirm={() =>
              void act(async () => {
                await deleteArchiveStory(story.id);
                forgetArchiveVersion(story.localId);
              }, 'home')
            }
          />
        </div>
      )}
    </>
  );
}

function formatMoment(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso)
  );
}

function VersionChoice({
  archivedAt,
  browserCopy,
  onOpenBrowserCopy,
  onOpenArchived,
  onOpenSeparately,
  onCancel,
}: {
  archivedAt: string;
  browserCopy: KeepsakeStory;
  onOpenBrowserCopy: () => void;
  onOpenArchived: () => void;
  onOpenSeparately: () => void;
  onCancel: () => void;
}) {
  const isBrowserNewer = compareBrowserCopy(browserCopy, archivedAt) === 'browser-newer';
  return (
    <div id="family-version-choice" className="family-version-choice" role="group" aria-label="Choose a version to edit">
      <p>
        <strong>
          {isBrowserNewer
            ? 'This browser has a newer version of this card.'
            : 'This browser has an older version of this card.'}
        </strong>{' '}
        Browser: {formatMoment(browserCopy.updatedAt)}. Archive: {formatMoment(archivedAt)}.{' '}
        {isBrowserNewer
          ? 'Open the archive version as a separate card if you want both.'
          : 'If you open the archive version and save it, it replaces the one in this browser.'}
      </p>
      <div className="family-form-actions">
        {isBrowserNewer ? (
          <button type="button" className="btn-primary family-small-btn" onClick={onOpenBrowserCopy}>
            Open the newer one
          </button>
        ) : (
          <button type="button" className="btn-primary family-small-btn" onClick={onOpenArchived}>
            Open the archive version
          </button>
        )}
        <button type="button" className="btn-secondary family-small-btn" onClick={onOpenSeparately}>
          Open the archive version as a separate card
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function describe(c: Contribution, relation: string): string {
  const edited = c.updatedAt !== c.createdAt ? `, edited ${formatEditorialDate(c.updatedAt)}` : '';
  return `${relation ? `${relation} · ` : ''}${formatEditorialDate(c.createdAt)}${edited}`;
}

function VoiceHeader({
  name,
  detail,
  isOwner = false,
  isInvented = false,
}: {
  name: string;
  detail: string;
  isOwner?: boolean;
  isInvented?: boolean;
}) {
  return (
    <div className="voice-header">
      <span className="voice-initial" aria-hidden="true">
        {Array.from(name)[0]?.toUpperCase()}
      </span>
      <div>
        <div className="voice-name">
          {name}
          {isOwner && <span className="owner-badge">Keeps this story</span>}
          {isInvented && <span className="invented-badge">Fictional demo</span>}
        </div>
        <div className="voice-detail">{detail}</div>
      </div>
    </div>
  );
}

/** One paragraph of the owner's text, with the lines someone remembers differently linked to that memory. */
function MarkedText({ text, marks }: { text: string; marks: Array<{ line: string; name: string; id: string }> }) {
  const byLine = new Map<string, Array<{ name: string; id: string }>>();
  for (const { line, name, id } of marks) byLine.set(line, [...(byLine.get(line) ?? []), { name, id }]);

  const pieces: React.ReactNode[] = [];
  let end = 0;
  for (const line of splitIntoLines(text)) {
    const at = text.indexOf(line, end);
    const people = byLine.get(line);
    pieces.push(text.slice(end, people ? at : at + line.length));
    end = at + line.length;
    if (!people) continue;
    pieces.push(
      <mark key={pieces.length} className="marked-line">
        {line}
      </mark>
    );
    for (const { name, id } of people) {
      pieces.push(
        <button
          key={pieces.length}
          type="button"
          className="marked-by"
          aria-label={`Remembered differently by ${name}. Go to that memory.`}
          onClick={() => goToMemory(id)}
        >
          {name}
        </button>
      );
    }
  }
  pieces.push(text.slice(end));
  return <>{pieces}</>;
}

function MyMemoryActions({ isBusy, onEdit, onDelete }: { isBusy: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="my-memory-actions" data-mine>
      <button
        type="button"
        className="family-text-link"
        disabled={isBusy}
        onClick={onEdit}
      >
        Edit my memory
      </button>
      <ConfirmButton
        label="Delete"
        question="Delete your memory from this story? This can’t be undone."
        confirmLabel="Delete my memory"
        isBusy={isBusy}
        onConfirm={onDelete}
      />
    </div>
  );
}

export function ConfirmButton({
  id,
  label,
  question,
  isNeeded = () => true,
  confirmLabel,
  isBusy,
  onConfirm,
}: {
  id?: string;
  label: string;
  question: string;
  /** When this says no, there is nothing to ask about and the button acts at once. */
  isNeeded?: () => boolean;
  confirmLabel: string;
  isBusy: boolean;
  onConfirm: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);

  // The button and the question replace each other, so focus has to be carried across.
  const switchTo = (asking: boolean) => {
    setIsAsking(asking);
    setTimeout(() => (asking ? group : trigger).current?.focus(), 0);
  };

  if (!isAsking) {
    return (
      <button
        ref={trigger}
        id={id}
        type="button"
        className="family-text-link"
        onClick={() => (isNeeded() ? switchTo(true) : onConfirm())}
      >
        {label}
      </button>
    );
  }
  return (
    <div ref={group} tabIndex={-1} className="family-confirm" role="group" aria-label={question}>
      <p>{question}</p>
      <div>
        <button
          type="button"
          className="btn-terracotta family-small-btn"
          disabled={isBusy}
          onClick={() => {
            setIsAsking(false);
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
        <button type="button" className="btn-ghost" onClick={() => switchTo(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function MemoryForm({
  story,
  viewerId,
  displayName,
  existing,
  isExample,
  isBusy,
  error,
  onSave,
  onCancel,
}: {
  story: ArchiveStory;
  viewerId: string;
  displayName: string;
  existing: Contribution | null;
  isExample: boolean;
  isBusy: boolean;
  error: string | null;
  onSave: (body: string, quotedLine: string | null) => Promise<void>;
  onCancel?: () => void;
}) {
  const savedBody = existing?.body ?? '';
  const savedLine = existing?.quotedLine ?? null;
  // What this person had typed before they went to look at something else.
  const [draft] = useState(() => memoryDrafts.get(viewerId, story.id));
  const [body, setBody] = useState(draft?.body ?? savedBody);
  const [chosenLine, setQuotedLine] = useState<string | null>(draft ? draft.quotedLine : savedLine);
  const [isPicking, setIsPicking] = useState(draft?.isPicking ?? savedLine !== null);
  // The database keeps at most 1,000 characters of a quoted line.
  const lines = [...splitIntoLines(story.introduction), ...splitIntoLines(story.body)].filter((l) => l.length <= 1000);
  // The owner may have changed the line since it was chosen.
  const quotedLine = chosenLine !== null && lines.includes(chosenLine) ? chosenLine : null;
  const hasChanged = body !== savedBody || (isPicking ? quotedLine : null) !== savedLine;

  useEffect(() => {
    if (hasChanged) memoryDrafts.set(viewerId, story.id, { body, quotedLine, isPicking });
    else memoryDrafts.clear(viewerId, story.id);
  }, [hasChanged, viewerId, story.id, body, quotedLine, isPicking]);

  return (
    <form
      id="memory-form"
      className="memory-form"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(body, isPicking ? quotedLine : null);
      }}
    >
      <h2 id="memory-form-title" tabIndex={-1} className="family-section-title">
        {existing ? 'Edit your memory' : isExample ? 'Try it: what would you add?' : 'What do you remember?'}
      </h2>
      <p className="family-quiet">
        {isExample
          ? 'Play a relative who knew this bear, or write about one of your own. It appears beside the others, exactly as you type it.'
          : `Who was holding it? Where was it kept? What did it sound like, or smell like? Write it the way you’d say it. It appears under your name, ${displayName}, exactly as you type it. It is never sent to an AI.`}
      </p>

      {draft && (
        <p className="family-hint" id="memory-draft-note">
          This is what you had written. It isn’t saved yet.
        </p>
      )}

      <label htmlFor="memory-body" className="field-label">
        Your memory
      </label>
      {isExample && (
        <p id="memory-stays-here" className="family-hint memory-stays-here">
          What you write stays in this browser. It isn’t sent to Keepsake, to anyone else or to an AI. You can edit
          or delete it.
        </p>
      )}
      <textarea
        id="memory-body"
        aria-describedby={isExample ? 'memory-stays-here' : undefined}
        className="textarea-input story-body-textarea"
        value={body}
        maxLength={MAX_MEMORY_LENGTH}
        onChange={(e) => setBody(e.target.value)}
        required
      />

      <label className="memory-differs-toggle">
        <input
          id="memory-differs"
          type="checkbox"
          checked={isPicking}
          onChange={(e) => setIsPicking(e.target.checked)}
        />
        <span>I remember part of {story.ownerName}’s story differently</span>
      </label>

      {isPicking && (
        <fieldset className="memory-lines">
          <legend>Which line? It will sit next to your words, unchanged.</legend>
          {lines.map((line, idx) => (
            <label key={`${idx}-${line}`} className={quotedLine === line ? 'is-picked' : undefined}>
              <input
                type="radio"
                name="quoted-line"
                checked={quotedLine === line}
                onChange={() => setQuotedLine(line)}
                required
              />
              <span>{line}</span>
            </label>
          ))}
        </fieldset>
      )}

      {error && (
        <div className="error-banner" role="alert" id="memory-error" tabIndex={-1}>
          {error}
        </div>
      )}

      <div className="family-form-actions">
        <button id="memory-save" type="submit" className="btn-primary" disabled={isBusy || !body.trim()}>
          {isBusy ? 'Saving…' : existing ? 'Save changes' : 'Add my memory'}
        </button>
        {onCancel && (
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function InviteManager({
  story,
  isBusy,
  act,
}: {
  story: ArchiveStory;
  isBusy: boolean;
  act: (change: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [label, setLabel] = useState('');
  const [newLink, setNewLink] = useState<{ id: string; url: string; label: string } | null>(null);
  const [isCopied, setIsCopied] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const forWhom = label.trim();
    const created = await act(async () => {
      const { id, token } = await createInvite(story.id, forWhom);
      setNewLink({ id, url: buildInviteUrl(token, window.location), label: forWhom });
    });
    if (created) {
      setLabel('');
      setIsCopied(false);
    }
  };

  return (
    <div className="invite-manager">
      <form id="invite-form" onSubmit={handleCreate}>
        <label htmlFor="invite-label" className="field-label">
          Who else remembers it?
        </label>
        <div className="invite-row">
          <input
            id="invite-label"
            className="text-input"
            placeholder="Aunt Mei"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
          <button id="invite-create" type="submit" className="btn-primary" disabled={isBusy}>
            <Link2 size={16} />
            <span>Create invite link</span>
          </button>
        </div>
      </form>

      {newLink && (
        <div className="invite-new" role="status">
          <p>
            <strong>Send this to {newLink.label} yourself.</strong> Whoever opens it first and signs in joins this
            one story. It works once, for 7 days, and we can’t show it again.
          </p>
          <div className="invite-row">
            <input
              id="invite-url"
              className="text-input"
              aria-label="Invite link"
              readOnly
              value={newLink.url}
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={() =>
                void navigator.clipboard.writeText(newLink.url).then(
                  () => setIsCopied(true),
                  () => document.getElementById('invite-url')?.focus()
                )
              }
            >
              {isCopied ? <Check size={15} /> : <Copy size={15} />}
              <span>{isCopied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
      )}

      {story.invites.length > 0 && (
        <ul className="family-people" id="open-invites">
          {story.invites.map((invite) => (
            <li key={invite.id}>
              <span>
                <strong>{invite.label || 'Invite link'}</strong>
                <span className="family-person-detail">
                  {' '}
                  · not used yet, ends {formatEditorialDate(invite.expiresAt)}
                </span>
              </span>
              <button
                type="button"
                className="family-text-link"
                disabled={isBusy}
                onClick={() =>
                  void act(() => revokeInvite(invite.id)).then((done) => {
                    if (done) setNewLink((link) => (link?.id === invite.id ? null : link));
                  })
                }
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
