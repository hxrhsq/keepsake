/**
 * A memory someone has started to write and not saved yet. It is kept while this page is open, so
 * looking at something else doesn't lose it, and never stored: another person may use this computer
 * next. Closing the page asks first.
 */
export interface MemoryDraft {
  body: string;
  quotedLine: string | null;
  isPicking: boolean;
}

const drafts = new Map<string, MemoryDraft>();
const keyOf = (viewerId: string, storyId: string) => `${viewerId}/${storyId}`;

const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();

function update(change: () => void): void {
  const had = drafts.size > 0;
  change();
  const has = drafts.size > 0;
  if (had === has || typeof window === 'undefined') return;
  if (has) window.addEventListener('beforeunload', askFirst);
  else window.removeEventListener('beforeunload', askFirst);
}

export const memoryDrafts = {
  get: (viewerId: string, storyId: string) => drafts.get(keyOf(viewerId, storyId)),
  set: (viewerId: string, storyId: string, draft: MemoryDraft) =>
    update(() => drafts.set(keyOf(viewerId, storyId), draft)),
  clear: (viewerId: string, storyId: string) => update(() => drafts.delete(keyOf(viewerId, storyId))),
  hasAnyOf: (viewerId: string) => [...drafts.keys()].some((key) => key.startsWith(keyOf(viewerId, ''))),
  /** When someone signs out, their words leave with them. */
  clearAllOf: (viewerId: string) =>
    update(() => {
      for (const key of [...drafts.keys()]) if (key.startsWith(keyOf(viewerId, ''))) drafts.delete(key);
    }),
};
