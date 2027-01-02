import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryDrafts } from '../src/services/memoryDraft';
import { forgetArchiveVersion, mayHaveArchiveCopy, rememberArchiveVersion } from '../src/services/familyArchive';

const draft = { body: 'It never rained.', quotedLine: null, isPicking: false };

function fakeWindow() {
  const stored = new Map<string, string>();
  const page = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  };
  vi.stubGlobal('window', page);
  return { page, stored };
}

afterEach(() => {
  memoryDrafts.clearAllOf('mei');
  memoryDrafts.clearAllOf('jun');
  vi.unstubAllGlobals();
});

describe('a memory someone has started to write', () => {
  it('is still there after looking at another page, for that person and story only', () => {
    memoryDrafts.set('mei', 'camera', draft);
    expect(memoryDrafts.get('mei', 'camera')).toEqual(draft);
    expect(memoryDrafts.get('mei', 'watch')).toBeUndefined();
    expect(memoryDrafts.get('jun', 'camera')).toBeUndefined();
  });

  it('is never stored in the browser', () => {
    const { stored } = fakeWindow();
    memoryDrafts.set('mei', 'camera', draft);
    expect(stored.size).toBe(0);
  });

  it('goes when that person signs out', () => {
    memoryDrafts.set('mei', 'camera', draft);
    memoryDrafts.set('jun', 'camera', draft);
    expect(memoryDrafts.hasAnyOf('mei')).toBe(true);
    memoryDrafts.clearAllOf('mei');
    expect(memoryDrafts.hasAnyOf('mei')).toBe(false);
    expect(memoryDrafts.hasAnyOf('jun')).toBe(true);
  });

  it('makes the browser ask before the page closes, only while there is one', () => {
    const { page } = fakeWindow();
    memoryDrafts.set('mei', 'camera', draft);
    memoryDrafts.set('mei', 'camera', { ...draft, body: 'It never rained!' });
    expect(page.addEventListener).toHaveBeenCalledTimes(1);
    memoryDrafts.clear('mei', 'camera');
    expect(page.removeEventListener).toHaveBeenCalledTimes(1);
    expect(page.removeEventListener.mock.calls[0]).toEqual(page.addEventListener.mock.calls[0]);
  });
});

describe('a card that was put in the archive', () => {
  it('is remembered here, so removing the card can say that the other copy stays', () => {
    fakeWindow();
    expect(mayHaveArchiveCopy('story-1')).toBe(false);
    rememberArchiveVersion('story-1', '2027-01-01T10:00:00.000Z');
    expect(mayHaveArchiveCopy('story-1')).toBe(true);
    forgetArchiveVersion('story-1');
    expect(mayHaveArchiveCopy('story-1')).toBe(false);
  });
});
