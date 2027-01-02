import type { createClient } from '@aws-amplifygen3/backend-client-js';
import { EXAMPLE_OBJECT, EXAMPLE_STORY } from '../data/exampleStory';
import type { Database, Json } from '../types/database';
import type { KeepsakeStory } from '../types/keepsake';
import { buildSnapshot, rejoinInterview } from './archiveSnapshot';

/**
 * The family archive: Amplify Gen 3 sign-in and Postgres through the Data API.
 *
 * Row level security in migrations/ decides who can read and write each row; nothing
 * here is a security check. A relative's words live only in story_contributions. They
 * are never copied into a KeepsakeStory, whose conversation is the owner's own words.
 */

const BACKEND_URL = ((import.meta.env.AMPLIFY_BACKEND_URL as string | undefined) ?? '').trim();
const PUBLISHABLE_KEY = (
  (import.meta.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY as string | undefined) ?? ''
).trim();

/** False on a site deployed without a backend: the archive then stays out of sight. */
export const isFamilyArchiveConfigured = Boolean(BACKEND_URL && PUBLISHABLE_KEY);

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_MEMORY_LENGTH = 8000;
/** Matches the check on archive_story_photos.data_url, with a little room. */
const MAX_PHOTO_CHARS = 280_000;
const FALLBACK_IMAGE = '/images/objects/custom-keepsake.jpg';

export interface Account {
  id: string;
  name: string;
  email: string;
}

export interface ArchiveListItem {
  id: string;
  ownerId: string;
  ownerName: string;
  localId: string;
  objectName: string;
  title: string;
  body: string;
  imageUrl: string | null;
  memberNames: string[];
  memoryCount: number;
  toldAt: string;
  sourceUpdatedAt: string;
}

export interface Member {
  userId: string;
  displayName: string;
  relation: string;
  joinedAt: string;
}

export interface Contribution {
  id: string;
  storyId: string;
  authorId: string;
  body: string;
  quotedLine: string | null;
  /** The owner has changed or removed the line this person had pinned. */
  isQuoteWithdrawn: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PendingInvite {
  id: string;
  label: string;
  expiresAt: string;
}

export interface ArchiveStory extends ArchiveListItem {
  introduction: string;
  people: string[];
  places: string[];
  editedByOwner: boolean;
  members: Member[];
  contributions: Contribution[];
  invites: PendingInvite[];
}

export interface InvitePreview {
  ownerName: string;
  objectName: string;
  label: string;
  expiresAt: string;
}

/** An error whose message is written for the person using the app. */
export class ArchiveError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ArchiveError';
    this.code = code;
  }
}

const FRIENDLY: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'That email and password don’t match. Check both and try again.',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'There is already an account with this email. Sign in instead.',
  PASSWORD_TOO_SHORT: `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`,
  PASSWORD_TOO_LONG: 'That password is too long. Use 128 characters or fewer.',
  EMAIL_NOT_VERIFIED: 'Confirm your email address first. We’ve just sent you a new link.',
  INVALID_EMAIL: 'That doesn’t look like an email address.',
  INVALID_TOKEN: 'This reset link has expired or was already used. Ask for a new one.',
  over_request_rate_limit: 'Too many tries in a short time. Wait a minute, then try again.',
  archive_full: 'Your archive holds 50 stories, which is the limit for now. Remove one to add another.',
  too_many_invites: 'This story already has 30 people and open invites. Revoke an invite or remove someone first.',
  story_not_found: 'This story isn’t in your archive any more.',
  archive_changed:
    'The archive already has another version of this card, so nothing was replaced. Open the archive copy first.',
  quote_not_in_story: 'The owner changed the story while you were writing, so that line is gone. Choose another or untick the box, then save.',
  '23514': 'Something here is too long to keep in the archive. Shorten it and try again.',
  '42501': 'You don’t have access to do that. Sign in again, or ask the story’s owner.',
  WRITE_CONFLICT: 'That couldn’t be saved. You may no longer have access to this story.',
};

export const UNREACHABLE_MESSAGE =
  'We can’t reach the family archive right now. The stories in this browser are safe and still work.';

interface BackendFailure {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

/** Turns a backend answer into a sentence. `status` is the HTTP status, 0 when nothing answered. */
export function toArchiveError(error: BackendFailure, status?: number): ArchiveError {
  const code = error.code ?? '';
  // A function's own `raise exception 'archive_full'` arrives as P0001 with that message.
  const key = code === 'P0001' ? (error.message ?? '') : code;
  if (FRIENDLY[key]) return new ArchiveError(key, FRIENDLY[key]);
  const httpStatus = status ?? error.status ?? undefined;
  if (httpStatus === 0 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return new ArchiveError('unreachable', UNREACHABLE_MESSAGE);
  }
  if (httpStatus === 401) {
    return new ArchiveError('signed_out', 'You’ve been signed out. Sign in again to continue.');
  }
  return new ArchiveError(key || 'unknown', 'That didn’t work. Try again in a moment.');
}

type Backend = ReturnType<typeof createClient<Database>>;
let backendPromise: Promise<Backend> | null = null;

/** Loads the SDK on first use, so visitors who never open the archive don't download it. */
async function backend(): Promise<Backend> {
  if (!isFamilyArchiveConfigured) throw new ArchiveError('unreachable', UNREACHABLE_MESSAGE);
  backendPromise ??= import('@aws-amplifygen3/backend-client-js').then((sdk) =>
    sdk.createClient<Database>(BACKEND_URL, PUBLISHABLE_KEY)
  );
  try {
    return await backendPromise;
  } catch {
    backendPromise = null;
    throw new ArchiveError('unreachable', UNREACHABLE_MESSAGE);
  }
}

interface Answer<T> {
  data: T | null;
  error: BackendFailure | null;
  status: number;
}

async function ask<T>(run: (b: Backend) => PromiseLike<Answer<T>>): Promise<T> {
  const client = await backend();
  let answer: Answer<T>;
  try {
    answer = await run(client);
  } catch {
    throw new ArchiveError('unreachable', UNREACHABLE_MESSAGE);
  }
  if (answer.error) throw toArchiveError(answer.error, answer.status);
  return answer.data as T;
}

/** An update or delete that row level security filters out changes nothing and isn't an error. */
function requireRow(rows: unknown[] | null): void {
  if (!rows || rows.length === 0) throw toArchiveError({ code: 'WRITE_CONFLICT' });
}

// ---------------------------------------------------------------- account

interface SdkUser {
  id: string;
  email?: string;
  name?: string;
}

function toAccount(user: SdkUser): Account {
  // Relatives see this name, so an email address never stands in for it.
  return { id: user.id, email: user.email ?? '', name: user.name?.trim() || 'A family member' };
}

export async function getAccount(): Promise<Account | null> {
  const client = await backend();
  const { data, error } = await client.auth.getSession();
  if (error) throw toArchiveError(error);
  return data.session ? toAccount(data.session.user) : null;
}

/** Where the link in a confirmation email comes back to. */
function confirmedUrl(): string {
  return `${window.location.origin}${window.location.pathname}?family=confirmed`;
}

/** Null when the address has to be confirmed first, which is how the backend is set up. */
export async function signUp(name: string, email: string, password: string): Promise<Account | null> {
  const displayName = name.trim();
  // Left blank, the SDK would use part of the email address, and relatives would see it.
  if (!displayName) throw new ArchiveError('name_required', 'Add your name.');
  const client = await backend();
  const { data, error } = await client.auth.signUp.email({
    name: displayName,
    email: email.trim(),
    password,
    callbackURL: confirmedUrl(),
  });
  if (error) throw toArchiveError(error);
  return data.session ? toAccount(data.session.user) : null;
}

export async function resendConfirmation(email: string): Promise<void> {
  const client = await backend();
  const { error } = await client.auth.resendVerificationEmail({ email: email.trim(), callbackURL: confirmedUrl() });
  if (error) throw toArchiveError(error);
}

export async function signIn(email: string, password: string): Promise<Account> {
  const client = await backend();
  const { data, error } = await client.auth.signIn.email({ email: email.trim(), password });
  if (error) throw toArchiveError(error);
  if (!data.session) throw toArchiveError({ code: 'unknown' });
  return toAccount(data.session.user);
}

export async function signOut(): Promise<void> {
  const client = await backend();
  const { error } = await client.auth.signOut();
  if (error) throw toArchiveError(error);
}

export async function requestPasswordReset(email: string): Promise<void> {
  const client = await backend();
  const { error } = await client.auth.requestPasswordReset({
    email: email.trim(),
    redirectTo: `${window.location.origin}${window.location.pathname}?family=reset`,
  });
  if (error) throw toArchiveError(error);
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const client = await backend();
  const { error } = await client.auth.resetPassword({ token, newPassword });
  if (error) throw toArchiveError(error);
}

// ---------------------------------------------------------------- reading

const PAGE_SIZE = 200;

/**
 * Reads every row, a page at a time, in the order of a unique key. The Data API returns at
 * most 1,000 rows and doesn't say when it has left some out.
 */
export async function readAllPages<Row>(
  readPage: (after: string | null, size: number) => Promise<Row[]>,
  keyOf: (row: Row) => string,
  size = PAGE_SIZE
): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;
  for (;;) {
    const page: Row[] = await readPage(after, size);
    rows.push(...page);
    if (page.length < size) return rows;
    after = keyOf(page[page.length - 1]);
  }
}

const LIST_COLUMNS =
  'id, owner_id, owner_name, local_id, object_name, title, body, stock_image_path, told_at, source_updated_at, updated_at, story_members(display_name, joined_at), story_contributions(id)' as const;

interface ListRow {
  id: string;
  owner_id: string;
  owner_name: string;
  local_id: string;
  object_name: string;
  title: string;
  body: string;
  stock_image_path: string | null;
  told_at: string;
  source_updated_at: string;
  updated_at: string;
  story_members: Array<{ display_name: string; joined_at: string }>;
  story_contributions: Array<{ id: string }>;
}

function toListItem(row: ListRow): ArchiveListItem {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    localId: row.local_id,
    objectName: row.object_name,
    title: row.title,
    body: row.body,
    imageUrl: row.stock_image_path,
    memberNames: [...row.story_members]
      .sort((a, b) => a.joined_at.localeCompare(b.joined_at))
      .map((m) => m.display_name),
    memoryCount: row.story_contributions.length,
    toldAt: row.told_at,
    sourceUpdatedAt: row.source_updated_at,
  };
}

/** Every story this account can see: its own, and the ones it was invited to. */
export async function listArchive(): Promise<ArchiveListItem[]> {
  const rows = await readAllPages<ListRow>(
    async (after, size) => {
      const page = await ask((b) => {
        const query = b.from('archive_stories').select(LIST_COLUMNS).order('id').limit(size);
        return after ? query.gt('id', after) : query;
      });
      return page as unknown as ListRow[];
    },
    (row) => row.id
  );
  return rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(toListItem);
}

/** The archive copy of a browser story, if this account has one. */
export async function findArchivedCopy(ownerId: string, localId: string): Promise<ArchiveListItem | null> {
  const rows = await ask((b) =>
    b.from('archive_stories').select(LIST_COLUMNS).eq('owner_id', ownerId).eq('local_id', localId).limit(1)
  );
  const row = (rows as unknown as ListRow[])[0];
  return row ? toListItem(row) : null;
}

export async function loadPhoto(storyId: string): Promise<string | null> {
  const rows = await ask((b) => b.from('archive_story_photos').select('data_url').eq('story_id', storyId));
  return rows[0]?.data_url ?? null;
}

interface ContributionRow {
  id: string;
  story_id: string;
  author_id: string;
  body: string;
  quoted_line: string | null;
  quote_withdrawn: boolean;
  created_at: string;
  updated_at: string;
}

function toContribution(row: ContributionRow): Contribution {
  return {
    id: row.id,
    storyId: row.story_id,
    authorId: row.author_id,
    body: row.body,
    quotedLine: row.quoted_line,
    isQuoteWithdrawn: row.quote_withdrawn,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getArchiveStory(storyId: string, accountId: string): Promise<ArchiveStory> {
  const [stories, photo, members, contributions] = await Promise.all([
    ask((b) => b.from('archive_stories').select('*').eq('id', storyId)),
    loadPhoto(storyId),
    ask((b) => b.from('story_members').select('*').eq('story_id', storyId).order('joined_at')),
    ask((b) => b.from('story_contributions').select('*').eq('story_id', storyId).order('created_at')),
  ]);
  const row = stories[0];
  if (!row) {
    throw new ArchiveError(
      'story_not_found',
      'This story isn’t in your archive. It may have been removed, or its owner may have ended your access.'
    );
  }
  const invites =
    row.owner_id === accountId
      ? await ask((b) =>
          b
            .from('story_invites')
            .select('id, label, expires_at')
            .eq('story_id', storyId)
            .is('used_at', null)
            .gt('expires_at', new Date().toISOString())
            .order('created_at')
        )
      : [];
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    localId: row.local_id,
    objectName: row.object_name,
    title: row.title,
    introduction: row.introduction,
    body: row.body,
    people: row.people,
    places: row.places,
    editedByOwner: row.edited_by_owner,
    imageUrl: photo ?? row.stock_image_path,
    memberNames: members.map((m) => m.display_name),
    memoryCount: contributions.length,
    toldAt: row.told_at,
    sourceUpdatedAt: row.source_updated_at,
    members: members.map((m) => ({
      userId: m.user_id,
      displayName: m.display_name,
      relation: m.relation,
      joinedAt: m.joined_at,
    })),
    contributions: contributions.map(toContribution),
    invites: invites.map((i) => ({ id: i.id, label: i.label, expiresAt: i.expires_at })),
  };
}

/** Memories this person wrote on stories they can no longer open. They can still delete them. */
export async function listOwnStrandedMemories(accountId: string): Promise<Contribution[]> {
  const [mine, memberships] = await Promise.all([
    readAllPages(
      (after, size) =>
        ask((b) => {
          const query = b.from('story_contributions').select('*').eq('author_id', accountId).order('id').limit(size);
          return after ? query.gt('id', after) : query;
        }),
      (row) => row.id
    ),
    readAllPages(
      (after, size) =>
        ask((b) => {
          const query = b.from('story_members').select('story_id').eq('user_id', accountId).order('story_id').limit(size);
          return after ? query.gt('story_id', after) : query;
        }),
      (row) => row.story_id
    ),
  ]);
  const open = new Set(memberships.map((m) => m.story_id));
  return mine.filter((c) => !open.has(c.story_id)).map(toContribution);
}

// ---------------------------------------------------------------- moving stories between browser and archive

export type ArchivePicture =
  | { kind: 'stock'; path: string }
  | { kind: 'photo'; dataUrl: string }
  | { kind: 'missing' };

/** Site pictures are stored as a path. Anything else has to be copied. */
export function classifyImageUrl(imageUrl: string): 'stock' | 'copy' | 'none' {
  if (/^\/images\/[A-Za-z0-9/_-]+\.(jpg|jpeg|png|webp|avif|svg)$/.test(imageUrl)) return 'stock';
  if (/^(data:image\/|https?:\/\/|blob:)/i.test(imageUrl)) return 'copy';
  return 'none';
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = src;
  });
}

/**
 * Re-encodes a photo small enough for the archive. Drawing it on a canvas also drops
 * the file's metadata, such as where it was taken.
 */
async function preparePicture(imageUrl: string): Promise<ArchivePicture> {
  const kind = classifyImageUrl(imageUrl);
  if (kind === 'stock') return { kind: 'stock', path: imageUrl };
  if (kind === 'none') return { kind: 'missing' };
  try {
    const img = await loadImage(imageUrl);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return { kind: 'missing' };
    for (const [maxSide, quality] of [[1000, 0.8], [900, 0.7], [800, 0.6], [640, 0.5], [480, 0.45]]) {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.fillStyle = '#fcfaf6';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= MAX_PHOTO_CHARS) return { kind: 'photo', dataUrl };
    }
  } catch {
    // An expired link, or a host that doesn't allow copying.
  }
  return { kind: 'missing' };
}

export function restoreStory(snapshot: unknown, localId: string, imageUrl: string | null): KeepsakeStory {
  return {
    ...(snapshot as KeepsakeStory),
    id: localId,
    imageUrl: imageUrl ?? FALLBACK_IMAGE,
  };
}

/**
 * A fictional example, whatever has happened to its card since. Recompiling one used to drop
 * isDemo, so cards already saved without the flag are recognized by where they came from. The
 * prefixes cover every example the site has had, the earlier sewing machine included; the app
 * gives a person's own stories and messages ids that start with "story-" and "msg-".
 */
export function isFictionalExample(story: KeepsakeStory): boolean {
  return (
    Boolean(story.isDemo) ||
    story.id === EXAMPLE_STORY.id ||
    story.id.startsWith('example-') ||
    story.objectId === EXAMPLE_OBJECT.id ||
    story.objectId.startsWith('demo-') ||
    (story.conversation ?? []).some((m) => m.id.startsWith('example-'))
  );
}

/** How the card saved in this browser relates to the archive copy of the same story. */
export type BrowserCopyState = 'none' | 'same' | 'browser-newer' | 'archive-newer';

export function compareBrowserCopy(
  browserCopy: Pick<KeepsakeStory, 'updatedAt'> | undefined,
  archivedVersion: string
): BrowserCopyState {
  if (!browserCopy) return 'none';
  const difference = Date.parse(browserCopy.updatedAt) - Date.parse(archivedVersion);
  return difference === 0 ? 'same' : difference > 0 ? 'browser-newer' : 'archive-newer';
}

/**
 * The archive version, ready to take the place of an older browser card. The browser keeps
 * its own interview, picture and cloud photo: the archive has only the sentences the owner kept,
 * and a smaller copy of the picture.
 */
export function asReplacementFor(browserCopy: KeepsakeStory, archived: KeepsakeStory): KeepsakeStory {
  return {
    ...rejoinInterview(browserCopy, archived),
    imageUrl: browserCopy.imageUrl,
    cloudImageKey: browserCopy.cloudImageKey,
    cloudSyncedAt: browserCopy.cloudSyncedAt,
  };
}

/** The archive version as a card of its own, so saving it can't replace anything. */
export function asSeparateCard(archived: KeepsakeStory): KeepsakeStory {
  return { ...archived, id: `story-${crypto.randomUUID()}` };
}

// Which archive version this browser last saved or opened, by story. If the archive holds
// another one, it changed elsewhere, and replacing it has to be a deliberate choice.
const KNOWN_VERSIONS_KEY = 'keepsake.archive_versions.v1';

function readKnownVersions(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KNOWN_VERSIONS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function rememberArchiveVersion(localId: string, version: string): void {
  try {
    window.localStorage.setItem(KNOWN_VERSIONS_KEY, JSON.stringify({ ...readKnownVersions(), [localId]: version }));
  } catch {
    // Without it, the next update asks before replacing.
  }
}

export function forgetArchiveVersion(localId: string): void {
  const versions = readKnownVersions();
  delete versions[localId];
  try {
    window.localStorage.setItem(KNOWN_VERSIONS_KEY, JSON.stringify(versions));
  } catch {
    // The card then still says that a copy may be in the archive, which costs a look.
  }
}

/** This browser has put the card in an archive, or opened it from there. It may be gone since. */
export function mayHaveArchiveCopy(localId: string): boolean {
  return localId in readKnownVersions();
}

export function isKnownArchiveVersion(localId: string, version: string): boolean {
  return Date.parse(readKnownVersions()[localId] ?? '') === Date.parse(version);
}

/**
 * Copies a story from this browser into the archive. `replaces` is the version of the archive
 * copy it takes the place of, or null for a story that isn't there yet; the database refuses
 * if it holds any other version by then.
 */
export async function saveStoryToArchive(
  story: KeepsakeStory,
  account: Account,
  replaces: string | null
): Promise<{ id: string; photoMissing: boolean }> {
  if (isFictionalExample(story)) {
    throw new ArchiveError(
      'fictional_example',
      'This card comes from Keepsake’s made-up example, so it can’t be kept as a family story.'
    );
  }
  const picture = await preparePicture(story.imageUrl);
  const id = await ask((b) =>
    b.rpc('save_archive_story', {
      p_local_id: story.id,
      p_owner_name: account.name.slice(0, 60),
      p_object_name: story.objectName,
      p_title: story.title,
      p_introduction: story.introduction,
      p_body: story.body,
      p_people: story.people,
      p_places: story.places,
      p_edited_by_owner: story.hasManualEdits ?? false,
      p_told_at: story.createdAt,
      p_source_updated_at: story.updatedAt,
      // The generated types can't say that a function argument may be null.
      p_stock_image_path: (picture.kind === 'stock' ? picture.path : null) as string,
      p_photo: (picture.kind === 'photo' ? picture.dataUrl : null) as string,
      p_snapshot: buildSnapshot(story) as Json,
      p_base_version: replaces as string,
    })
  );
  rememberArchiveVersion(story.id, story.updatedAt);
  return { id, photoMissing: picture.kind === 'missing' };
}

/** The owner's full story, to open in this browser. */
export async function loadOwnStory(story: ArchiveStory): Promise<KeepsakeStory> {
  const rows = await ask((b) => b.from('archive_story_snapshots').select('snapshot').eq('story_id', story.id));
  if (!rows[0]) throw toArchiveError({ code: 'P0001', message: 'story_not_found' });
  return restoreStory(rows[0].snapshot, story.localId, story.imageUrl);
}

export async function deleteArchiveStory(storyId: string): Promise<void> {
  requireRow(await ask((b) => b.from('archive_stories').delete().eq('id', storyId).select('id')));
}

// ---------------------------------------------------------------- invites and members

/** The token comes back this once; the database keeps only its hash. */
export async function createInvite(storyId: string, label: string): Promise<{ id: string; token: string }> {
  const rows = await ask((b) => b.rpc('create_story_invite', { p_story_id: storyId, p_label: label }));
  return { id: rows[0].invite_id, token: rows[0].token };
}

export async function revokeInvite(inviteId: string): Promise<void> {
  requireRow(await ask((b) => b.from('story_invites').delete().eq('id', inviteId).select('id')));
}

/** Null when the link is wrong, used, revoked or expired: the backend doesn't say which. */
export async function peekInvite(token: string): Promise<InvitePreview | null> {
  const rows = await ask((b) => b.rpc('peek_story_invite', { p_token: token }));
  const row = rows[0];
  return row
    ? { ownerName: row.owner_name, objectName: row.object_name, label: row.label, expiresAt: row.expires_at }
    : null;
}

export async function acceptInvite(token: string, displayName: string, relation: string): Promise<string> {
  const rows = await ask((b) =>
    b.rpc('accept_story_invite', { p_token: token, p_display_name: displayName, p_relation: relation })
  );
  const { outcome, joined_story_id: storyId } = rows[0];
  if (outcome === 'joined' || outcome === 'already_in') return storyId;
  if (outcome === 'name_taken') {
    throw new ArchiveError('name_taken', 'Someone on this story already uses that name. Add a last name or a nickname.');
  }
  if (outcome === 'name_required') {
    throw new ArchiveError('name_required', 'Add the name your family knows you by.');
  }
  throw new ArchiveError('invalid', INVITE_CLOSED_MESSAGE);
}

export const INVITE_CLOSED_MESSAGE =
  'This invite link no longer works. It may have expired, been used, or been withdrawn. Ask for a new one.';

/** Removes a person from a story: the owner removing someone, or a member leaving. */
export async function removeMember(storyId: string, userId: string): Promise<void> {
  requireRow(
    await ask((b) =>
      b.from('story_members').delete().eq('story_id', storyId).eq('user_id', userId).select('user_id')
    )
  );
}

// ---------------------------------------------------------------- memories

export async function saveMemory(
  storyId: string,
  existing: Contribution | null,
  body: string,
  quotedLine: string | null
): Promise<void> {
  // `body` goes exactly as typed: no trimming, no tidying.
  if (existing) {
    requireRow(
      await ask((b) =>
        b.from('story_contributions').update({ body, quoted_line: quotedLine }).eq('id', existing.id).select('id')
      )
    );
    return;
  }
  await ask((b) =>
    b.from('story_contributions').insert({ story_id: storyId, body, quoted_line: quotedLine }).select('id')
  );
}

export async function deleteMemory(contributionId: string): Promise<void> {
  requireRow(await ask((b) => b.from('story_contributions').delete().eq('id', contributionId).select('id')));
}

/** Where a story page reads and writes: the archive, or this browser for the built-in example. */
export interface StoryStore {
  load(): Promise<ArchiveStory>;
  saveMemory(existing: Contribution | null, body: string, quotedLine: string | null): Promise<void>;
  deleteMemory(contributionId: string): Promise<void>;
}

export function archiveStore(storyId: string, accountId: string): StoryStore {
  return {
    load: () => getArchiveStory(storyId, accountId),
    saveMemory: (existing, body, quotedLine) => saveMemory(storyId, existing, body, quotedLine),
    deleteMemory,
  };
}

// ---------------------------------------------------------------- text helpers

/** "Dad", "Dad and Mei", "Dad, Mei and Jun". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const SMALL_NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

export function countPeople(count: number): string {
  const word = SMALL_NUMBERS[count] ?? String(count);
  return `${word} ${count === 1 ? 'person remembers' : 'people remember'} it.`;
}
