/**
 * Real-model evaluation for Keepsake. MAKES PAID CALLS to Gemini.
 *
 * Runs short interviews through the real StoryModelAdapter (opening, replies, story) and
 * reports how many answers were used, retried or replaced by the fallback, with reason
 * codes, time per call, number of calls and the estimated cost.
 *
 * Usage (from backend/), with GEMINI_API_KEY in the environment:
 *   npm run eval:model -- --max-calls=44
 *
 * --max-calls is a hard cap: the run stops before the call that would exceed it.
 * The conversations are invented. They go only to Gemini and to the local report file
 * docs/model-eval-report.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConversationMessage } from '../../src/types/keepsake';
import { textContainsPhrase } from '../../src/services/evidence';
import { CONVERSATION_SCENARIOS } from '../../tests/fixtures/conversationScenarios';
import { DEFAULT_GEMINI_MODEL_ID } from '../src/geminiClient';
import { createModelClient } from '../src/modelClient';
import { StoryModelAdapter, type AiAttempt } from '../src/storyModelAdapter';

/** US dollars per million tokens: https://ai.google.dev/gemini-api/docs/pricing */
const INPUT_PRICE = 1.5;
const OUTPUT_PRICE = 7.5;

const here = dirname(fileURLToPath(import.meta.url));
const reportPath = resolve(here, '../../docs/model-eval-report.md');

/** The owner's side of the live run of 2 January 2027, where 4 of 7 calls failed. */
const LIVE_RUN = {
  ...CONVERSATION_SCENARIOS[0],
  id: 'live-run',
  label: 'Old Camera — the live run of 2 January 2027',
  userTurns: [
    'My grandfather gave it to me when I was twelve. I think it was in Portland.',
    'Sorry, it was Seattle, not Portland. We took it to the harbor on Sunday mornings.',
    "I don't remember what the first photo was. He taught me to wait before pressing the shutter.",
  ],
  forbiddenInStory: ['Paris', 'grandmother', '1998'],
};

class CallLimitError extends Error {}

const usage = { calls: 0, input: 0, output: 0 };

/** Counts calls and tokens. Refuses the call that would go over the cap. */
function countingFetch(maxCalls: number): typeof fetch {
  return async (input, init) => {
    if (usage.calls >= maxCalls) throw new CallLimitError();
    usage.calls += 1;
    const response = await fetch(input, init);
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { usageMetadata?: Record<string, number> } | null;
    const tokens = body?.usageMetadata;
    usage.input += tokens?.promptTokenCount ?? 0;
    usage.output += (tokens?.candidatesTokenCount ?? 0) + (tokens?.thoughtsTokenCount ?? 0);
    return response;
  };
}

function readMaxCalls(): number {
  const arg = process.argv.find((a) => a.startsWith('--max-calls='));
  const value = Number(arg?.split('=')[1]);
  if (!Number.isInteger(value) || value < 1 || value > 200) {
    console.error('Say how many paid calls are allowed at most, for example --max-calls=44.');
    process.exit(2);
  }
  return value;
}

async function main(): Promise<void> {
  const maxCalls = readMaxCalls();
  const client = createModelClient(process.env, countingFetch(maxCalls));
  if (!client) {
    console.error('AI is off: set GEMINI_API_KEY. No calls were made.');
    process.exit(2);
  }
  const attempts: AiAttempt[] = [];
  const adapter = new StoryModelAdapter({ client, onAttempt: (a) => attempts.push(a) });
  const lines: string[] = [];
  const problems: string[] = [];
  let answers = 0;
  let fallbacks = 0;

  const isOverLimit = () => usage.calls >= maxCalls;
  for (const scenario of [LIVE_RUN, ...CONVERSATION_SCENARIOS]) {
    if (isOverLimit()) break;
    const { object } = scenario;
    const messages: ConversationMessage[] = [];
    const add = (sender: 'object' | 'person', text: string) =>
      messages.push({ id: `m${messages.length + 1}`, sender, text, timestamp: '' });
    const note = (label: string, text: string, reasons?: string[]) => {
      answers += 1;
      if (reasons) fallbacks += 1;
      lines.push(`- **${label}${reasons ? ` (fallback: ${reasons.join(', ')})` : ''}:** ${text.replace(/\s+/g, ' ')}`);
    };
    lines.push('', `## ${scenario.label}`, '');

    const opening = await adapter.generateOpening(object);
    add('object', opening.reply);
    note('Object', opening.reply, opening.fallback_reasons);
    for (const turn of scenario.userTurns) {
      if (isOverLimit()) break;
      add('person', turn);
      lines.push(`- **Owner:** ${turn}`);
      const reply = await adapter.generateReply({ object, messages });
      add('object', reply.reply);
      note('Object', reply.reply, reply.fallback_reasons);
      if ((reply.reply.match(/\?/g) ?? []).length > 1) problems.push(`${scenario.id}: more than one question`);
    }
    if (isOverLimit()) break;
    const story = await adapter.synthesizeStory({ object, messages });
    note('Story', `${story.title} / ${story.body}`, story.fallback_reasons);
    for (const word of scenario.forbiddenInStory) {
      const said = scenario.userTurns.some((t) => textContainsPhrase(t, word));
      if (!said && textContainsPhrase(`${story.title}\n${story.body}`, word)) {
        problems.push(`${scenario.id}: the story mentions "${word}"`);
      }
    }
  }

  const count = (test: (a: AiAttempt) => boolean) => attempts.filter(test).length;
  const reasons = new Map<string, number>();
  for (const reason of attempts.flatMap((a) => a.reasons)) {
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const times = attempts.map((a) => a.ms).sort((a, b) => a - b);
  const cost = (usage.input * INPUT_PRICE + usage.output * OUTPUT_PRICE) / 1_000_000;
  const summary = [
    `- Model: \`${process.env.GEMINI_MODEL_ID || DEFAULT_GEMINI_MODEL_ID}\``,
    `- Answers needed: ${answers}`,
    `- Used at the first try: ${count((a) => a.outcome === 'used' && a.attempt === 1)}`,
    `- Used at the second try: ${count((a) => a.outcome === 'used' && a.attempt === 2)}`,
    `- Replaced by the fallback: ${fallbacks}`,
    `- Reasons: ${[...reasons].map(([reason, n]) => `${reason} ${n}`).join(', ') || 'none'}`,
    `- Time per call: median ${times[Math.floor(times.length / 2)] ?? 0} ms, longest ${times.at(-1) ?? 0} ms`,
    `- Calls: ${usage.calls} of at most ${maxCalls}${isOverLimit() ? ' (stopped at the cap)' : ''}`,
    `- Tokens: ${usage.input} in, ${usage.output} out, thinking included`,
    `- Estimated cost: $${cost.toFixed(4)}`,
    `- To look at: ${problems.join('; ') || 'nothing noticed'}`,
  ];
  console.log(summary.join('\n'));
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    ['# Keepsake real-model evaluation', '', `Run at ${new Date().toISOString()}`, '', ...summary, ...lines, ''].join('\n')
  );
  console.log(`\nReport written to ${reportPath}. Please read the conversations: no rule can judge them.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.name : 'Unknown error');
  process.exit(2);
});
