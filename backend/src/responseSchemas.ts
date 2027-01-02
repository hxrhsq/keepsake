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

const fact = object({
  value: text,
  sourceMessageId: text,
  excerpt: text,
  confidence: { type: 'string', enum: ['confirmed', 'uncertain'] },
});

const conversationProperties = {
  reply: text,
  detected_entities: object({ people: list(text), places: list(text), events: list(text) }),
  emotional_tone: {
    type: 'string',
    enum: [
      'warm',
      'nostalgic',
      'funny_ordinary',
      'bittersweet',
      'adventurous',
      'hesitant',
      'neutral',
    ],
  },
  suggested_follow_up: { type: 'boolean' },
};

/** With photo details on offer, the answer must also say which ones it is based on. */
export function conversationSchema(photoDetailIds: string[]): JsonSchema {
  return object(
    photoDetailIds.length > 0
      ? {
          ...conversationProperties,
          photo_detail_ids: list({ type: 'string', enum: photoDetailIds }),
        }
      : conversationProperties
  );
}

export const MEMORY_RECORD_SCHEMA: JsonSchema = object({
  confirmedPeople: list(fact),
  confirmedRelationships: list(fact),
  confirmedLocations: list(fact),
  confirmedEvents: list(fact),
  confirmedDates: list(fact),
  directStatements: list(object({ messageId: text, text })),
  uncertainDetails: list(fact),
  userCorrections: list(
    object(
      {
        sourceMessageId: text,
        replacedValue: text,
        correctedValue: text,
        category: { type: 'string', enum: ['person', 'place', 'date', 'detail'] },
        rawText: text,
      },
      ['sourceMessageId', 'correctedValue', 'category', 'rawText']
    )
  ),
});

export const PHOTO_DETAILS_SCHEMA: JsonSchema = object({
  details: { ...list(object({ detail: text, certain: { type: 'boolean' } })), maxItems: 4 },
});

export const STORY_SCHEMA: JsonSchema = object({
  title: text,
  introduction: text,
  body: text,
  people: list(text),
  places: list(text),
});

