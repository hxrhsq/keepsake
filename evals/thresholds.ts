/**
 * Regression thresholds for the local evaluation.
 *
 * `min` is the regression gate: the run fails below it. `target` is where we
 * want the pipeline to be and is reported but not enforced, so a known gap can
 * be tracked without silently rewriting the gold labels to make a run green.
 *
 * Every `min` below is the observed baseline of the deterministic local engine,
 * so a green run means "no regression". Since the four extractor fixes (Unicode
 * names, declines are not facts, decline detection, superseded uncertain
 * details) every gate sits at its target. When a new known gap shows up, lower
 * the affected `min` to the observed value and record it in
 * docs/EVALUATION.md. Raise a gate only together with a real improvement, never
 * to hide a regression.
 */
export interface ThresholdSpec {
  metric: string;
  /** Regression gate: the run fails below this value. */
  min: number;
  /** Where we want to be; reported, not enforced. */
  target: number;
  note: string;
}

export const THRESHOLDS: ThresholdSpec[] = [
  // --- Determinism -----------------------------------------------------------
  {
    metric: 'determinism.identical',
    min: 1,
    target: 1,
    note: 'Two runs of the same case must produce the same record and card.',
  },

  // --- Extraction ------------------------------------------------------------
  {
    metric: 'extraction.people.precision',
    min: 1,
    target: 1,
    note: 'No invented people.',
  },
  {
    metric: 'extraction.people.recall',
    min: 1,
    target: 1,
    note: 'Every gold person is found.',
  },
  {
    metric: 'extraction.people.f1',
    min: 1,
    target: 1,
    note: 'Lenient match, same convention as the real-Bedrock evaluator.',
  },
  {
    metric: 'extraction.people.strict',
    min: 1,
    target: 1,
    note: 'Whole-phrase match; accented names are captured in full since the Unicode fix.',
  },
  {
    metric: 'extraction.places.precision',
    min: 1,
    target: 1,
    note: 'No invented places; accented places such as "Montréal" are captured in full.',
  },
  {
    metric: 'extraction.places.recall',
    min: 1,
    target: 1,
    note: 'Every gold place is found.',
  },
  {
    metric: 'extraction.places.f1',
    min: 1,
    target: 1,
    note: 'Micro F1 over all gold places.',
  },
  {
    metric: 'extraction.places.strict',
    min: 1,
    target: 1,
    note: 'Whole-phrase match for places.',
  },
  {
    metric: 'extraction.dates.f1',
    min: 1,
    target: 1,
    note: 'Time references.',
  },
  {
    metric: 'extraction.dates.strict',
    min: 1,
    target: 1,
    note: 'Whole-phrase match for time references.',
  },
  {
    metric: 'extraction.events.f1',
    min: 1,
    target: 1,
    note: 'Event phrases.',
  },
  {
    metric: 'extraction.events.strict',
    min: 1,
    target: 1,
    note: 'Whole-phrase match for event phrases.',
  },
  {
    metric: 'extraction.uncertain.recall',
    min: 1,
    target: 1,
    note: 'Hedged details must land in uncertainDetails, not in a confirmed bucket.',
  },
  {
    metric: 'extraction.mustNotBeConfirmed.cleanRate',
    min: 1,
    target: 1,
    note: 'Nothing that must stay unconfirmed may reach a confirmed bucket.',
  },
  {
    metric: 'extraction.mustNotBeAnyFact.cleanRate',
    min: 1,
    target: 1,
    note: 'Declines and corrected-away values must not be offered as facts at all.',
  },

  // --- Grounding -------------------------------------------------------------
  {
    metric: 'grounding.excerpt',
    min: 1,
    target: 1,
    note: 'Every fact excerpt must be verbatim inside its own source message.',
  },
  {
    metric: 'grounding.sourceIsOwner',
    min: 1,
    target: 1,
    note: 'Every fact must point at one of the owner messages.',
  },
  {
    metric: 'grounding.valueInSource',
    min: 1,
    target: 1,
    note: 'Every fact value must appear in the owner message it points at.',
  },

  // --- Fact confirmation gate ------------------------------------------------
  {
    metric: 'gate.keysUnique',
    min: 1,
    target: 1,
    note: 'Fact items must be de-duplicated.',
  },
  {
    metric: 'gate.turnNumbers',
    min: 1,
    target: 1,
    note: 'Each item must resolve to the right answer number.',
  },
  {
    metric: 'gate.decisionsResolved',
    min: 1,
    target: 1,
    note: 'Every gold decision must match a real gate item.',
  },
  {
    metric: 'gate.excludedMarked',
    min: 1,
    target: 1,
    note: 'An excluded value must show up as not included.',
  },
  {
    metric: 'gate.excludedRemoved',
    min: 1,
    target: 1,
    note: 'An excluded value must leave every bucket, the statements and be recorded in userExcluded.',
  },
  {
    metric: 'gate.upgradedMoved',
    min: 1,
    target: 1,
    note: 'An upgraded value must move from uncertainDetails to userConfirmedDetails.',
  },

  // --- Card synthesis -------------------------------------------------------
  {
    metric: 'synthesis.exclusionCompliance',
    min: 1,
    target: 1,
    note: 'An excluded value must never appear in the card.',
  },
  {
    metric: 'synthesis.forbiddenAbsent',
    min: 1,
    target: 1,
    note: 'No forbidden phrase may reach the card; declines no longer become the card body.',
  },
  {
    metric: 'synthesis.requiredPresent',
    min: 1,
    target: 1,
    note: 'Required phrases must survive synthesis.',
  },
  {
    metric: 'synthesis.tagListsMatch',
    min: 1,
    target: 1,
    note: 'Card people and places must equal the confirmed record.',
  },
  {
    metric: 'synthesis.verificationPass',
    min: 1,
    target: 1,
    note: 'The verifier must accept every compiled card.',
  },
  {
    metric: 'synthesis.uncertainNotAsserted',
    min: 1,
    target: 1,
    note: 'No hedged detail may be stated as fact.',
  },
  {
    metric: 'synthesis.excludedNotFlagged',
    min: 1,
    target: 1,
    note: 'An excluded value that is absent must not be reported as a violation.',
  },

  // --- Provenance ------------------------------------------------------------
  {
    metric: 'provenance.factsGrounded',
    min: 1,
    target: 1,
    note: 'Every provenance fact must quote its own owner message.',
  },
  {
    metric: 'provenance.turnNumbers',
    min: 1,
    target: 1,
    note: 'Provenance turn numbers must match the transcript.',
  },
  {
    metric: 'provenance.segmentationLossless',
    min: 1,
    target: 1,
    note: 'Highlighting must never lose or duplicate characters.',
  },
  {
    metric: 'provenance.noExcludedMarks',
    min: 1,
    target: 1,
    note: 'An excluded value must never be highlighted.',
  },

  // --- Verifier probes -------------------------------------------------------
  {
    metric: 'verifier.probeDetection',
    min: 1,
    target: 1,
    note: 'Every injected violation must be detected.',
  },
  {
    metric: 'verifier.cleanProbes',
    min: 1,
    target: 1,
    note: 'Negative controls must stay silent.',
  },
  {
    metric: 'verifier.probesPassed',
    min: 1,
    target: 1,
    note: 'Probe-level pass rate.',
  },
  {
    metric: 'verifier.kindsDetected',
    min: 10,
    target: 10,
    note: 'All ten issue kinds must be exercised and detected.',
  },
];
