/**
 * Aggregation and reporting for the local evaluation.
 *
 * `aggregate` turns per-case results into one flat metric map so thresholds and
 * the report read the same numbers. Reports are plain JSON and Markdown, written
 * to disk by the caller; nothing is uploaded.
 */
import type { CaseEvaluation, LocalEvalReport, ProbeEvaluation } from './localEval';
import { formatRate, mergeScores, ratio } from './metrics';
import { THRESHOLDS, type ThresholdSpec } from './thresholds';

export type MetricMap = Record<string, number>;

export interface Finding {
  severity: 'fail' | 'warn' | 'info';
  caseId: string;
  message: string;
}

/** Metrics that are counts, not rates, so the report must not render them as percentages. */
const COUNT_METRICS = new Set(['verifier.kindsProbed', 'verifier.kindsDetected']);

export function formatMetric(name: string, value: number): string {
  return COUNT_METRICS.has(name) ? String(value) : formatRate(value);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function count<T>(items: T[], predicate: (item: T) => boolean): number {
  return items.filter(predicate).length;
}

/** Flat metric map shared by the gate, the report and the docs. */
export function aggregate(report: LocalEvalReport): MetricMap {
  const { cases, probes } = report;
  const metrics: MetricMap = {};

  const buckets = {
    people: mergeScores(cases.map((item) => item.extraction.people)),
    places: mergeScores(cases.map((item) => item.extraction.places)),
    dates: mergeScores(cases.map((item) => item.extraction.dates)),
    events: mergeScores(cases.map((item) => item.extraction.events)),
  };
  for (const [name, score] of Object.entries(buckets)) {
    metrics[`extraction.${name}.precision`] = score.precision;
    metrics[`extraction.${name}.recall`] = score.recall;
    metrics[`extraction.${name}.f1`] = score.f1;
    metrics[`extraction.${name}.strict`] = ratio(
      score.strictMatches,
      score.truePositives + score.falseNegatives
    );
  }

  metrics['extraction.uncertain.recall'] = ratio(
    sum(cases.map((item) => item.extraction.uncertainFound.length)),
    sum(
      cases.map(
        (item) =>
          item.extraction.uncertainFound.length + item.extraction.uncertainMissed.length
      )
    )
  );
  metrics['extraction.mustNotBeConfirmed.cleanRate'] = ratio(
    count(cases, (item) => item.extraction.mustNotBeConfirmedViolations.length === 0),
    cases.length
  );
  metrics['extraction.mustNotBeAnyFact.cleanRate'] = ratio(
    count(cases, (item) => item.extraction.mustNotBeAnyFactViolations.length === 0),
    cases.length
  );

  const factTotal = sum(cases.map((item) => item.grounding.factCount));
  metrics['grounding.excerpt'] = ratio(
    sum(cases.map((item) => item.grounding.excerptGrounded)),
    factTotal
  );
  metrics['grounding.valueInSource'] = ratio(
    sum(cases.map((item) => item.grounding.valueInSource)),
    factTotal
  );
  metrics['grounding.sourceIsOwner'] = ratio(
    sum(cases.map((item) => item.grounding.sourceIsOwner)),
    factTotal
  );

  metrics['gate.keysUnique'] = ratio(
    count(cases, (item) => item.gate.keysUnique),
    cases.length
  );
  metrics['gate.turnNumbers'] = ratio(
    count(cases, (item) => item.gate.turnNumbersValid),
    cases.length
  );
  metrics['gate.decisionsResolved'] = ratio(
    count(cases, (item) => item.gate.unresolvedPhrases.length === 0),
    cases.length
  );

  const withExclusions = cases.filter((item) => item.gate.excludedValues.length > 0);
  metrics['gate.excludedMarked'] = ratio(
    count(withExclusions, (item) => item.gate.excludedMarkedNotIncluded),
    withExclusions.length
  );
  metrics['gate.excludedRemoved'] = ratio(
    count(
      withExclusions,
      (item) =>
        item.gate.excludedRemovedFromRecord &&
        item.gate.excludedAbsentFromStatements &&
        item.gate.excludedRecordedInNotes
    ),
    withExclusions.length
  );

  const withUpgrades = cases.filter((item) => item.gate.upgradedValues.length > 0);
  metrics['gate.upgradedMoved'] = ratio(
    count(
      withUpgrades,
      (item) => item.gate.upgradedMarkedCertain && item.gate.upgradedMovedToUserConfirmed
    ),
    withUpgrades.length
  );

  metrics['synthesis.exclusionCompliance'] = ratio(
    count(withExclusions, (item) => item.synthesis.excludedInCard.length === 0),
    withExclusions.length
  );
  const withForbidden = cases.filter(
    (item) => item.synthesis.forbiddenChecked.length > 0
  );
  metrics['synthesis.forbiddenAbsent'] = ratio(
    count(withForbidden, (item) => item.synthesis.forbiddenInCard.length === 0),
    withForbidden.length
  );
  const withRequired = cases.filter((item) => item.synthesis.requiredChecked.length > 0);
  metrics['synthesis.requiredPresent'] = ratio(
    count(withRequired, (item) => item.synthesis.requiredMissing.length === 0),
    withRequired.length
  );
  metrics['synthesis.tagListsMatch'] = ratio(
    count(cases, (item) => item.synthesis.tagListsMatchRecord),
    cases.length
  );
  metrics['synthesis.verificationPass'] = ratio(
    count(cases, (item) => item.synthesis.verificationPassed),
    cases.length
  );
  metrics['synthesis.uncertainNotAsserted'] = ratio(
    count(cases, (item) => !item.synthesis.uncertainAsserted),
    cases.length
  );
  metrics['synthesis.excludedNotFlagged'] = ratio(
    count(withExclusions, (item) => !item.synthesis.excludedFlagged),
    withExclusions.length
  );

  const provenanceFacts = sum(cases.map((item) => item.provenance.factCount));
  metrics['provenance.factsGrounded'] = ratio(
    sum(cases.map((item) => item.provenance.factsGrounded)),
    provenanceFacts
  );
  metrics['provenance.turnNumbers'] = ratio(
    count(cases, (item) => item.provenance.turnNumbersValid),
    cases.length
  );
  metrics['provenance.segmentationLossless'] = ratio(
    count(cases, (item) => item.provenance.segmentationLossless),
    cases.length
  );
  metrics['provenance.noExcludedMarks'] = ratio(
    count(withExclusions, (item) => item.provenance.excludedMarks.length === 0),
    withExclusions.length
  );

  metrics['determinism.identical'] = ratio(
    count(cases, (item) => item.deterministic),
    cases.length
  );

  metrics['verifier.probeDetection'] = ratio(
    sum(probes.map((probe) => probe.detectedKinds.length)),
    sum(probes.map((probe) => probe.expectedKinds.length))
  );
  const cleanProbes = probes.filter((probe) => probe.expectClean);
  metrics['verifier.cleanProbes'] = ratio(
    count(cleanProbes, (probe) => probe.unexpectedKinds.length === 0),
    cleanProbes.length
  );
  metrics['verifier.probesPassed'] = ratio(
    count(probes, (probe) => probe.passed),
    probes.length
  );
  metrics['verifier.kindsProbed'] = new Set(
    probes.flatMap((probe) => probe.expectedKinds)
  ).size;
  metrics['verifier.kindsDetected'] = new Set(
    probes.flatMap((probe) => probe.detectedKinds)
  ).size;

  return metrics;
}

/** Returns one message per threshold the run failed. */
export function checkThresholds(
  metrics: MetricMap,
  thresholds: ThresholdSpec[] = THRESHOLDS
): string[] {
  const failures: string[] = [];
  for (const spec of thresholds) {
    const value = metrics[spec.metric];
    if (value === undefined) {
      failures.push(`${spec.metric}: metric missing from the report`);
      continue;
    }
    if (value < spec.min - 1e-9) {
      failures.push(
        `${spec.metric}: ${formatMetric(spec.metric, value)} is below the regression gate ${formatMetric(
          spec.metric,
          spec.min
        )}`
      );
    }
  }
  return failures;
}

function list(values: string[]): string {
  return values.length === 0 ? 'none' : values.join(', ');
}

/** Human-readable findings, ordered fail → warn → info. */
export function collectFindings(report: LocalEvalReport): Finding[] {
  const findings: Finding[] = [];

  for (const item of report.cases) {
    const { extraction, grounding, gate, synthesis, provenance } = item;

    if (extraction.mustNotBeConfirmedViolations.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `confirmed a value that must stay unconfirmed: ${list(
          extraction.mustNotBeConfirmedViolations
        )}`,
      });
    }
    if (grounding.excerptNotGrounded.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `fact excerpt is not a verbatim part of its source message: ${list(
          grounding.excerptNotGrounded
        )}`,
      });
    }
    if (grounding.nonOwnerSources.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `fact source is not one of the owner's messages: ${list(
          grounding.nonOwnerSources
        )}`,
      });
    }
    if (synthesis.excludedInCard.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `card still mentions an excluded value: ${list(synthesis.excludedInCard)}`,
      });
    }
    if (synthesis.forbiddenInCard.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `card mentions a forbidden value: ${list(synthesis.forbiddenInCard)}`,
      });
    }
    if (provenance.excludedMarks.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: `provenance highlights an excluded value: ${list(provenance.excludedMarks)}`,
      });
    }
    if (!item.deterministic) {
      findings.push({
        severity: 'fail',
        caseId: item.id,
        message: 'two identical runs produced different output',
      });
    }

    const missed = [
      ...extraction.people.missed,
      ...extraction.places.missed,
      ...extraction.dates.missed,
      ...extraction.events.missed,
    ];
    if (missed.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `missed gold values: ${list(missed)}`,
      });
    }
    const lenient = [
      ...extraction.people.lenientOnly,
      ...extraction.places.lenientOnly,
      ...extraction.dates.lenientOnly,
      ...extraction.events.lenientOnly,
    ];
    if (lenient.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `matched only through stemming or a relationship group, so the value may be truncated or reworded: ${list(
          lenient
        )}`,
      });
    }
    if (extraction.mustNotBeAnyFactViolations.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `offered as a fact although it should not be one: ${list(
          extraction.mustNotBeAnyFactViolations
        )}`,
      });
    }
    if (grounding.valueNotInSource.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `fact value does not appear in its own source message: ${list(
          grounding.valueNotInSource
        )}`,
      });
    }
    if (extraction.uncertainMissed.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `uncertain values not captured: ${list(extraction.uncertainMissed)}`,
      });
    }
    if (gate.unresolvedPhrases.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `gate decisions that match no fact item: ${list(gate.unresolvedPhrases)}`,
      });
    }
    if (synthesis.requiredMissing.length > 0) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `required phrases missing from the card: ${list(synthesis.requiredMissing)}`,
      });
    }
    if (!synthesis.verificationPassed) {
      findings.push({
        severity: 'warn',
        caseId: item.id,
        message: `verifier flagged the card: ${list(Object.keys(synthesis.issueKinds))}`,
      });
    }

    const extra = [
      ...extraction.people.extra,
      ...extraction.places.extra,
      ...extraction.dates.extra,
      ...extraction.events.extra,
    ];
    if (extra.length > 0) {
      findings.push({
        severity: 'info',
        caseId: item.id,
        message: `extracted values not in the gold set: ${list(extra)}`,
      });
    }
    if (extraction.extraUncertain.length > 0) {
      findings.push({
        severity: 'info',
        caseId: item.id,
        message: `uncertain values not in the gold set: ${list(extraction.extraUncertain)}`,
      });
    }
    for (const gap of item.knownGaps) {
      findings.push({ severity: 'info', caseId: item.id, message: `known gap: ${gap}` });
    }
  }

  for (const probe of report.probes) {
    if (probe.missedKinds.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: `probe:${probe.id}`,
        message: `verifier did not raise: ${list(probe.missedKinds)} (raised: ${list(
          probe.raisedKinds
        )})`,
      });
    }
    if (probe.unexpectedKinds.length > 0) {
      findings.push({
        severity: 'fail',
        caseId: `probe:${probe.id}`,
        message: `verifier raised unexpected issues on a clean card: ${list(
          probe.unexpectedKinds
        )}`,
      });
    }
  }

  const order = { fail: 0, warn: 1, info: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function metricRows(
  metrics: MetricMap,
  thresholds: ThresholdSpec[]
): string[] {
  const byMetric = new Map(thresholds.map((spec) => [spec.metric, spec]));
  const names = Array.from(
    new Set([...Object.keys(metrics), ...thresholds.map((spec) => spec.metric)])
  ).sort();

  return names.map((name) => {
    const value = metrics[name];
    const spec = byMetric.get(name);
    const gate = spec ? formatMetric(name, spec.min) : '—';
    const target = spec ? formatMetric(name, spec.target) : '—';
    const status = spec
      ? value === undefined
        ? 'missing'
        : value < spec.min - 1e-9
          ? 'FAIL'
          : value >= spec.target - 1e-9
            ? 'at target'
            : 'below target'
      : '—';
    return `| ${name} | ${
      value === undefined ? '—' : formatMetric(name, value)
    } | ${gate} | ${target} | ${status} |`;
  });
}

function caseRow(item: CaseEvaluation): string {
  const { extraction, grounding, gate, synthesis, provenance } = item;
  const hygiene: string[] = [];
  if (extraction.mustNotBeConfirmedViolations.length > 0) {
    hygiene.push(`confirmed: ${list(extraction.mustNotBeConfirmedViolations)}`);
  }
  if (extraction.mustNotBeAnyFactViolations.length > 0) {
    hygiene.push(`non-fact: ${list(extraction.mustNotBeAnyFactViolations)}`);
  }
  if (grounding.valueNotInSource.length > 0) {
    hygiene.push(`ungrounded: ${list(grounding.valueNotInSource)}`);
  }

  return `| ${cell(item.id)} | ${formatRate(extraction.people.f1)} | ${formatRate(
    extraction.places.f1
  )} | ${formatRate(extraction.dates.f1)} | ${formatRate(
    extraction.events.f1
  )} | ${extraction.uncertainMissed.length === 0 ? 'ok' : `missed ${extraction.uncertainMissed.length}`} | ${
    hygiene.length === 0 ? 'ok' : cell(hygiene.join('; '))
  } | ${gate.unresolvedPhrases.length === 0 ? 'ok' : 'unresolved'} | ${
    synthesis.excludedInCard.length + synthesis.forbiddenInCard.length === 0
      ? 'ok'
      : 'leak'
  } | ${synthesis.verificationPassed ? 'pass' : 'flagged'} | ${
    provenance.segmentationLossless && provenance.excludedMarks.length === 0
      ? 'ok'
      : 'problem'
  } | ${item.deterministic ? 'yes' : 'no'} |`;
}

function probeRow(probe: ProbeEvaluation): string {
  return `| ${cell(probe.id)} | ${cell(list(probe.expectedKinds))}${
    probe.expectClean ? ' (must stay silent)' : ''
  } | ${cell(list(probe.raisedKinds))} | ${probe.passed ? 'pass' : 'FAIL'} |`;
}

/** Markdown report for humans; the JSON twin keeps the full detail. */
export function renderMarkdown(
  report: LocalEvalReport,
  metrics: MetricMap,
  failures: string[],
  thresholds: ThresholdSpec[] = THRESHOLDS
): string {
  const findings = collectFindings(report);
  const lines: string[] = [];

  lines.push('# Keepsake local evaluation');
  lines.push('');
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Engine: local deterministic simulation (no model calls, no network)`);
  lines.push(`- Gold cases: ${report.cases.length}; verifier probes: ${report.probes.length}`);
  lines.push(
    `- Scope: local only. This report is written to \`evals/reports/\` and nothing is uploaded or collected.`
  );
  lines.push('');
  lines.push(`## Regression gate: ${failures.length === 0 ? 'PASS' : 'FAIL'}`);
  lines.push('');
  if (failures.length === 0) {
    lines.push('Every threshold in `evals/thresholds.ts` is met.');
  } else {
    for (const failure of failures) lines.push(`- ${failure}`);
  }
  lines.push('');
  lines.push('## Metrics');
  lines.push('');
  lines.push('| Metric | Value | Gate | Target | Status |');
  lines.push('| --- | --- | --- | --- | --- |');
  lines.push(...metricRows(metrics, thresholds));
  lines.push('');
  lines.push('## Findings');
  lines.push('');
  if (findings.length === 0) {
    lines.push('No findings.');
  } else {
    for (const finding of findings) {
      lines.push(`- **${finding.severity.toUpperCase()}** \`${finding.caseId}\` — ${finding.message}`);
    }
  }
  lines.push('');
  lines.push('## Cases');
  lines.push('');
  lines.push(
    '| Case | people F1 | places F1 | dates F1 | events F1 | uncertain | fact hygiene | gate | card | verifier | provenance | deterministic |'
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  lines.push(...report.cases.map(caseRow));
  lines.push('');
  lines.push('## Verifier probes');
  lines.push('');
  lines.push('| Probe | Expected | Raised | Result |');
  lines.push('| --- | --- | --- | --- |');
  lines.push(...report.probes.map(probeRow));
  lines.push('');
  lines.push('## Compiled cards');
  lines.push('');
  for (const item of report.cases) {
    lines.push(`### ${item.id} — ${item.label}`);
    lines.push('');
    lines.push(`**${item.card.title}**`);
    lines.push('');
    if (item.card.introduction) {
      lines.push(item.card.introduction);
      lines.push('');
    }
    lines.push(item.card.body);
    lines.push('');
    lines.push(
      `- people: ${list(item.card.people)}; places: ${list(item.card.places)}; provenance marks: ${item.provenance.markCount}`
    );
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

/** JSON report with the full per-case detail. */
export function renderJson(
  report: LocalEvalReport,
  metrics: MetricMap,
  failures: string[],
  thresholds: ThresholdSpec[] = THRESHOLDS
): string {
  return `${JSON.stringify(
    {
      generatedAt: report.generatedAt,
      engine: 'local-deterministic',
      thresholds,
      failures,
      metrics,
      findings: collectFindings(report),
      report,
    },
    null,
    2
  )}\n`;
}
