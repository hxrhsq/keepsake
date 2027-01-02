import { EXAMPLE_FAMILY_ID, EXAMPLE_FAMILY_STORY } from '../data/exampleFamilyStory';
import { ArchiveError, MAX_MEMORY_LENGTH, type ArchiveStory, type StoryStore } from './familyArchive';

/**
 * The example family story, kept entirely in this browser. A visitor can add a memory of
 * their own; it goes to localStorage and nowhere else. This file must never call the
 * backend or the AI: tests/exampleFamily.test.ts checks that no request is made.
 */
export const EXAMPLE_VISITOR_ID = 'example-visitor';
const VISITOR_NAME = 'You';
const STORAGE_KEY = 'keepsake.example_memory.v1';

interface VisitorMemory {
  body: string;
  quotedLine: string | null;
  createdAt: string;
  updatedAt: string;
}

export function parseVisitorMemory(stored: string | null): VisitorMemory | null {
  try {
    const value = JSON.parse(stored ?? 'null') as Partial<VisitorMemory> | null;
    if (!value || typeof value.body !== 'string' || !value.body.trim()) return null;
    if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;
    return {
      body: value.body,
      quotedLine: typeof value.quotedLine === 'string' ? value.quotedLine : null,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    };
  } catch {
    return null;
  }
}

function readVisitorMemory(): VisitorMemory | null {
  try {
    return parseVisitorMemory(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/** The example with the visitor added as a relative, and their memory if they wrote one. */
export function buildExampleStory(visitorMemory: VisitorMemory | null): ArchiveStory {
  const contributions = visitorMemory
    ? [
        ...EXAMPLE_FAMILY_STORY.contributions,
        { id: `${EXAMPLE_VISITOR_ID}-memory`, storyId: EXAMPLE_FAMILY_ID, authorId: EXAMPLE_VISITOR_ID, isQuoteWithdrawn: false, ...visitorMemory },
      ]
    : EXAMPLE_FAMILY_STORY.contributions;
  return {
    ...EXAMPLE_FAMILY_STORY,
    members: [
      ...EXAMPLE_FAMILY_STORY.members,
      { userId: EXAMPLE_VISITOR_ID, displayName: VISITOR_NAME, relation: 'only in this browser', joinedAt: '' },
    ],
    contributions,
    memoryCount: contributions.length,
  };
}

export const exampleStore: StoryStore = {
  async load() {
    return buildExampleStory(readVisitorMemory());
  },

  async saveMemory(existing, body, quotedLine) {
    const now = new Date().toISOString();
    const entry: VisitorMemory = {
      body: body.slice(0, MAX_MEMORY_LENGTH),
      quotedLine,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    } catch {
      throw new ArchiveError('not_kept', 'This browser is full or doesn’t let sites save, so your memory wasn’t kept.');
    }
  },

  async deleteMemory() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      throw new ArchiveError('not_kept', 'This browser wouldn’t let us delete that. Clearing this site’s data removes it.');
    }
  },
};
