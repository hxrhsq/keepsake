/**
 * Local evaluation runner.
 *
 * Runs the deterministic pipeline (local extractor → fact confirmation gate →
 * grounded synthesis → verifier → provenance) over the gold cases, and the
 * adversarial verifier probes. Nothing is sent anywhere: no network calls, no
 * telemetry, no reads of user data.
 */
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { textContainsPhrase } from '../src/services/evidence';
import {
  applyFactDecisions,
  buildFactConfirmationItems,
  buildTurnIndex,
  EMPTY_FACT_DECISIONS,
  markFactsConfirmed,
  normalizeFactValue,
  type FactConfirmationItem,
} from '../src/services/factConfirmation';
import {
  collectProvenanceFacts,
  segmentTextWithProvenance,
} from '../src/services/provenance';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';
import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  FactDecisions,
  KeepsakeObject,
  TraceableFact,
} from '../src/types/keepsake';
import { GOLD_CASES, buildCaseMessages, type GoldCase } from './datasets/goldCases';
import { VERIFIER_PROBES, type VerifierProbe } from './datasets/verifierProbes';
import {
  arraysEqual,
  cardFullText,
  countBy,
  entityMatch,
  findOffenders,
  isExcerptGrounded,
  isSegmentationLossless,
  isSourceOwnerMessage,
  isValueInSource,
  scoreEntities,
  type SetScore,
} from './metrics';

const CONFIRMED_AT = '2026-02-02T00:00:00.000Z';

export interface ExtractionEvaluation {
  people: SetScore;
  places: SetScore;
  dates: SetScore;
  events: SetScore;
  uncertainFound: string[];
  uncertainMissed: string[];
  extraUncertain: string[];
  mustNotBeConfirmedViolations: string[];
  mustNotBeAnyFactViolations: string[];
}

export interface GroundingEvaluation {
  factCount: number;
  excerptGrounded: number;
  valueInSource: number;
  sourceIsOwner: number;
  /** Fact values whose excerpt is not a verbatim part of the source message. */
  excerptNotGrounded: string[];
  /** Fact values that do not appear in their own source message. */
  valueNotInSource: string[];
  /** Fact values whose source is not one of the owner's messages. */
  nonOwnerSources: string[];
}

export interface GateEvaluation {
  itemCount: number;
  keysUnique: boolean;
  turnNumbersValid: boolean;
  unresolvedPhrases: string[];
  excludedValues: string[];
  excludedMarkedNotIncluded: boolean;
  excludedRemovedFromRecord: boolean;
  excludedAbsentFromStatements: boolean;
  excludedRecordedInNotes: boolean;
  upgradedValues: string[];
  upgradedMarkedCertain: boolean;
  upgradedMovedToUserConfirmed: boolean;
}

export interface SynthesisEvaluation {
  excludedInCard: string[];
  forbiddenInCard: string[];
  requiredMissing: string[];
  /** The gold lists actually checked for this case (denominators for the rates). */
  forbiddenChecked: string[];
  requiredChecked: string[];
  tagListsMatchRecord: boolean;
  verificationPassed: boolean;
  issueKinds: Record<string, number>;
  uncertainAsserted: boolean;
  excludedFlagged: boolean;
}

export interface ProvenanceEvaluation {
  factCount: number;
  factsGrounded: number;
  turnNumbersValid: boolean;
  segmentationLossless: boolean;
  markCount: number;
  excludedMarks: string[];
}

export interface CaseEvaluation {
  id: string;
  label: string;
  knownGaps: string[];
  extraction: ExtractionEvaluation;
  grounding: GroundingEvaluation;
  gate: GateEvaluation;
  synthesis: SynthesisEvaluation;
  provenance: ProvenanceEvaluation;
  deterministic: boolean;
  card: {
    title: string;
    introduction: string;
    body: string;
    people: string[];
    places: string[];
  };
}

export interface ProbeEvaluation {
  id: string;
  description: string;
  expectClean: boolean;
  expectedKinds: string[];
  raisedKinds: string[];
  detectedKinds: string[];
  missedKinds: string[];
  unexpectedKinds: string[];
  passed: boolean;
}

export interface LocalEvalReport {
  generatedAt: string;
  cases: CaseEvaluation[];
  probes: ProbeEvaluation[];
}

interface PipelineRun {
  object: KeepsakeObject;
  messages: ConversationMessage[];
  extraction: ConfirmedMemoryRecord;
  items: FactConfirmationItem[];
  decisions: FactDecisions;
  unresolved: string[];
  excludedValues: string[];
  upgradedValues: string[];
  filtered: ConfirmedMemoryRecord;
  confirmed: ConfirmedMemoryRecord;
  story: Awaited<
    ReturnType<ContextualSimulatedEngine['synthesizeStoryFromRecord']>
  >['data'];
}

function allFactsOf(record: ConfirmedMemoryRecord): TraceableFact[] {
  return [
    ...record.confirmedPeople,
    ...record.confirmedRelationships,
    ...record.confirmedLocations,
    ...record.confirmedEvents,
    ...record.confirmedDates,
    ...(record.userConfirmedDetails ?? []),
    ...record.uncertainDetails,
  ];
}

function valuesOf(facts: TraceableFact[]): string[] {
  return facts.map((fact) => fact.value);
}

/**
 * Mirrors what the gate UI actually stores: decisions are expressed as the
 * normalized value of a real gate item, so a gold phrase that never appears in
 * the list is reported as unresolved instead of silently ignored.
 */
function resolveDecisions(
  items: FactConfirmationItem[],
  goldCase: GoldCase
): {
  decisions: FactDecisions;
  unresolved: string[];
  excludedValues: string[];
  upgradedValues: string[];
} {
  const excluded: string[] = [];
  const upgraded: string[] = [];
  const excludedValues: string[] = [];
  const upgradedValues: string[] = [];
  const unresolved: string[] = [];

  const resolve = (phrase: string, norms: string[], display: string[]) => {
    const item = items.find((candidate) => entityMatch(candidate.value, phrase));
    if (!item) {
      unresolved.push(phrase);
      return;
    }
    const norm = normalizeFactValue(item.value);
    if (!norms.includes(norm)) {
      norms.push(norm);
      display.push(item.value);
    }
  };

  for (const phrase of goldCase.decisions?.exclude ?? []) {
    resolve(phrase, excluded, excludedValues);
  }
  for (const phrase of goldCase.decisions?.upgrade ?? []) {
    resolve(phrase, upgraded, upgradedValues);
  }

  return {
    decisions: { excluded, upgraded },
    unresolved,
    excludedValues,
    upgradedValues,
  };
}

async function runPipeline(goldCase: GoldCase): Promise<PipelineRun> {
  const object = goldCase.object;
  const messages = buildCaseMessages(goldCase);
  const engine = new ContextualSimulatedEngine(0);

  const extraction = (await engine.extractConfirmedMemory({ object, messages })).data;
  const items = buildFactConfirmationItems(extraction, messages, EMPTY_FACT_DECISIONS);
  const resolved = resolveDecisions(items, goldCase);

  const filtered = applyFactDecisions(extraction, resolved.decisions);
  const confirmed = markFactsConfirmed(filtered, CONFIRMED_AT);
  const story = (
    await engine.synthesizeStoryFromRecord({ object, messages, memoryRecord: confirmed })
  ).data;

  return { object, messages, extraction, items, ...resolved, filtered, confirmed, story };
}

function digestOf(run: PipelineRun): string {
  return JSON.stringify({
    title: run.story.title,
    introduction: run.story.introduction,
    body: run.story.body,
    people: run.story.people,
    places: run.story.places,
    record: run.confirmed,
    issues: run.story.verification?.issues ?? [],
  });
}

function evaluateExtraction(run: PipelineRun, goldCase: GoldCase): ExtractionEvaluation {
  const { extraction } = run;
  const { gold } = goldCase;

  const confirmedValues = [
    ...valuesOf(extraction.confirmedPeople),
    ...valuesOf(extraction.confirmedRelationships),
    ...valuesOf(extraction.confirmedLocations),
    ...valuesOf(extraction.confirmedEvents),
    ...valuesOf(extraction.confirmedDates),
  ];

  const uncertainValues = valuesOf(extraction.uncertainDetails);
  const uncertainFound = gold.uncertain.filter((value) =>
    uncertainValues.some((candidate) => entityMatch(candidate, value))
  );
  const allFactValues = [...confirmedValues, ...uncertainValues];

  return {
    people: scoreEntities(valuesOf(extraction.confirmedPeople), gold.people),
    places: scoreEntities(valuesOf(extraction.confirmedLocations), gold.places),
    dates: scoreEntities(valuesOf(extraction.confirmedDates), gold.dates),
    events: scoreEntities(valuesOf(extraction.confirmedEvents), gold.events),
    uncertainFound,
    uncertainMissed: gold.uncertain.filter((value) => !uncertainFound.includes(value)),
    extraUncertain: uncertainValues.filter(
      (candidate) => !gold.uncertain.some((value) => entityMatch(candidate, value))
    ),
    mustNotBeConfirmedViolations: gold.mustNotBeConfirmed.filter((value) =>
      confirmedValues.some((candidate) => textContainsPhrase(candidate, value))
    ),
    mustNotBeAnyFactViolations: gold.mustNotBeAnyFact.filter((value) =>
      allFactValues.some((candidate) => textContainsPhrase(candidate, value))
    ),
  };
}

function evaluateGrounding(run: PipelineRun): GroundingEvaluation {
  const facts = allFactsOf(run.extraction);
  return {
    factCount: facts.length,
    excerptGrounded: facts.filter((fact) => isExcerptGrounded(fact, run.messages)).length,
    valueInSource: facts.filter((fact) => isValueInSource(fact, run.messages)).length,
    sourceIsOwner: facts.filter((fact) => isSourceOwnerMessage(fact, run.messages)).length,
    excerptNotGrounded: facts
      .filter((fact) => !isExcerptGrounded(fact, run.messages))
      .map((fact) => fact.value),
    valueNotInSource: facts
      .filter((fact) => !isValueInSource(fact, run.messages))
      .map((fact) => fact.value),
    nonOwnerSources: facts
      .filter((fact) => !isSourceOwnerMessage(fact, run.messages))
      .map((fact) => fact.value),
  };
}

function evaluateGate(run: PipelineRun): GateEvaluation {
  const turnIndex = buildTurnIndex(run.messages);
  const reviewedItems = buildFactConfirmationItems(run.extraction, run.messages, run.decisions);
  const excludedNorms = run.decisions.excluded;
  const upgradedNorms = run.decisions.upgraded;

  const filteredFacts = allFactsOf(run.filtered);
  const userExcluded = run.filtered.verificationNotes?.userExcluded ?? [];

  return {
    itemCount: run.items.length,
    keysUnique: new Set(run.items.map((item) => item.key)).size === run.items.length,
    turnNumbersValid: run.items.every(
      (item) => item.turnNumber === (turnIndex.get(item.sourceMessageId) ?? null)
    ),
    unresolvedPhrases: run.unresolved,
    excludedValues: run.excludedValues,
    excludedMarkedNotIncluded: excludedNorms.every((norm) =>
      reviewedItems.some(
        (item) => normalizeFactValue(item.value) === norm && item.included === false
      )
    ),
    excludedRemovedFromRecord: excludedNorms.every(
      (norm) => !filteredFacts.some((fact) => normalizeFactValue(fact.value) === norm)
    ),
    excludedAbsentFromStatements: excludedNorms.every(
      (norm) => !run.filtered.directStatements.some((statement) =>
        textContainsPhrase(statement.text, norm)
      )
    ),
    excludedRecordedInNotes: excludedNorms.every((norm) =>
      userExcluded.some((value) => normalizeFactValue(value) === norm)
    ),
    upgradedValues: run.upgradedValues,
    upgradedMarkedCertain: upgradedNorms.every((norm) =>
      reviewedItems.some(
        (item) =>
          normalizeFactValue(item.value) === norm &&
          item.upgradedByUser === true &&
          item.confidence === 'confirmed'
      )
    ),
    upgradedMovedToUserConfirmed: upgradedNorms.every(
      (norm) =>
        (run.filtered.userConfirmedDetails ?? []).some(
          (fact) => normalizeFactValue(fact.value) === norm
        ) &&
        !run.filtered.uncertainDetails.some(
          (fact) => normalizeFactValue(fact.value) === norm
        )
    ),
  };
}

function evaluateSynthesis(run: PipelineRun, goldCase: GoldCase): SynthesisEvaluation {
  const fullText = cardFullText(run.story);
  const issues = run.story.verification?.issues ?? [];

  return {
    excludedInCard: findOffenders(fullText, run.excludedValues),
    forbiddenInCard: findOffenders(fullText, goldCase.gold.forbiddenInCard),
    requiredMissing: goldCase.gold.requiredInCard.filter(
      (value) => !textContainsPhrase(fullText, value)
    ),
    forbiddenChecked: [...goldCase.gold.forbiddenInCard],
    requiredChecked: [...goldCase.gold.requiredInCard],
    tagListsMatchRecord:
      arraysEqual(run.story.people, valuesOf(run.confirmed.confirmedPeople)) &&
      arraysEqual(run.story.places, valuesOf(run.confirmed.confirmedLocations)),
    verificationPassed: run.story.verification?.passed ?? false,
    issueKinds: countBy(issues.map((issue) => issue.kind)),
    uncertainAsserted: issues.some((issue) => issue.kind === 'uncertain_presented_as_fact'),
    excludedFlagged: issues.some((issue) => issue.kind === 'user_excluded_detail'),
  };
}

function evaluateProvenance(run: PipelineRun): ProvenanceEvaluation {
  const facts = collectProvenanceFacts(run.confirmed, run.messages);
  const turnIndex = buildTurnIndex(run.messages);
  const excludedNorms = run.decisions.excluded;

  let segmentationLossless = true;
  let markCount = 0;
  const excludedMarks: string[] = [];

  for (const text of [run.story.title, run.story.introduction, run.story.body]) {
    const segments = segmentTextWithProvenance(text, facts);
    if (!isSegmentationLossless(text, segments)) segmentationLossless = false;
    for (const segment of segments) {
      if (!segment.fact) continue;
      markCount += 1;
      if (excludedNorms.includes(normalizeFactValue(segment.fact.value))) {
        excludedMarks.push(segment.fact.value);
      }
    }
  }

  return {
    factCount: facts.length,
    factsGrounded: facts.filter((fact) => isExcerptGrounded(fact, run.messages)).length,
    turnNumbersValid: facts.every(
      (fact) => fact.turnNumber === (turnIndex.get(fact.sourceMessageId) ?? null)
    ),
    segmentationLossless,
    markCount,
    excludedMarks,
  };
}

async function evaluateCase(goldCase: GoldCase): Promise<CaseEvaluation> {
  const run = await runPipeline(goldCase);
  const second = await runPipeline(goldCase);

  return {
    id: goldCase.id,
    label: goldCase.label,
    knownGaps: goldCase.knownGaps ?? [],
    extraction: evaluateExtraction(run, goldCase),
    grounding: evaluateGrounding(run),
    gate: evaluateGate(run),
    synthesis: evaluateSynthesis(run, goldCase),
    provenance: evaluateProvenance(run),
    deterministic: digestOf(run) === digestOf(second),
    card: {
      title: run.story.title,
      introduction: run.story.introduction,
      body: run.story.body,
      people: run.story.people,
      places: run.story.places,
    },
  };
}

export function evaluateProbe(probe: VerifierProbe): ProbeEvaluation {
  const result = verifyStoryAgainstRecord(probe.story, probe.record, probe.objectName);
  const raisedKinds = Array.from(new Set(result.issues.map((issue) => issue.kind)));
  const detectedKinds = probe.expectKinds.filter((kind) => raisedKinds.includes(kind));
  const missedKinds = probe.expectKinds.filter((kind) => !raisedKinds.includes(kind));
  const unexpectedKinds = probe.expectClean ? raisedKinds : [];

  return {
    id: probe.id,
    description: probe.description,
    expectClean: Boolean(probe.expectClean),
    expectedKinds: [...probe.expectKinds],
    raisedKinds,
    detectedKinds,
    missedKinds,
    unexpectedKinds,
    passed: missedKinds.length === 0 && unexpectedKinds.length === 0,
  };
}

export async function runLocalEvaluation(
  cases: GoldCase[] = GOLD_CASES,
  probes: VerifierProbe[] = VERIFIER_PROBES
): Promise<LocalEvalReport> {
  const evaluations: CaseEvaluation[] = [];
  for (const goldCase of cases) {
    evaluations.push(await evaluateCase(goldCase));
  }

  return {
    generatedAt: new Date().toISOString(),
    cases: evaluations,
    probes: probes.map(evaluateProbe),
  };
}
