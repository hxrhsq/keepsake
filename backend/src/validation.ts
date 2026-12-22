import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  KeepsakeObject,
  ObjectArchetype,
} from '../../src/types/keepsake';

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
