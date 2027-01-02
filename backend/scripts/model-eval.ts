/**
 * Real-model evaluation for Keepsake. SENDS REQUESTS TO GEMINI, which cost money on a
 * paid key and count towards the daily quota on a free one.
 *
 * Runs short interviews through the real StoryModelAdapter (photo, opening, replies,
 * story) and reports how many answers were used, retried or replaced by the fallback,
 * with reason codes, time per call, number of calls and the estimated cost.
 *
 * Usage (from backend/), with GEMINI_API_KEY in the environment:
 *   npm run eval:model -- --max-calls=18
 *
 * --max-calls is a hard cap, retries included. An interview starts only if it is sure to
 * finish within it. When Gemini stops answering, the run ends and reports what it has.
 *
 * Unlike the app, this may run on a free-tier key, because nothing in it is private: the
 * conversations are invented (see evalPlan.ts) and the photo is the app's own sample.
 * They go only to Gemini and to the local report file docs/model-eval-report.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ConversationMessage, KeepsakeObject } from '../../src/types/keepsake';
import { textContainsPhrase } from '../../src/services/evidence';
import { createGeminiClient, DEFAULT_GEMINI_MODEL_ID, GEMINI_PRICES } from '../src/geminiClient';
import { ModelProviderError } from '../src/modelProviderError';
import { StoryModelAdapter, type AiAttempt } from '../src/storyModelAdapter';
import {
  applyEvalReview,
  callsFor,
  EVAL_INTERVIEWS,
  formatEvalCost,
  nextInterview,
  type EvalInterview,
} from './evalPlan';

/** Free keys allow few calls a minute. An answer may take two, so at most five start in one. */
const CALLS_BEFORE_WAITING = 3;
const MINUTE_MS = 61_000;

/** Reasons that come from our own checks. Any other one means that Gemini did not answer. */
const REJECTIONS = new Set([
  'memory_claim',
  'unmentioned_loss',
  'invented_name',
  'invented_number',
  'invented_relative',
  'photo_claim',
  'unsupported_sentence',
  'changed_denial',
  'malformed',
]);

// npm runs this from backend/.
const projectRoot = resolve(process.cwd(), '..');

function readReportPath(): string {
  const arg = process.argv.find((a) => a.startsWith('--out='));
  const target = arg?.slice('--out='.length).trim();
  return target ? resolve(process.cwd(), target) : resolve(projectRoot, 'docs/model-eval-report.md');
}

class StopRun extends Error {}

const usage = { input: 0, output: 0, missing: 0 };
const callTimes: number[] = [];

/** Counts calls and tokens. Refuses the call that would go over the cap. */
function countingFetch(maxCalls: number): typeof fetch {
  return async (input, init) => {
    if (callTimes.length >= maxCalls) throw new StopRun('the cap was reached');
    callTimes.push(Date.now());
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (err) {
      // A timeout or network error may still have been billed.
      usage.missing += 1;
      throw err;
    }
    if (!response.ok) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { usageMetadata?: Record<string, number> } | null;
    const tokens = body?.usageMetadata;
    if (typeof tokens?.promptTokenCount !== 'number') {
      usage.missing += 1;
      return response;
    }
    usage.input += tokens.promptTokenCount;
    usage.output += (tokens.candidatesTokenCount ?? 0) + (tokens.thoughtsTokenCount ?? 0);
    return response;
  };
}

/** Waits between answers, not inside one, where it would use up the answer's time. */
async function waitForRoom(): Promise<void> {
  const oldest = callTimes.at(-1 - CALLS_BEFORE_WAITING);
  const wait = oldest === undefined ? 0 : oldest + MINUTE_MS - Date.now();
  if (wait <= 0) return;
  console.log(`Waiting ${Math.ceil(wait / 1000)} s to stay within a limit per minute…`);
  await new Promise((done) => setTimeout(done, wait));
}

function readMaxCalls(): number {
  const arg = process.argv.find((a) => a.startsWith('--max-calls='));
  const value = Number(arg?.split('=')[1]);
  if (!Number.isInteger(value) || value < 1 || value > 200) {
    console.error('Say how many calls are allowed at most, for example --max-calls=18.');
    process.exit(2);
  }
  return value;
}

async function main(): Promise<void> {
  const maxCalls = readMaxCalls();
  const reportPath = readReportPath();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('Set GEMINI_API_KEY. No calls were made.');
    process.exit(2);
  }
  const modelId = process.env.GEMINI_MODEL_ID?.trim() || DEFAULT_GEMINI_MODEL_ID;
  const client = createGeminiClient({ apiKey, modelId, fetchImpl: countingFetch(maxCalls) });
  const attempts: AiAttempt[] = [];
  const adapter = new StoryModelAdapter({ client, onAttempt: (a) => attempts.push(a) });
  const lines: string[] = [];
  const problems: string[] = [];
  let answers = 0;
  let fallbacks = 0;
  let finished = 0;

  const note = (label: string, text: string, reasons?: string[]) => {
    answers += 1;
    if (reasons) fallbacks += 1;
    const mark = reasons ? ` (not from the AI: ${reasons.join(', ')})` : '';
    lines.push(`- **${label}${mark}:** ${text.replace(/\s+/g, ' ')}`);
    const failure = reasons?.find((reason) => !REJECTIONS.has(reason));
    if (failure) throw new StopRun(`Gemini did not answer (${failure})`);
  };

  const lookAtPhoto = async (interview: EvalInterview): Promise<KeepsakeObject> => {
    const { object, photo } = interview;
    if (!photo) return object;
    await waitForRoom();
    try {
      const photoObservations = await adapter.observePhoto({
        objectName: object.name,
        image: {
          mimeType: 'image/jpeg',
          base64: readFileSync(resolve(projectRoot, photo)).toString('base64'),
        },
      });
      const details = photoObservations.map((o) => o.detail).join('; ') || 'nothing usable';
      lines.push(`- **Seen in the sample photo:** ${details}`);
      return { ...object, photoObservations };
    } catch (err) {
      if (!(err instanceof ModelProviderError)) throw err;
      lines.push(`- **Photo analysis failed:** ${err.reason}`);
      if (!REJECTIONS.has(err.reason)) throw new StopRun(`Gemini did not answer (${err.reason})`);
      return object;
    }
  };

  const run = async (interview: EvalInterview): Promise<void> => {
    lines.push('', `## ${interview.label}`, '');
    const messages: ConversationMessage[] = [];
    const add = (sender: 'object' | 'person', text: string) =>
      messages.push({ id: `m${messages.length + 1}`, sender, text, timestamp: '' });

    const object = await lookAtPhoto(interview);
    await waitForRoom();
    const opening = await adapter.generateOpening(object);
    add('object', opening.reply);
    note('Object', opening.reply, opening.fallback_reasons);
    for (const turn of interview.userTurns) {
      add('person', turn);
      lines.push(`- **Owner (invented):** ${turn}`);
      await waitForRoom();
      const reply = await adapter.generateReply({ object, messages });
      add('object', reply.reply);
      note('Object', reply.reply, reply.fallback_reasons);
      if ((reply.reply.match(/\?/g) ?? []).length > 1) {
        problems.push(`${interview.label}: more than one question`);
      }
    }
    const { forStory, summary: reviewSummary } = applyEvalReview(messages, interview);
    if (reviewSummary.length > 0) {
      lines.push(`- **Before we write:** ${reviewSummary.join('; ')}`);
    }
    await waitForRoom();
    const story = await adapter.synthesizeStory({ object, messages: forStory });
    note('Story', `${story.title} / ${story.body}`, story.fallback_reasons);
    for (const word of interview.forbiddenInStory) {
      const kept = forStory.some((m) => textContainsPhrase(m.text, word));
      if (!kept && textContainsPhrase(`${story.title}\n${story.body}`, word)) {
        problems.push(`${interview.label}: the story mentions "${word}"`);
      }
    }
  };

  console.log('Everything sent is invented, and the photo is the app’s own sample.');
  const waiting = [...EVAL_INTERVIEWS];
  let stopped = '';
  for (;;) {
    const interview = nextInterview(waiting, maxCalls - callTimes.length);
    if (!interview) break;
    waiting.splice(waiting.indexOf(interview), 1);
    console.log(`${interview.label} (${callsFor(interview).expected} calls or more)`);
    try {
      await run(interview);
      finished += 1;
    } catch (err) {
      stopped = err instanceof StopRun ? err.message : 'an unexpected error';
      lines.push('', `Stopped here: ${stopped}.`);
      break;
    }
  }

  const count = (test: (a: AiAttempt) => boolean) => attempts.filter(test).length;
  const reasons = new Map<string, number>();
  for (const reason of attempts.flatMap((a) => a.reasons)) {
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const times = attempts.map((a) => a.ms).sort((a, b) => a - b);
  const prices = GEMINI_PRICES.get(modelId);
  const cost = formatEvalCost(usage, prices);
  const summary = [
    '- Content: invented conversations and the app’s own sample photo. No real memories.',
    `- Model: \`${modelId}\``,
    `- Interviews finished: ${finished}${stopped ? `. Stopped early: ${stopped}` : ''}`,
    `- Not run${stopped ? '' : ' because the cap left no room'}: ${waiting.map((w) => w.label).join('; ') || 'none'}`,
    `- Answers: ${answers}`,
    `- Used at the first try: ${count((a) => a.outcome === 'used' && a.attempt === 1)}`,
    `- Used at the second try: ${count((a) => a.outcome === 'used' && a.attempt === 2)}`,
    `- Replaced by the fallback: ${fallbacks}`,
    `- Reasons: ${[...reasons].map(([reason, n]) => `${reason} ${n}`).join(', ') || 'none'}`,
    `- Time per text call: median ${times[Math.floor(times.length / 2)] ?? 0} ms, longest ${times.at(-1) ?? 0} ms`,
    `- Calls: ${callTimes.length} of at most ${maxCalls}`,
    `- Tokens: ${usage.input} in, ${usage.output} out, thinking included`,
    `- Estimated cost on a paid key: ${cost}`,
    `- To look at: ${problems.join('; ') || 'nothing noticed'}`,
  ];
  console.log(`\n${summary.join('\n')}`);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    ['# Keepsake real-model evaluation', '', `Run at ${new Date().toISOString()}`, '', ...summary, ...lines, ''].join('\n')
  );
  console.log(`\nReport written to ${reportPath}. Please read the conversations: no rule can judge them.`);
  if (stopped) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.name : 'Unknown error');
  process.exit(2);
});
