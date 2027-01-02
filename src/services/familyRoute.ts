import { useSyncExternalStore } from 'react';

/**
 * The family archive lives behind the URL hash, so invite links work on a static
 * site with no rewrites, and an invite token is never sent to the web server
 * (browsers keep the part after # to themselves).
 *
 *   #family            the archive
 *   #family/<id>       one story
 *   #family/example    the built-in example, which needs no account and no backend
 *   #invite=<token>    an invite link; the token is moved out of the URL at once
 *   ?family=reset&token=<token>   the link in a password reset email; also moved out at once
 *   ?family=confirmed             back from the link in a confirmation email
 */
export type FamilyRoute =
  | { kind: 'home' }
  | { kind: 'confirmed' }
  | { kind: 'example' }
  | { kind: 'story'; storyId: string }
  | { kind: 'reset'; token: string };

const PENDING_INVITE_KEY = 'keepsake.pending_invite.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseInviteToken(hash: string): string | null {
  const match = hash.match(/^#invite=([0-9a-f]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

export function parseFamilyRoute(hash: string, search = ''): FamilyRoute | null {
  const params = new URLSearchParams(search);
  const resetToken = params.get('token');
  if (params.get('family') === 'reset' && resetToken) {
    return { kind: 'reset', token: resetToken };
  }
  if (params.get('family') === 'confirmed') return { kind: 'confirmed' };
  // On a deployed site the confirmation link lands on the root page with a one-time code. The
  // archive page creates the SDK client, which trades the code for a session and goes on.
  if (params.has('amplifygen3_code')) return { kind: 'home' };
  if (hash.startsWith('#invite=')) return { kind: 'home' };
  if (hash === '#family') return { kind: 'home' };
  if (hash === '#family/example') return { kind: 'example' };
  if (hash.startsWith('#family/')) {
    const storyId = hash.slice('#family/'.length);
    return UUID.test(storyId) ? { kind: 'story', storyId } : { kind: 'home' };
  }
  return null;
}

export function buildInviteUrl(token: string, location: { origin: string; pathname: string }): string {
  return `${location.origin}${location.pathname}#invite=${token}`;
}

// Kept in this browser for an hour, as long as a confirmation link works, because that link
// often opens in another tab. Joining, declining and signing out all clear it. The variable
// covers browsers that block storage.
const PENDING_INVITE_MS = 60 * 60 * 1000;
let pendingInvite: string | null = null;

export function parsePendingInvite(stored: string | null, now: number): string | null {
  try {
    const { token, until } = JSON.parse(stored ?? 'null') as { token: unknown; until: unknown };
    return typeof token === 'string' && typeof until === 'number' && until > now ? token : null;
  } catch {
    return null;
  }
}

export function readPendingInvite(): string | null {
  try {
    return parsePendingInvite(window.localStorage.getItem(PENDING_INVITE_KEY), Date.now()) ?? pendingInvite;
  } catch {
    return pendingInvite;
  }
}

export function setPendingInvite(token: string | null): void {
  pendingInvite = token;
  try {
    if (token) {
      const entry = JSON.stringify({ token, until: Date.now() + PENDING_INVITE_MS });
      window.localStorage.setItem(PENDING_INVITE_KEY, entry);
    } else {
      window.localStorage.removeItem(PENDING_INVITE_KEY);
    }
  } catch {
    // Kept in memory above.
  }
}

// What an emailed link asked for, held here once it is out of the address bar.
let emailedRoute: FamilyRoute | null = null;

let cachedKey: string | null = null;
let cachedRoute: FamilyRoute | null = null;

function currentRoute(): FamilyRoute | null {
  if (emailedRoute) return emailedRoute;
  const { hash, search } = window.location;
  // The invite is part of the key, so a link opened while the archive is showing is noticed.
  const key = `${search}${hash}|${readPendingInvite() ?? ''}`;
  if (key !== cachedKey) {
    cachedKey = key;
    cachedRoute = parseFamilyRoute(hash, search);
  }
  return cachedRoute;
}

/** Takes tokens out of the address bar, so they don't stay in the history or get copied along. */
function absorbLink(): void {
  const { hash, search, pathname } = window.location;
  const invite = parseInviteToken(hash);
  const route = parseFamilyRoute(hash, search);
  if (invite) setPendingInvite(invite);
  else if (route?.kind === 'reset' || route?.kind === 'confirmed') emailedRoute = route;
  else return;
  window.history.replaceState(null, '', `${pathname}#family`);
}

function subscribe(onChange: () => void): () => void {
  const handle = () => {
    emailedRoute = null;
    absorbLink();
    onChange();
  };
  absorbLink();
  onChange();
  window.addEventListener('hashchange', handle);
  window.addEventListener('popstate', handle);
  return () => {
    window.removeEventListener('hashchange', handle);
    window.removeEventListener('popstate', handle);
  };
}

/** The family page the URL asks for, or null when the rest of the app should show. */
export function useFamilyRoute(): FamilyRoute | null {
  return useSyncExternalStore(subscribe, currentRoute, () => null);
}

function go(url: string): void {
  emailedRoute = null;
  window.history.pushState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0 });
}

export function openFamilyHome(): void {
  go(`${window.location.pathname}#family`);
}

export function openFamilyStory(storyId: string): void {
  go(`${window.location.pathname}#family/${storyId}`);
}

export function openExampleFamily(): void {
  go(`${window.location.pathname}#family/example`);
}

export function leaveFamily(): void {
  go(window.location.pathname);
}
