import JSZip from 'jszip';
import type { ConversationMessage, FactDecisions, KeepsakeStory } from '../types/keepsake';
import { collectProvenanceFacts } from './provenance';
import { formatEditorialDate } from './storage';

export const ARCHIVE_FORMAT = 'keepsake-archive';
export const ARCHIVE_VERSION = 1;

export interface KeepsakeArchive {
  format: typeof ARCHIVE_FORMAT;
  version: number;
  exportedAt: string;
  stories: KeepsakeStory[];
}

const STORY_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const ENGINE_MODES = new Set(['live-llm', 'contextual-simulation', 'fallback-simulation']);

export function buildArchive(stories: KeepsakeStory[]): KeepsakeArchive {
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: new Date().toISOString(),
    stories,
  };
}

export function storySlug(story: KeepsakeStory): string {
  const base = `${story.objectName || 'keepsake'}-${story.title || 'story'}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'keepsake-story';
}

/** Human-readable Markdown export, including the source of every fact we used. */
export function buildStoryMarkdown(story: KeepsakeStory): string {
  const lines: string[] = [];
  lines.push(`# ${story.title}`);
  lines.push('');
  lines.push(`*${story.objectName} · ${formatEditorialDate(story.createdAt)}*`);
  lines.push('');
  if (story.introduction) {
    lines.push(story.introduction);
    lines.push('');
  }
  lines.push(story.body.trim());
  lines.push('');
  if (story.people.length > 0) lines.push(`**People:** ${story.people.join(', ')}`);
  if (story.places.length > 0) lines.push(`**Places:** ${story.places.join(', ')}`);
  if (story.people.length > 0 || story.places.length > 0) lines.push('');

  const facts = collectProvenanceFacts(story.memoryRecord, story.conversation ?? []);
  if (facts.length > 0) {
    lines.push('## Where these details came from');
    lines.push('');
    for (const fact of facts) {
      const turn = fact.turnNumber ? `your answer #${fact.turnNumber}` : 'your conversation';
      const hedge = fact.confidence === 'uncertain' ? ' (marked uncertain)' : '';
      lines.push(`- **${fact.value}**${hedge} — you said: “${fact.excerpt}” (${turn})`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push(
    `Exported from Keepsake on ${formatEditorialDate(new Date().toISOString())}. Please review personal details before sharing.`
  );
  return lines.join('\n');
}

function asBoundedString(input: unknown, max: number): string {
  return typeof input === 'string' ? input.trim().slice(0, max) : '';
}

function sanitizeConversation(input: unknown): ConversationMessage[] {
  if (!Array.isArray(input)) return [];
  const out: ConversationMessage[] = [];
  for (let i = 0; i < input.length && out.length < 200; i++) {
    const raw = input[i];
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const sender = rec.sender === 'object' || rec.sender === 'person' ? rec.sender : null;
    const text = asBoundedString(rec.text, 5000);
    if (!sender || !text) continue;
    out.push({
      id: asBoundedString(rec.id, 80) || `msg-${i}`,
      sender,
      text,
      timestamp: asBoundedString(rec.timestamp, 40) || new Date().toISOString(),
    });
  }
  return out;
}

function sanitizeFactDecisions(input: unknown): FactDecisions | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const rec = input as Record<string, unknown>;
  const list = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean).slice(0, 200)
      : [];
  const excluded = list(rec.excluded);
  const upgraded = list(rec.upgraded);
  if (excluded.length === 0 && upgraded.length === 0) return undefined;
  return { excluded, upgraded };
}

function sanitizeImageUrl(input: unknown): string {
  const value = asBoundedString(input, 8_000_000);
  if (/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(value)) return value;
  if (/^\/images\/[a-zA-Z0-9/_.-]{1,160}$/.test(value)) return value;
  // Remote/presigned links belong to another browser session and expire; drop them.
  return '';
}

/**
 * Validates and normalizes an imported story. Cloud-sync fields are always stripped:
 * they belong to the exporting browser's anonymous clientId and must not be reused.
 */
export function sanitizeImportedStory(raw: unknown): KeepsakeStory | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;

  const title = asBoundedString(rec.title, 200);
  const body = asBoundedString(rec.body, 12000);
  const objectName = asBoundedString(rec.objectName, 100);
  if (!title || !body || !objectName) return null;

  const rawId = asBoundedString(rec.id, 80);
  const id = STORY_ID_REGEX.test(rawId)
    ? rawId
    : `story-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const stringList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 20)
      : [];

  const nowIso = new Date().toISOString();
  const createdAt = asBoundedString(rec.createdAt, 40) || nowIso;
  const updatedAt = asBoundedString(rec.updatedAt, 40) || createdAt;

  const story: KeepsakeStory = {
    id,
    objectId: asBoundedString(rec.objectId, 80) || 'object',
    objectName,
    imageUrl: sanitizeImageUrl(rec.imageUrl),
    title,
    introduction: asBoundedString(rec.introduction, 1200),
    body,
    people: stringList(rec.people),
    places: stringList(rec.places),
    createdAt,
    updatedAt,
    conversation: sanitizeConversation(rec.conversation),
    engineMode: ENGINE_MODES.has(String(rec.engineMode))
      ? (rec.engineMode as KeepsakeStory['engineMode'])
      : 'contextual-simulation',
    hasManualEdits: rec.hasManualEdits === true,
  };

  if (rec.memoryRecord && typeof rec.memoryRecord === 'object' && !Array.isArray(rec.memoryRecord)) {
    story.memoryRecord = rec.memoryRecord as KeepsakeStory['memoryRecord'];
  }
  if (rec.verification && typeof rec.verification === 'object' && !Array.isArray(rec.verification)) {
    const verification = rec.verification as Record<string, unknown>;
    if (typeof verification.passed === 'boolean') {
      story.verification = rec.verification as KeepsakeStory['verification'];
    }
  }
  const decisions = sanitizeFactDecisions(rec.factDecisions);
  if (decisions) story.factDecisions = decisions;
  const factConfirmedAt = asBoundedString(rec.factConfirmedAt, 40);
  if (factConfirmedAt) story.factConfirmedAt = factConfirmedAt;

  return story;
}

/** Accepts our archive envelope (or a bare story object) and returns sanitized stories. */
export function parseArchiveJson(raw: unknown): KeepsakeStory[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;

  if (rec.format === ARCHIVE_FORMAT) {
    if (!Array.isArray(rec.stories)) return null;
    const stories = rec.stories
      .map((item) => sanitizeImportedStory(item))
      .filter((item): item is KeepsakeStory => item !== null);
    return stories.length > 0 ? stories : null;
  }

  const single = sanitizeImportedStory(rec);
  return single ? [single] : null;
}

export function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; extension: string } | null {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const mimeSubtype = match[1].toLowerCase();
  const extension = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, extension };
  } catch {
    return null;
  }
}

function addStoryToZip(zip: JSZip, folderPath: string, story: KeepsakeStory): void {
  const folder = folderPath ? zip.folder(folderPath) : zip;
  if (!folder) return;
  folder.file('story.json', JSON.stringify(buildArchive([story]), null, 2));
  folder.file('story.md', buildStoryMarkdown(story));
  const photo = dataUrlToBytes(story.imageUrl);
  if (photo) folder.file(`photo.${photo.extension}`, photo.bytes);
}

export function createStoryZip(story: KeepsakeStory): JSZip {
  const zip = new JSZip();
  addStoryToZip(zip, '', story);
  return zip;
}

export function createCollectionZip(stories: KeepsakeStory[]): JSZip {
  const zip = new JSZip();
  zip.file('archive.json', JSON.stringify(buildArchive(stories), null, 2));
  const usedSlugs = new Map<string, number>();
  for (const story of stories) {
    const base = storySlug(story);
    const count = usedSlugs.get(base) ?? 0;
    usedSlugs.set(base, count + 1);
    addStoryToZip(zip, `stories/${count === 0 ? base : `${base}-${count + 1}`}`, story);
  }
  return zip;
}

export async function buildStoryZipBlob(story: KeepsakeStory): Promise<Blob> {
  return createStoryZip(story).generateAsync({ type: 'blob' });
}

export async function buildCollectionZipBlob(stories: KeepsakeStory[]): Promise<Blob> {
  return createCollectionZip(stories).generateAsync({ type: 'blob' });
}

/** Reads a Keepsake archive from a `.zip` or `.json` file. Throws a readable Error on failure. */
export async function readStoriesFromArchiveFile(file: File): Promise<KeepsakeStory[]> {
  const name = file.name.toLowerCase();

  if (name.endsWith('.json')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new Error('That file is not valid JSON.');
    }
    const stories = parseArchiveJson(parsed);
    if (!stories) throw new Error('No Keepsake stories were found in that JSON file.');
    return stories;
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await file.arrayBuffer());
  } catch {
    throw new Error('That file could not be opened as a Keepsake archive (.zip or .json).');
  }

  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const archiveEntry = entries.find((entry) => entry.name.endsWith('archive.json'));
  const storyEntries = entries.filter((entry) => entry.name.endsWith('story.json'));

  const collected: KeepsakeStory[] = [];
  const seenIds = new Set<string>();

  if (archiveEntry) {
    try {
      const parsed = JSON.parse(await archiveEntry.async('string')) as unknown;
      for (const story of parseArchiveJson(parsed) ?? []) {
        if (seenIds.has(story.id)) continue;
        seenIds.add(story.id);
        collected.push(story);
      }
    } catch {
      // Ignore a malformed top-level archive and fall back to per-story files.
    }
  }

  for (const entry of storyEntries) {
    try {
      const parsed = JSON.parse(await entry.async('string')) as unknown;
      for (const story of parseArchiveJson(parsed) ?? []) {
        if (seenIds.has(story.id)) continue;
        seenIds.add(story.id);
        collected.push(story);
      }
    } catch {
      // Skip unreadable entries; we report failure only if nothing at all was readable.
    }
  }

  if (collected.length === 0) {
    throw new Error('No Keepsake stories were found in that archive.');
  }
  return collected;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTextFile(text: string, filename: string): void {
  downloadBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), filename);
}
