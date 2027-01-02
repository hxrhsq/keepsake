import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  ObjectArchetype,
} from '../../src/types/keepsake';
import type { CheckReason } from '../../src/services/ownerWords';

export const MAX_BODY_BYTES = 64 * 1024; // 64 KB cap per request
export const MAX_MESSAGES = 40;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_OBJECT_NAME_CHARS = 100;

const VALID_ARCHETYPES = new Set<ObjectArchetype>([
  'camera',
  'jacket',
  'vinyl',
  'watch',
  'mug',
  'postcard',
  'toy',
  'letter',
  'custom',
]);

export interface ValidatedOpeningRequest {
  object: KeepsakeObject;
  language: string;
}

export interface ValidatedReplyRequest {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  memoryState?: ConversationMemoryState;
  language: string;
}

export interface ValidatedExtractRequest {
  object: KeepsakeObject;
  messages: ConversationMessage[];
}

export interface ValidatedSynthesizeRequest {
  object: KeepsakeObject;
  memoryRecord: ConfirmedMemoryRecord;
}

export class RequestValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'RequestValidationError';
    this.statusCode = statusCode;
  }
}

export function parseAndCheckBodySize(rawBody: string | undefined | null): Record<string, unknown> {
  if (!rawBody || !rawBody.trim()) {
    throw new RequestValidationError('Request body is required.', 400);
  }
  const byteLength = new TextEncoder().encode(rawBody).length;
  if (byteLength > MAX_BODY_BYTES) {
    throw new RequestValidationError('Request payload exceeds allowed size limit.', 413);
  }
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new RequestValidationError('Request body must be a JSON object.', 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof RequestValidationError) throw err;
    throw new RequestValidationError('Malformed JSON request body.', 400);
  }
}

function validateObjectField(input: unknown): KeepsakeObject {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestValidationError('A valid object descriptor is required.', 400);
  }
  const rec = input as Record<string, unknown>;
  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  if (!name || name.length > MAX_OBJECT_NAME_CHARS) {
    throw new RequestValidationError('Object name must be between 1 and 100 characters.', 400);
  }

  const rawArchetype = typeof rec.archetype === 'string' ? rec.archetype : 'custom';
  const archetype: ObjectArchetype = VALID_ARCHETYPES.has(rawArchetype as ObjectArchetype)
    ? (rawArchetype as ObjectArchetype)
    : 'custom';

  return {
    id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 80) : 'object',
    name,
    subtitle: typeof rec.subtitle === 'string' ? rec.subtitle.trim().slice(0, 160) : '',
    archetype,
    imageUrl: '',
    editorialCaption: '',
    userDescription:
      typeof rec.userDescription === 'string'
        ? rec.userDescription.trim().slice(0, 300)
        : undefined,
  };
}

function validateMessagesField(input: unknown): ConversationMessage[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new RequestValidationError('At least one conversation message is required.', 400);
  }
  if (input.length > MAX_MESSAGES) {
    throw new RequestValidationError(`Conversation exceeds maximum length (${MAX_MESSAGES} messages).`, 400);
  }

  const validated: ConversationMessage[] = [];
  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    if (!item || typeof item !== 'object') {
      throw new RequestValidationError(`Message at index ${i} is invalid.`, 400);
    }
    const rec = item as Record<string, unknown>;
    const sender = rec.sender;
    if (sender !== 'object' && sender !== 'person') {
      throw new RequestValidationError(`Invalid message sender at index ${i}.`, 400);
    }
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!text || text.length > MAX_MESSAGE_CHARS) {
      throw new RequestValidationError(
        `Message text at index ${i} must be between 1 and ${MAX_MESSAGE_CHARS} characters.`,
        400
      );
    }
    const id =
      typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 80) : `msg-${i}`;
    const timestamp =
      typeof rec.timestamp === 'string' && rec.timestamp.trim()
        ? rec.timestamp.trim().slice(0, 40)
        : new Date().toISOString();

    validated.push({ id, sender, text, timestamp });
  }
  return validated;
}

export function validateOpeningRequest(body: Record<string, unknown>): ValidatedOpeningRequest {
  return {
    object: validateObjectField(body.object),
    language:
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'en',
  };
}

export function validateReplyRequest(body: Record<string, unknown>): ValidatedReplyRequest {
  const object = validateObjectField(body.object);
  const messages = validateMessagesField(body.messages);
  const hasPersonMessage = messages.some((m) => m.sender === 'person');
  if (!hasPersonMessage) {
    throw new RequestValidationError('Reply request must include a user message.', 400);
  }

  return {
    object,
    messages,
    memoryState:
      body.memoryState && typeof body.memoryState === 'object'
        ? (body.memoryState as ConversationMemoryState)
        : undefined,
    language:
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'en',
  };
}

export function validateExtractRequest(body: Record<string, unknown>): ValidatedExtractRequest {
  const object = validateObjectField(body.object);
  const messages = validateMessagesField(body.messages);
  const hasPersonMessage = messages.some((m) => m.sender === 'person');
  if (!hasPersonMessage) {
    throw new RequestValidationError('Story extraction requires at least one user message.', 400);
  }
  return { object, messages };
}

export function validateSynthesizeRequest(
  body: Record<string, unknown>
): ValidatedSynthesizeRequest {
  const object = validateObjectField(body.object);
  const rawRecord = body.memoryRecord;
  if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
    throw new RequestValidationError('A Stage A confirmed memoryRecord is required.', 400);
  }
  const rec = rawRecord as Record<string, unknown>;
  if (!Array.isArray(rec.directStatements)) {
    throw new RequestValidationError('memoryRecord.directStatements must be an array.', 400);
  }

  return {
    object,
    memoryRecord: rawRecord as ConfirmedMemoryRecord,
  };
}

// ---------------------------------------------------------------------------
// Cloud persistence requests (S3 photos + DynamoDB stories)
// ---------------------------------------------------------------------------

const CLIENT_ID_REGEX = /^[a-zA-Z0-9-]{16,64}$/;
const STORY_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function requireClientId(input: unknown): string {
  const clientId = typeof input === 'string' ? input.trim() : '';
  if (!CLIENT_ID_REGEX.test(clientId)) {
    throw new RequestValidationError('A valid clientId is required.', 400);
  }
  return clientId;
}

function boundedString(input: unknown, max: number, field: string, required = false): string {
  const value = typeof input === 'string' ? input.trim() : '';
  if (required && !value) throw new RequestValidationError(`${field} is required.`, 400);
  if (value.length > max) throw new RequestValidationError(`${field} is too long.`, 400);
  return value;
}

function boundedStringList(input: unknown, field: string): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 20) {
    throw new RequestValidationError(`${field} must be a list of up to 20 items.`, 400);
  }
  return input.map((v, i) => boundedString(v, 80, `${field}[${i}]`)).filter(Boolean);
}

export function validatePhotoUploadRequest(body: Record<string, unknown>): {
  clientId: string;
  contentType: string;
  contentLength: number;
} {
  const clientId = requireClientId(body.clientId);
  const contentType = typeof body.contentType === 'string' ? body.contentType.trim().toLowerCase() : '';
  if (!PHOTO_TYPES.has(contentType)) {
    throw new RequestValidationError('Only JPEG, PNG or WebP photos can be uploaded.', 400);
  }
  const contentLength = typeof body.contentLength === 'number' ? Math.floor(body.contentLength) : 0;
  if (contentLength <= 0 || contentLength > MAX_UPLOAD_BYTES) {
    throw new RequestValidationError('Photos must be smaller than 2 MB.', 400);
  }
  return { clientId, contentType, contentLength };
}

export interface ValidatedStorySave {
  clientId: string;
  storyId: string;
  story: Record<string, unknown>;
}

function boundedRecords(input: unknown, max: number, field: string): Record<string, unknown>[] | undefined {
  if (input === undefined || input === null) return undefined;
  if (
    !Array.isArray(input) ||
    input.length > max ||
    input.some((v) => !v || typeof v !== 'object' || Array.isArray(v))
  ) {
    throw new RequestValidationError(`${field} must be a list of up to ${max} items.`, 400);
  }
  return input as Record<string, unknown>[];
}

function oneOf<T extends string>(input: unknown, allowed: readonly T[], field: string): T {
  const value = allowed.find((v) => v === input);
  if (!value) throw new RequestValidationError(`${field} is invalid.`, 400);
  return value;
}

const MAX_STATEMENTS = 400;
const CHECK_REASONS: readonly CheckReason[] = [
  'doubt', 'negation', 'correction', 'several', 'new-words', 'reordered', 'several-quotes',
];

/**
 * What the owner settled before the story was written, and the demo labels. A malformed list
 * is rejected, not dropped: without it the card would quote sentences the owner left out.
 */
function validateStorySources(s: Record<string, unknown>): Partial<KeepsakeStory> {
  const ownerStatements = boundedRecords(s.ownerStatements, MAX_STATEMENTS, 'ownerStatements')?.map((v) => ({
    id: boundedString(v.id, 120, 'ownerStatements.id', true),
    source: oneOf(v.source, ['message', 'note', 'edited'], 'ownerStatements.source'),
    messageId: boundedString(v.messageId, 80, 'ownerStatements.messageId') || undefined,
    text: boundedString(v.text, MAX_MESSAGE_CHARS, 'ownerStatements.text', true),
    reasons: Array.isArray(v.reasons) ? CHECK_REASONS.filter((r) => (v.reasons as unknown[]).includes(r)) : [],
  }));
  const ownerChoices = boundedRecords(s.ownerChoices, MAX_STATEMENTS, 'ownerChoices')?.map((v) => {
    const action = oneOf(v.action, ['keep', 'edit', 'leave-out'], 'ownerChoices.action');
    return {
      statementId: boundedString(v.statementId, 120, 'ownerChoices.statementId', true),
      messageId: boundedString(v.messageId, 80, 'ownerChoices.messageId') || undefined,
      original: boundedString(v.original, MAX_MESSAGE_CHARS, 'ownerChoices.original', true),
      action,
      edited:
        action === 'edit'
          ? boundedString(v.edited, MAX_MESSAGE_CHARS, 'ownerChoices.edited', true)
          : undefined,
    };
  });
  const provenanceLines = boundedRecords(s.provenanceLines, 20, 'provenanceLines')?.map((v) => ({
    label: oneOf(v.label, ['Interview', 'Photo', 'User note'], 'provenanceLines.label'),
    text: boundedString(v.text, MAX_MESSAGE_CHARS, 'provenanceLines.text', true),
    sourceMessageId: boundedString(v.sourceMessageId, 80, 'provenanceLines.sourceMessageId') || undefined,
  }));
  const before = s.textBeforeEdits === undefined ? undefined : boundedRecords([s.textBeforeEdits], 1, 'textBeforeEdits')?.[0];
  const textBeforeEdits = before && {
    objectName: boundedString(before.objectName, MAX_OBJECT_NAME_CHARS, 'textBeforeEdits.objectName'),
    introduction: boundedString(before.introduction, 1200, 'textBeforeEdits.introduction'),
    body: boundedString(before.body, 12000, 'textBeforeEdits.body'),
    hadEarlierEdits: before.hadEarlierEdits === true || undefined,
  };
  return {
    ownerStatements,
    ownerChoices,
    ownerNote: boundedString(s.ownerNote, MAX_MESSAGE_CHARS, 'ownerNote') || undefined,
    provenanceLines,
    textBeforeEdits,
    isDemo: s.isDemo === true || undefined,
    demoDisclosure: boundedString(s.demoDisclosure, 300, 'demoDisclosure') || undefined,
  };
}

export function validateStorySaveRequest(body: Record<string, unknown>): ValidatedStorySave {
  const clientId = requireClientId(body.clientId);
  const raw = body.story;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RequestValidationError('A story object is required.', 400);
  }
  const s = raw as Record<string, unknown>;
  const storyId = typeof s.id === 'string' ? s.id.trim() : '';
  if (!STORY_ID_REGEX.test(storyId)) {
    throw new RequestValidationError('A valid story id is required.', 400);
  }

  // Images: never accept inline data URLs; only bundled sample paths or our own S3 keys.
  const imageUrl = typeof s.imageUrl === 'string' ? s.imageUrl.trim() : '';
  if (/^data:/i.test(imageUrl)) {
    throw new RequestValidationError('Upload custom photos to S3 instead of sending inline image data.', 400);
  }
  const safeImageUrl = /^\/images\/[a-zA-Z0-9/_.-]{1,160}$/.test(imageUrl) ? imageUrl : '';
  const cloudImageKey = typeof s.cloudImageKey === 'string' ? s.cloudImageKey.trim() : '';
  const keyPattern = new RegExp(`^photos/${clientId}/[a-f0-9-]{36}\\.(?:jpg|png|webp)$`);
  if (cloudImageKey && !keyPattern.test(cloudImageKey)) {
    throw new RequestValidationError('Invalid photo reference.', 400);
  }

  const engineMode =
    s.engineMode === 'live-llm' || s.engineMode === 'fallback-simulation'
      ? s.engineMode
      : 'contextual-simulation';

  const story: Record<string, unknown> = {
    id: storyId,
    objectId: boundedString(s.objectId, 80, 'objectId'),
    objectName: boundedString(s.objectName, MAX_OBJECT_NAME_CHARS, 'objectName', true),
    imageUrl: safeImageUrl,
    cloudImageKey: cloudImageKey || undefined,
    title: boundedString(s.title, 200, 'title', true),
    introduction: boundedString(s.introduction, 1200, 'introduction'),
    body: boundedString(s.body, 12000, 'body', true),
    people: boundedStringList(s.people, 'people'),
    places: boundedStringList(s.places, 'places'),
    createdAt: boundedString(s.createdAt, 40, 'createdAt') || new Date().toISOString(),
    updatedAt: boundedString(s.updatedAt, 40, 'updatedAt') || new Date().toISOString(),
    engineMode,
    hasManualEdits: s.hasManualEdits === true,
    conversation: Array.isArray(s.conversation) && s.conversation.length > 0
      ? validateMessagesField(s.conversation)
      : [],
    memoryRecord:
      s.memoryRecord && typeof s.memoryRecord === 'object' && !Array.isArray(s.memoryRecord)
        ? s.memoryRecord
        : undefined,
    verification:
      s.verification && typeof s.verification === 'object' && !Array.isArray(s.verification)
        ? s.verification
        : undefined,
    ...validateStorySources(s),
  };

  return { clientId, storyId, story };
}

export function validateStoryListRequest(body: Record<string, unknown>): { clientId: string } {
  return { clientId: requireClientId(body.clientId) };
}

export function validateStoryDeleteRequest(body: Record<string, unknown>): {
  clientId: string;
  storyId: string;
} {
  const clientId = requireClientId(body.clientId);
  const storyId = typeof body.storyId === 'string' ? body.storyId.trim() : '';
  if (!STORY_ID_REGEX.test(storyId)) {
    throw new RequestValidationError('A valid story id is required.', 400);
  }
  return { clientId, storyId };
}
