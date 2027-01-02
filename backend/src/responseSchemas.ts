/**
 * JSON Schemas for the answers each prompt asks for, for providers that can enforce
 * one. They constrain shape only: modelValidation still decides what is believed.
 */
export type JsonSchema = Record<string, unknown>;

const text = { type: 'string' };
const list = (items: JsonSchema) => ({ type: 'array', items });
const object = (properties: Record<string, JsonSchema>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/** With photo details on offer, the answer must also say which ones it is based on. */
export function conversationSchema(photoDetailIds: string[]): JsonSchema {
  return object(
    photoDetailIds.length > 0
      ? { reply: text, photo_detail_ids: list({ type: 'string', enum: photoDetailIds }) }
      : { reply: text }
  );
}

export const PHOTO_DETAILS_SCHEMA: JsonSchema = object({
  details: { ...list(object({ detail: text, certain: { type: 'boolean' } })), maxItems: 4 },
});

export const STORY_SCHEMA: JsonSchema = object({ title: text, body: text });
