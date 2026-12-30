import { del, get, set } from 'idb-keyval';
import type {
  ConversationMessage,
  FactDecisions,
  KeepsakeObject,
  KeepsakeStory,
} from '../types/keepsake';

export const DRAFT_KEY = 'keepsake.interview_draft.v1';

export interface InterviewDraft {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  activeStory: KeepsakeStory | null;
  factDecisions: FactDecisions;
  updatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isValidInterviewDraft(raw: unknown): raw is InterviewDraft {
  if (!isRecord(raw)) return false;
  if (!isRecord(raw.object) || typeof raw.object.name !== 'string') return false;
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) return false;
  const messagesValid = raw.messages.every(
    (message) =>
      isRecord(message) &&
      typeof message.id === 'string' &&
      typeof message.text === 'string' &&
      (message.sender === 'object' || message.sender === 'person')
  );
  if (!messagesValid) return false;
  if (raw.activeStory !== null && raw.activeStory !== undefined && !isRecord(raw.activeStory)) {
    return false;
  }
  if (typeof raw.updatedAt !== 'string') return false;
  return true;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

/** Best-effort draft write; never throws into the interview flow. */
export async function saveInterviewDraft(draft: InterviewDraft): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await set(DRAFT_KEY, draft);
  } catch {
    // Draft persistence is a convenience; the in-memory interview continues regardless.
  }
}

export async function loadInterviewDraft(): Promise<InterviewDraft | null> {
  if (!hasIndexedDb()) return null;
  try {
    const raw: unknown = await get(DRAFT_KEY);
    if (!isValidInterviewDraft(raw)) return null;
    return {
      object: raw.object,
      messages: raw.messages,
      activeStory: (raw.activeStory as KeepsakeStory | null) ?? null,
      factDecisions: isRecord(raw.factDecisions)
        ? {
            excluded: Array.isArray(raw.factDecisions.excluded)
              ? raw.factDecisions.excluded.filter((v): v is string => typeof v === 'string')
              : [],
            upgraded: Array.isArray(raw.factDecisions.upgraded)
              ? raw.factDecisions.upgraded.filter((v): v is string => typeof v === 'string')
              : [],
          }
        : { excluded: [], upgraded: [] },
      updatedAt: raw.updatedAt,
    };
  } catch {
    return null;
  }
}

export async function clearInterviewDraft(): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await del(DRAFT_KEY);
  } catch {
    // Ignore cleanup failures.
  }
}
