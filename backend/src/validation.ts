import type {
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  ObjectArchetype,
} from '../../src/types/keepsake';
import { parsePhotoObservations, usablePhotoObservations } from '../../src/services/photoObservations';
import type { PhotoMimeType } from './storyModelAdapter';
import type { CheckReason } from '../../src/services/ownerWords';

export const MAX_BODY_BYTES = 64 * 1024; // 64 KB cap per request
/** Decoded size cap for a photo sent for analysis. The browser sends about 100 to 300 KB. */
export const MAX_ANALYSIS_PHOTO_BYTES = 512 * 1024;
const MAX_ANALYSIS_BASE64_CHARS = Math.ceil(MAX_ANALYSIS_PHOTO_BYTES / 3) * 4;
/** Only the photo analysis route may exceed MAX_BODY_BYTES: one base64 photo plus 4 KB of JSON. */
export const MAX_PHOTO_BODY_BYTES = MAX_ANALYSIS_BASE64_CHARS + 4 * 1024;
export const MAX_MESSAGES = 40;
/** Saving sends the whole conversation once, and no AI reads it. A DynamoDB item holds 400 KB. */
export const MAX_SAVE_BODY_BYTES = 350 * 1024;
export const MAX_SAVED_MESSAGES = 400;
const MAX_EARLIER_WORDS_CHARS = 16 * 1024;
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
  /** What the owner said before these messages. Only for checking answers. */
  earlierOwnerWords: string;
  language: string;
}

export interface ValidatedStoryRequest {
  object: KeepsakeObject;
  /** From the owner only. */
  messages: ConversationMessage[];
}

export class RequestValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'RequestValidationError';
    this.statusCode = statusCode;
  }
}

export function parseAndCheckBodySize(
  rawBody: string | undefined | null,
  maxBytes = MAX_BODY_BYTES
): Record<string, unknown> {
  if (!rawBody || !rawBody.trim()) {
    throw new RequestValidationError('Request body is required.', 400);
  }
  const byteLength = new TextEncoder().encode(rawBody).length;
  if (byteLength > maxBytes) {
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

function validateMessagesField(input: unknown, maxMessages = MAX_MESSAGES): ConversationMessage[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new RequestValidationError('At least one conversation message is required.', 400);
  }
  if (input.length > maxMessages) {
    throw new RequestValidationError(`Conversation exceeds maximum length (${maxMessages} messages).`, 400);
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

    const photoObservationIds = Array.isArray(rec.photoObservationIds)
      ? rec.photoObservationIds
          .filter((v): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(v))
          .slice(0, 8)
      : undefined;

    validated.push({
      id,
      sender,
      text,
      timestamp,
      ...(photoObservationIds ? { photoObservationIds } : {}),
    });
  }
  return validated;
}

/**
 * Only the interview routes may see photo details. The story route uses
 * validateObjectField alone, so a detail cannot be mistaken for the owner's words.
 */
function validateInterviewObject(input: unknown): KeepsakeObject {
  const object = validateObjectField(input);
  const observations = parsePhotoObservations((input as Record<string, unknown>).photoObservations);
  return observations
    ? { ...object, photoObservations: usablePhotoObservations(observations) }
    : object;
}

export interface ValidatedPhotoObserveRequest {
  objectName: string;
  image: { mimeType: PhotoMimeType; base64: string };
}

function sniffImageType(bytes: Buffer): PhotoMimeType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export function validatePhotoObserveRequest(
  body: Record<string, unknown>
): ValidatedPhotoObserveRequest {
  const { name } = validateObjectField(body.object);
  const image =
    body.image && typeof body.image === 'object' ? (body.image as Record<string, unknown>) : {};
  const mimeType = typeof image.mimeType === 'string' ? image.mimeType.toLowerCase() : '';
  if (!PHOTO_TYPES.has(mimeType)) {
    throw new RequestValidationError('Only JPEG, PNG or WebP photos can be analysed.', 415);
  }
  const base64 = typeof image.data === 'string' ? image.data : '';
  if (base64.length > MAX_ANALYSIS_BASE64_CHARS) {
    throw new RequestValidationError('Photo exceeds the allowed size for analysis.', 413);
  }
  const bytes = Buffer.from(base64, 'base64');
  // Buffer ignores invalid characters, so a round trip proves the input was clean base64.
  if (bytes.length === 0 || bytes.toString('base64') !== base64) {
    throw new RequestValidationError('Photo data must be valid base64.', 400);
  }
  // Base64 length is rounded up to a multiple of four, so it alone is off by two bytes.
  if (bytes.length > MAX_ANALYSIS_PHOTO_BYTES) {
    throw new RequestValidationError('Photo exceeds the allowed size for analysis.', 413);
  }
  if (sniffImageType(bytes) !== mimeType) {
    throw new RequestValidationError('Photo content does not match its declared type.', 415);
  }
  return { objectName: name, image: { mimeType: mimeType as PhotoMimeType, base64 } };
}

export function validateOpeningRequest(body: Record<string, unknown>): ValidatedOpeningRequest {
  return {
    object: validateInterviewObject(body.object),
    language:
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'en',
  };
}

export function validateReplyRequest(body: Record<string, unknown>): ValidatedReplyRequest {
  const object = validateInterviewObject(body.object);
  const messages = validateMessagesField(body.messages);
  const hasPersonMessage = messages.some((m) => m.sender === 'person');
  if (!hasPersonMessage) {
    throw new RequestValidationError('Reply request must include a user message.', 400);
  }
  if (messages.at(-1)?.sender !== 'person') {
    throw new RequestValidationError('The last message must be from the user.', 400);
  }

  return {
    object,
    messages,
    earlierOwnerWords: boundedString(body.earlierOwnerWords, MAX_EARLIER_WORDS_CHARS, 'earlierOwnerWords'),
    language:
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'en',
  };
}

export function validateSynthesizeRequest(body: Record<string, unknown>): ValidatedStoryRequest {
  const object = validateObjectField(body.object);
  const messages = validateMessagesField(body.messages).filter((m) => m.sender === 'person');
  if (messages.length === 0) {
    throw new RequestValidationError('A story needs at least one message from the user.', 400);
  }
  return { object, messages };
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

  const photoObservations = usablePhotoObservations(parsePhotoObservations(s.photoObservations));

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
      ? validateMessagesField(s.conversation, MAX_SAVED_MESSAGES)
      : [],
    memoryRecord:
      s.memoryRecord && typeof s.memoryRecord === 'object' && !Array.isArray(s.memoryRecord)
        ? s.memoryRecord
        : undefined,
    verification:
      s.verification && typeof s.verification === 'object' && !Array.isArray(s.verification)
        ? s.verification
        : undefined,
    photoObservations: photoObservations.length > 0 ? photoObservations : undefined,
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
