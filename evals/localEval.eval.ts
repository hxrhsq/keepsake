/**
 * Entry point for `npm run eval`.
 *
 * Runs the whole local evaluation, writes the JSON and Markdown reports to
 * `evals/reports/` (git-ignored, local only) and fails if any regression
 * threshold is missed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runLocalEvaluation } from './localEval';
import { aggregate, checkThresholds, renderJson, renderMarkdown } from './report';

const here = dirname(fileURLToPath(import.meta.url));
const reportDir = resolve(here, 'reports');

describe('local evaluation', () => {
  it('meets every regression threshold and writes a local report', async () => {
    const report = await runLocalEvaluation();
    const metrics = aggregate(report);
    const failures = checkThresholds(metrics);

    mkdirSync(reportDir, { recursive: true });
    writeFileSync(resolve(reportDir, 'local-eval.json'), renderJson(report, metrics, failures));
    writeFileSync(
      resolve(reportDir, 'local-eval.md'),
      renderMarkdown(report, metrics, failures)
    );

    expect(failures).toEqual([]);
  });
});
