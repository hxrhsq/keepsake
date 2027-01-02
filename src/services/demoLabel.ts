import { DEMO_STORY_DISCLOSURE, EXAMPLE_OBJECT, EXAMPLE_STORY } from '../data/exampleStory';
import type { KeepsakeStory } from '../types/keepsake';

/**
 * Keepsake's own made-up examples. An earlier version saved copies of the sewing machine
 * example to the cloud without their label, so they are recognised by ID.
 */
const DEMO_STORY_IDS = new Set([EXAMPLE_STORY.id, 'example-story-rose-singer']);
const DEMO_OBJECT_IDS = new Set([EXAMPLE_OBJECT.id, 'demo-singer-sewing-machine']);

/** Earlier versions stored these in front of each paragraph of an example. */
const LINE_LABELS = /^\[(?:Interview|Photo|User note)\] /gm;

/**
 * Puts the fictional label back on a saved copy of an example, and takes the old line labels out
 * of its text. Other stories stay as they are.
 */
export function labelKnownDemo(story: KeepsakeStory): KeepsakeStory {
  const isKnown = DEMO_STORY_IDS.has(story?.id) || DEMO_OBJECT_IDS.has(story?.objectId);
  if (!isKnown) return story;
  const body = story.body?.replace(LINE_LABELS, '');
  if (story.isDemo && story.demoDisclosure && body === story.body) return story;
  return {
    ...story,
    body,
    isDemo: true,
    demoDisclosure: story.demoDisclosure ?? DEMO_STORY_DISCLOSURE,
  };
}

/** The words that must stand next to anything from a made-up example, or null for a real story. */
export function demoDisclosureOf(story: KeepsakeStory | null | undefined): string | null {
  return story?.isDemo ? (story.demoDisclosure ?? DEMO_STORY_DISCLOSURE) : null;
}
