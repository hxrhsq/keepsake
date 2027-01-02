import type {
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  StoryProvenanceLine,
} from '../types/keepsake';

/**
 * Exact honesty label required on every fictional demo card.
 * Kept as a single constant so UI and data never drift apart.
 */
export const DEMO_STORY_DISCLOSURE =
  'Fictional demo: names, photos, and details are invented for illustration only, not a real user story.';

export const EXAMPLE_OBJECT: KeepsakeObject = {
  id: 'demo-singer-sewing-machine',
  name: 'Singer Sewing Machine',
  subtitle: 'Black cast-iron Singer, gold decals, one treadle pedal',
  archetype: 'custom',
  imageUrl: '/images/objects/custom-keepsake.jpg',
  editorialCaption: 'Hemmed uniforms, mended winters, and a tin of odd buttons.',
  isCustom: true,
};

export const EXAMPLE_STORY_PROVENANCE_LINES: StoryProvenanceLine[] = [
  {
    label: 'Interview',
    text: 'Rose bought the Singer in 1962 with her first paycheck and hemmed every school uniform in the family.',
  },
  {
    label: 'Photo',
    text: 'A 1978 snapshot shows her mending a winter coat by the window, one foot on the pedal.',
  },
  {
    label: 'User note',
    text: 'In the drawer she left a tin of odd buttons and a note: For emergencies.',
  },
];

const EXAMPLE_CREATED_AT = '2026-01-12T10:00:00.000Z';

const EXAMPLE_CONVERSATION: ConversationMessage[] = [
  {
    id: 'example-msg-1',
    sender: 'object',
    text: 'I am the Singer in the corner—black iron, gold decals, a treadle that still turns. When did I first come into this family?',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-2',
    sender: 'person',
    text: 'Rose bought you in 1962 with her first paycheck. She hemmed every school uniform we owned on you.',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-3',
    sender: 'object',
    text: 'Then I remember the window light. What did she keep in my drawer besides thread?',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-4',
    sender: 'person',
    text: 'A tin of odd buttons and a note that said: For emergencies.',
    timestamp: EXAMPLE_CREATED_AT,
  },
];

/**
 * A fully static story card. No login, no AI call, no network request.
 */
export const EXAMPLE_STORY: KeepsakeStory = {
  id: 'example-story-rose-singer',
  objectId: EXAMPLE_OBJECT.id,
  objectName: EXAMPLE_OBJECT.name,
  imageUrl: EXAMPLE_OBJECT.imageUrl,
  title: "Rose's Singer: The Hems That Held Us Together",
  introduction:
    'A black cast-iron Singer with gold decals, kept in a corner for sixty years of ordinary mending.',
  body: EXAMPLE_STORY_PROVENANCE_LINES.map(
    (line) => `[${line.label}] ${line.text}`
  ).join('\n\n'),
  people: ['Rose'],
  places: [],
  createdAt: EXAMPLE_CREATED_AT,
  updatedAt: EXAMPLE_CREATED_AT,
  conversation: EXAMPLE_CONVERSATION,
  engineMode: 'fallback-simulation',
  isDemo: true,
  demoDisclosure: DEMO_STORY_DISCLOSURE,
  provenanceLines: EXAMPLE_STORY_PROVENANCE_LINES,
};
