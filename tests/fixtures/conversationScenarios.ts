/**
 * Three reference conversations used by both the local test-suite and the
 * real-Bedrock evaluation script (backend/scripts/bedrock-eval.ts).
 */
import type { KeepsakeObject } from '../../src/types/keepsake';

export interface ConversationScenario {
  id: string;
  label: string;
  object: KeepsakeObject;
  userTurns: string[];
  /** Values that must be confirmed facts after extraction (case-insensitive). */
  expectedPeople: string[];
  expectedPlaces: string[];
  /** Values that must never appear in the final story text. */
  forbiddenInStory: string[];
  /** Values that may appear only with a hedge, never as confirmed facts. */
  mustNotBeConfirmed: string[];
}

export const CONVERSATION_SCENARIOS: ConversationScenario[] = [
  {
    id: 'camera-graduation',
    label: 'Old Camera — a gift and a road trip',
    object: {
      id: 'scenario-camera',
      name: 'Old Film Camera',
      subtitle: 'Scenario',
      archetype: 'camera',
      imageUrl: '/images/objects/old-camera.jpg',
      editorialCaption: '',
    },
    userTurns: [
      'My dad gave you to me when I graduated from college.',
      'He said I should start documenting my own adventures.',
      'Yes. I took you on a road trip across California with my best friend.',
      'We stopped in Big Sur and I took a photo of her laughing on the hood of the car.',
    ],
    expectedPeople: ['my dad', 'my best friend'],
    expectedPlaces: ['California', 'Big Sur'],
    forbiddenInStory: ['Paris', 'mother', 'grandfather', '1998'],
    mustNotBeConfirmed: [],
  },
  {
    id: 'watch-loss',
    label: 'Wristwatch — remembering a grandfather',
    object: {
      id: 'scenario-watch',
      name: 'Wristwatch',
      subtitle: 'Scenario',
      archetype: 'watch',
      imageUrl: '/images/objects/wristwatch.jpg',
      editorialCaption: '',
    },
    userTurns: [
      'It belonged to my grandfather. He passed away in 2019.',
      'He wound it every morning before breakfast, never missed a day.',
      'I keep it in the top drawer of my desk and wear it on his birthday.',
    ],
    expectedPeople: ['my grandfather'],
    expectedPlaces: [],
    forbiddenInStory: ['grandmother', 'war', 'Paris'],
    mustNotBeConfirmed: [],
  },
  {
    id: 'mug-hesitant-correction',
    label: 'Coffee Mug — hesitant memory and a correction',
    object: {
      id: 'scenario-mug',
      name: 'Coffee Mug',
      subtitle: 'Scenario',
      archetype: 'mug',
      imageUrl: '/images/objects/coffee-mug.jpg',
      editorialCaption: '',
    },
    userTurns: [
      "Honestly, I don't remember.",
      "I think I got it in Portland, maybe around 2015, but I'm not sure.",
      'Actually, Seattle not Portland. My roommate Jess gave it to me.',
      'It sits by the kettle in my kitchen now.',
    ],
    expectedPeople: ['my roommate jess'],
    expectedPlaces: ['Seattle'],
    forbiddenInStory: ['Portland'],
    mustNotBeConfirmed: ['2015', 'around 2015', 'Portland'],
  },
];
