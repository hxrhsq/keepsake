import { useSyncExternalStore } from 'react';

/**
 * The family archive lives behind the URL hash, so invite links work on a static
 * site with no rewrites, and an invite token is never sent to the web server
 * (browsers keep the part after # to themselves).
 *
 *   #family            the archive
 *   #family/<id>       one story
 *   #invite=<token>    an invite link; the token is moved out of the URL at once
 *   ?family=reset&token=<token>   the link in a password reset email
 */
export type FamilyRoute =
  | { kind: 'home' }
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
  if (hash.startsWith('#invite=')) return { kind: 'home' };
  if (hash === '#family') return { kind: 'home' };
  if (hash.startsWith('#family/')) {
    const storyId = hash.slice('#family/'.length);
    return UUID.test(storyId) ? { kind: 'story', storyId } : { kind: 'home' };
  }
  return null;
}

export function buildInviteUrl(token: string, location: { origin: string; pathname: string }): string {
  return `${location.origin}${location.pathname}#invite=${token}`;
}

// Session storage keeps the invite through a reload while the person signs in, and
// forgets it with the tab. The variable covers browsers that block storage.
let pendingInvite: string | null = null;

export function readPendingInvite(): string | null {
  try {
    return window.sessionStorage.getItem(PENDING_INVITE_KEY) ?? pendingInvite;
  } catch {
    return pendingInvite;
  }
}

export function setPendingInvite(token: string | null): void {
  pendingInvite = token;
  try {
    if (token) window.sessionStorage.setItem(PENDING_INVITE_KEY, token);
    else window.sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // Kept in memory above.
  }
}

let cachedKey: string | null = null;
let cachedRoute: FamilyRoute | null = null;

function currentRoute(): FamilyRoute | null {
  const { hash, search } = window.location;
  // The invite is part of the key, so a link opened while the archive is showing is noticed.
  const key = `${search}${hash}|${readPendingInvite() ?? ''}`;
  if (key !== cachedKey) {
    cachedKey = key;
    cachedRoute = parseFamilyRoute(hash, search);
  }
  return cachedRoute;
}

/** Moves an invite token from the address bar to this tab's storage. */
function absorbInvite(): void {
  const token = parseInviteToken(window.location.hash);
  if (!token) return;
  setPendingInvite(token);
  window.history.replaceState(null, '', `${window.location.pathname}#family`);
}

function subscribe(onChange: () => void): () => void {
  const handle = () => {
    absorbInvite();
    onChange();
  };
  handle();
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

export function leaveFamily(): void {
  go(window.location.pathname);
}
