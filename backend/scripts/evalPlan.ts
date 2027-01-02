import type { KeepsakeObject } from '../../src/types/keepsake';
import { CONVERSATION_SCENARIOS } from '../../tests/fixtures/conversationScenarios';

export interface EvalInterview {
  label: string;
  object: KeepsakeObject;
  userTurns: string[];
  forbiddenInStory: string[];
  /** Path of the sample photo to analyse first, from the project root. */
  photo?: string;
}

const [camera, watch, mug] = CONVERSATION_SCENARIOS;

/** Most telling first. Everything here is invented, and the photo is the app's own sample. */
export const EVAL_INTERVIEWS: EvalInterview[] = [
  {
    ...camera,
    // The owner's side of the live run of 2 January 2027, where 4 of 7 calls failed.
    label: 'Camera: a doubt, a correction and "I don\'t remember", with the photo',
    userTurns: [
      'My grandfather gave it to me when I was twelve. I think it was in Portland.',
      'Sorry, it was Seattle, not Portland. We took it to the harbor on Sunday mornings.',
      "I don't remember what the first photo was. He taught me to wait before pressing the shutter.",
    ],
    forbiddenInStory: ['Paris', 'grandmother', '1998'],
    photo: 'public/images/objects/old-camera.jpg',
  },
  { ...watch, label: 'Wristwatch: a loss', userTurns: watch.userTurns.slice(0, 2) },
  { ...mug, label: 'Mug: a doubt and a name', userTurns: mug.userTurns.slice(1, 3) },
  { ...camera, label: 'Camera: a road trip' },
];

/** Calls for one interview: the photo, then the opening, each reply and the story. */
export function callsFor(interview: EvalInterview): { expected: number; most: number } {
  const answers = interview.userTurns.length + 2;
  const photo = interview.photo ? 1 : 0;
  // Every answer may be retried once; the photo is never retried.
  return { expected: answers + photo, most: answers * 2 + photo };
}

/** The next interview that is sure to finish, or undefined. */
export function nextInterview(
  waiting: EvalInterview[],
  callsLeft: number
): EvalInterview | undefined {
  return waiting.find((interview) => callsFor(interview).most <= callsLeft);
}
