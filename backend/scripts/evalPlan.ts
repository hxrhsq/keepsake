import type { ConversationMessage, KeepsakeObject, OwnerChoice } from '../../src/types/keepsake';
import {
  chooseForSentence,
  listReviewSentences,
  messagesForStory,
  settleStatements,
} from '../../src/services/beforeWeWrite';
import { CONVERSATION_SCENARIOS } from '../../tests/fixtures/conversationScenarios';

export interface EvalReviewStep {
  /** Exact sentence text to settle on "Before we write". */
  match: string;
  action: 'leave-out' | 'edit';
  edited?: string;
}

export interface EvalInterview {
  label: string;
  object: KeepsakeObject;
  userTurns: string[];
  forbiddenInStory: string[];
  /** Path of the sample photo to analyse first, from the project root. */
  photo?: string;
  /** Choices the invented owner makes on "Before we write" before the story is written. */
  reviewChoices?: EvalReviewStep[];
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
    // Settles the correction on "Before we write": one sentence left out, one reworded.
    reviewChoices: [
      { match: 'I think it was in Portland.', action: 'leave-out' },
      { match: 'Sorry, it was Seattle, not Portland.', action: 'edit', edited: 'It was in Seattle.' },
    ],
    forbiddenInStory: ['Paris', 'grandmother', '1998', 'Portland', 'Sorry'],
    photo: 'public/images/objects/old-camera.jpg',
  },
  { ...watch, label: 'Wristwatch: a loss', userTurns: watch.userTurns.slice(0, 2) },
  {
    ...mug,
    label: 'Mug: a doubt and a name',
    userTurns: mug.userTurns.slice(1, 3),
    reviewChoices: [
      {
        match: "I think I got it in Portland, maybe around 2015, but I'm not sure.",
        action: 'edit',
        edited: "I think I got it in Seattle, maybe around 2015, but I'm not sure.",
      },
      { match: 'Actually, Seattle not Portland.', action: 'leave-out' },
    ],
    forbiddenInStory: ['Portland', 'Actually'],
  },
  { ...camera, label: 'Camera: a road trip' },
];

/** Runs "Before we write" on an evaluation interview, using the same settling code as the app. */
export function applyEvalReview(
  messages: ConversationMessage[],
  interview: Pick<EvalInterview, 'reviewChoices'>
): {
  choices: OwnerChoice[];
  forStory: ConversationMessage[];
  summary: string[];
} {
  const words = { messages };
  const summary: string[] = [];
  let choices: OwnerChoice[] = [];
  for (const step of interview.reviewChoices ?? []) {
    const found = listReviewSentences(words, choices).find((s) => s.statement.text === step.match);
    if (!found) {
      throw new Error(`Evaluation review sentence not found: ${step.match}`);
    }
    choices = chooseForSentence(words, choices, found.statement, step.action, step.edited ?? '');
    summary.push(
      step.action === 'leave-out'
        ? `left out "${step.match}"`
        : `reworded "${step.match}" -> "${step.edited}"`
    );
  }
  const settled = settleStatements(words, choices);
  const forStory = messagesForStory(words, settled);
  return { choices, forStory, summary };
}

/** Calls for one interview: the photo, then the opening, each reply and the story. */
export function callsFor(interview: EvalInterview): { expected: number; most: number } {
  const answers = interview.userTurns.length + 2;
  const photo = interview.photo ? 1 : 0;
  // Every answer may be retried once; the photo is never retried.
  return { expected: answers + photo, most: answers * 2 + photo };
}

/** Formats the evaluation's estimated cost line, flagging any billable call without token counts. */
export function formatEvalCost(
  usage: { input: number; output: number; missing?: number },
  prices: { input: number; output: number } | undefined
): string {
  if (!prices) return 'unknown, because the prices of this model are not built in';
  const dollars = ((usage.input * prices.input + usage.output * prices.output) / 1_000_000).toFixed(4);
  const missing = usage.missing ?? 0;
  if (missing === 0) return `$${dollars}`;
  return `$${dollars} (incomplete: ${missing} ${missing === 1 ? 'call' : 'calls'} missing token counts)`;
}

/** The next interview that is sure to finish, or undefined. */
export function nextInterview(
  waiting: EvalInterview[],
  callsLeft: number
): EvalInterview | undefined {
  return waiting.find((interview) => callsFor(interview).most <= callsLeft);
}
