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
  id: 'demo-teddy-bear',
  name: 'Teddy Bear',
  subtitle: 'Golden fur, worn paws, stitched feet',
  archetype: 'toy',
  imageUrl: '/images/objects/childhood-toy.jpg',
  editorialCaption: 'A first paycheck, a kitchen table, and feet that wore through.',
  isCustom: true,
};

/**
 * Every line restates the person's message it cites in `sourceMessageId`.
 * "Photo" marks a line that can also be seen in the photo on the card.
 * tests/exampleStory.test.ts checks that each line's words appear in its source;
 * it cannot check meaning in general, so re-read both when changing a line.
 */
export const EXAMPLE_STORY_PROVENANCE_LINES: StoryProvenanceLine[] = [
  {
    label: 'Interview',
    text: 'Grandmother Rose bought the bear in 1962 with her first paycheck, as a present for Mom.',
    sourceMessageId: 'example-msg-2',
  },
  {
    label: 'Interview',
    text: 'Mom dragged him everywhere until his feet wore through, and Rose stitched them up at the kitchen table.',
    sourceMessageId: 'example-msg-4',
  },
  {
    label: 'Photo',
    text: 'The bear sits on a wooden windowsill beside a linen curtain, the stitches still showing on his feet.',
    sourceMessageId: 'example-msg-6',
  },
];

const EXAMPLE_CREATED_AT = '2026-01-12T10:00:00.000Z';

const EXAMPLE_CONVERSATION: ConversationMessage[] = [
  {
    id: 'example-msg-1',
    sender: 'object',
    text: 'I am the teddy bear in your photo: golden fur, worn paws, stitches on my feet. Who first brought me into this family?',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-2',
    sender: 'person',
    text: 'My grandmother Rose bought you in 1962 with her first paycheck. You were a present for my mom.',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-3',
    sender: 'object',
    text: 'And how did I come by the stitches on my feet?',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-4',
    sender: 'person',
    text: 'Mom dragged you everywhere until your feet wore through. Rose stitched them up at the kitchen table.',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-5',
    sender: 'object',
    text: 'Where do I spend my days now?',
    timestamp: EXAMPLE_CREATED_AT,
  },
  {
    id: 'example-msg-6',
    sender: 'person',
    text: 'I’m forty-five now, and you still sit on the wooden windowsill in my bedroom, beside the linen curtain. In the photo the stitches still show on your feet.',
    timestamp: EXAMPLE_CREATED_AT,
  },
];

/**
 * A fully static story card. No login, no AI call, no network request.
 */
export const EXAMPLE_STORY: KeepsakeStory = {
  id: 'example-story-rose-bear',
  objectId: EXAMPLE_OBJECT.id,
  objectName: EXAMPLE_OBJECT.name,
  imageUrl: EXAMPLE_OBJECT.imageUrl,
  title: "Rose's Bear: Stitched Up at the Kitchen Table",
  introduction:
    'A teddy bear bought with a first paycheck in 1962, still on my bedroom windowsill now that I’m forty-five.',
  // Without the labels: the owner can edit, copy and print this text.
  body: EXAMPLE_STORY_PROVENANCE_LINES.map((line) => line.text).join('\n\n'),
  people: ['Rose', 'Mom'],
  places: [],
  createdAt: EXAMPLE_CREATED_AT,
  updatedAt: EXAMPLE_CREATED_AT,
  conversation: EXAMPLE_CONVERSATION,
  engineMode: 'fallback-simulation',
  isDemo: true,
  demoDisclosure: DEMO_STORY_DISCLOSURE,
  provenanceLines: EXAMPLE_STORY_PROVENANCE_LINES,
};
