/**
 * Real Amazon Bedrock evaluation for Keepsake.
 *
 * Runs the three reference scenarios (tests/fixtures/conversationScenarios.ts)
 * through the real BedrockStoryModelAdapter — opening, replies, Stage A
 * extraction, Stage B synthesis — and checks conversation and story quality.
 *
 * Usage (from backend/):
 *   AWS_REGION=us-east-1 BEDROCK_MODEL_ID=us.amazon.nova-pro-v1:0 npm run eval:bedrock
 *   MODEL_PROVIDER=bailian DASHSCOPE_API_KEY=... npm run eval:bedrock
 *
 * Credentials come from the standard AWS SDK chain (env vars, profile, SSO, role).
 * Nothing is logged except to the local report file docs/bedrock-eval-report.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConversationMessage } from '../../src/types/keepsake';
import { buildConversationMemoryState } from '../../src/services/memoryExtractor';
import { allContentWordsPresent, textContainsPhrase } from '../../src/services/evidence';
import { verifyStoryAgainstRecord } from '../../src/services/storyVerifier';
import { containsFabricatedObjectMemoryClaim } from '../../src/services/modelValidation';
import { CONVERSATION_SCENARIOS } from '../../tests/fixtures/conversationScenarios';
import { BedrockStoryModelAdapter, createDefaultBedrockClient } from '../src/bedrockAdapter';
import { createBailianClient, DEFAULT_BAILIAN_MODEL_ID } from '../src/bailianClient';

interface CheckResult {
  name: string;
  passed: boolean;
  detail?: string;
}

interface ScenarioReport {
  id: string;
  label: string;
  transcript: Array<{ sender: string; text: string }>;
  checks: CheckResult[];
  story?: { title: string; introduction: string; body: string };
  durationMs: number;
  error?: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const reportPath = resolve(here, '../../docs/bedrock-eval-report.md');

function sameEntity(a: string, b: string): boolean {
  return allContentWordsPresent(a, b) || allContentWordsPresent(b, a);
}

async function runScenario(
  adapter: BedrockStoryModelAdapter,
  scenario: (typeof CONVERSATION_SCENARIOS)[number]
): Promise<ScenarioReport> {
  const started = Date.now();
  const checks: CheckResult[] = [];
  const messages: ConversationMessage[] = [];
  const stamp = () => new Date().toISOString();
  const report: ScenarioReport = {
    id: scenario.id,
    label: scenario.label,
    transcript: [],
    checks,
    durationMs: 0,
  };

  try {
    const opening = await adapter.generateOpening(scenario.object);
    messages.push({ id: 'o0', sender: 'object', text: opening.reply, timestamp: stamp() });
    const replies = [opening.reply];
    checks.push({
      name: 'Opening asks at most one question',
      passed: (opening.reply.match(/\?/g) ?? []).length <= 1,
    });

    for (let i = 0; i < scenario.userTurns.length; i++) {
      messages.push({ id: `u${i + 1}`, sender: 'person', text: scenario.userTurns[i], timestamp: stamp() });
      const memoryState = buildConversationMemoryState(messages);
      const reply = await adapter.generateReply({ object: scenario.object, messages, memoryState });
      const transcript = messages.filter((m) => m.sender === 'person').map((m) => m.text).join(' ');
      checks.push({
        name: `Turn ${i + 1}: at most one question`,
        passed: (reply.reply.match(/\?/g) ?? []).length <= 1,
        detail: reply.reply,
      });
      checks.push({
        name: `Turn ${i + 1}: no repeated reply`,
        passed: !replies.includes(reply.reply),
      });
      checks.push({
        name: `Turn ${i + 1}: no fabricated shared memory`,
        passed: !containsFabricatedObjectMemoryClaim(reply.reply, transcript, scenario.object.name),
      });
      replies.push(reply.reply);
      messages.push({ id: `o${i + 1}`, sender: 'object', text: reply.reply, timestamp: stamp() });
    }

    const record = await adapter.extractConfirmedMemory({ object: scenario.object, messages });
    for (const person of scenario.expectedPeople) {
      checks.push({
        name: `Extraction confirms person "${person}"`,
        passed: record.confirmedPeople.some((f) => sameEntity(f.value, person)),
        detail: record.confirmedPeople.map((f) => f.value).join(', '),
      });
    }
    for (const place of scenario.expectedPlaces) {
      checks.push({
        name: `Extraction confirms place "${place}"`,
        passed: record.confirmedLocations.some((f) => sameEntity(f.value, place)),
        detail: record.confirmedLocations.map((f) => f.value).join(', '),
      });
    }
    const confirmedAll = [
      ...record.confirmedPeople,
      ...record.confirmedLocations,
      ...record.confirmedDates,
      ...record.confirmedEvents,
    ];
    for (const value of scenario.mustNotBeConfirmed) {
      checks.push({
        name: `"${value}" is not a confirmed fact`,
        passed: !confirmedAll.some((f) => textContainsPhrase(f.value, value)),
      });
    }
    checks.push({
      name: 'Model facts dropped by evidence check',
      passed: true,
      detail: (record.verificationNotes?.droppedUnverified ?? []).join(', ') || 'none',
    });

    const story = await adapter.synthesizeStory({ object: scenario.object, memoryRecord: record });
    report.story = { title: story.title, introduction: story.introduction, body: story.body };
    const verification = verifyStoryAgainstRecord(story, record, scenario.object.name);
    checks.push({
      name: 'Story passes evidence verification',
      passed: verification.passed,
      detail: verification.issues.map((i) => `${i.kind}: ${i.value}`).join('; ') || undefined,
    });
    const storyText = `${story.title}\n${story.introduction}\n${story.body}`;
    for (const forbidden of scenario.forbiddenInStory) {
      checks.push({
        name: `Story does not mention "${forbidden}"`,
        passed: !textContainsPhrase(storyText, forbidden),
      });
    }
  } catch (err) {
    report.error = err instanceof Error ? `${err.name}: ${err.message}` : 'Unknown error';
  }

  report.transcript = messages.map((m) => ({ sender: m.sender, text: m.text }));
  report.durationMs = Date.now() - started;
  return report;
}

function renderReport(modelId: string, region: string, reports: ScenarioReport[]): string {
  const lines: string[] = [
    '# Keepsake · Real Amazon Bedrock Evaluation',
    '',
    `- Run at: ${new Date().toISOString()}`,
    `- Model: \`${modelId}\``,
    `- Region: \`${region}\``,
    '',
  ];
  for (const r of reports) {
    const passed = r.checks.filter((c) => c.passed).length;
    lines.push(`## ${r.label}`, '');
    lines.push(`Result: **${r.error ? 'ERROR' : `${passed}/${r.checks.length} checks passed`}** · ${r.durationMs} ms`, '');
    if (r.error) lines.push(`> Error: ${r.error}`, '');
    lines.push('### Conversation', '');
    for (const m of r.transcript) {
      lines.push(`- **${m.sender === 'person' ? 'Owner' : 'Object'}:** ${m.text.replace(/\n+/g, ' ')}`);
    }
    lines.push('', '### Checks', '');
    for (const c of r.checks) {
      lines.push(`- ${c.passed ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail.replace(/\n+/g, ' ')}` : ''}`);
    }
    if (r.story) {
      lines.push('', '### Story', '', `**${r.story.title}**`, '', `_${r.story.introduction}_`, '', r.story.body);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const region = process.env.AWS_REGION || 'us-east-1';
  const provider = (process.env.MODEL_PROVIDER || '').toLowerCase();
  const useBailian = provider === 'bailian' || (!provider && !!process.env.DASHSCOPE_API_KEY);
  const modelId = useBailian
    ? process.env.BAILIAN_MODEL_ID || DEFAULT_BAILIAN_MODEL_ID
    : process.env.BEDROCK_MODEL_ID || 'us.amazon.nova-pro-v1:0';
  const client = useBailian ? createBailianClient() : await createDefaultBedrockClient(region);
  const adapter = new BedrockStoryModelAdapter({ client, modelId });

  const reports: ScenarioReport[] = [];
  for (const scenario of CONVERSATION_SCENARIOS) {
    process.stdout.write(`Running ${scenario.id}… `);
    const report = await runScenario(adapter, scenario);
    reports.push(report);
    const passed = report.checks.filter((c) => c.passed).length;
    console.log(report.error ? `error (${report.error})` : `${passed}/${report.checks.length} checks passed`);
  }

  const allErrored = reports.every((r) => r.error);
  if (allErrored) {
    console.error(
      '\nNo scenario reached the model. Check AWS credentials, region, model access and network access to bedrock-runtime. No report written.'
    );
    process.exit(2);
  }

  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, renderReport(modelId, region, reports));
  console.log(`\nReport written to ${reportPath}`);
  const anyFailed = reports.some((r) => r.error || r.checks.some((c) => !c.passed));
  process.exit(anyFailed ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : err);
  process.exit(2);
});
