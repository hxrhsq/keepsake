# Local Evaluation — Deterministic Quality Gate

A local, repeatable evaluation of the deterministic pipeline:

```
owner messages → extractor (Stage A) → fact confirmation gate → grounded synthesis → verifier → provenance
```

It runs entirely on the local simulation engine. There is **no model call, no
network request, no telemetry and no data collection**: the only output is a
JSON and a Markdown report written to `evals/reports/`, which is git-ignored.

## Run it

| Command | What it does |
| --- | --- |
| `npm run eval` | Runs all gold cases and verifier probes, writes `evals/reports/local-eval.md` and `local-eval.json`, and fails if any regression threshold is missed. |
| `npm run eval:types` | Type-checks `src` + `evals` (the eval code is not part of the app build). |
| `npm test` | Unit tests, including `tests/evalMetrics.test.ts` for the metric helpers and dataset sanity. |

`npm run eval` is deliberately separate from `npm test`: it writes a report and
is meant as a deliberate regression check, not as a unit-test side effect.

## What is measured

| Group | Metrics | Question it answers |
| --- | --- | --- |
| Extraction | `extraction.{people,places,dates,events}.{precision,recall,f1,strict}`, `extraction.uncertain.recall`, `extraction.mustNotBeConfirmed.cleanRate`, `extraction.mustNotBeAnyFact.cleanRate` | Did the extractor find the right entities, keep hedged details uncertain, and keep values that must not become facts out of the record? |
| Grounding | `grounding.excerpt`, `grounding.valueInSource`, `grounding.sourceIsOwner` | Does every fact quote one of the owner's own messages, verbatim, and does its value actually appear there? |
| Gate | `gate.keysUnique`, `gate.turnNumbers`, `gate.decisionsResolved`, `gate.excludedMarked`, `gate.excludedRemoved`, `gate.upgradedMoved` | Does the fact confirmation gate list unique items with the right answer numbers, and does it honour exclusions and certainty upgrades? |
| Synthesis | `synthesis.exclusionCompliance`, `synthesis.forbiddenAbsent`, `synthesis.requiredPresent`, `synthesis.tagListsMatch`, `synthesis.verificationPass`, `synthesis.uncertainNotAsserted`, `synthesis.excludedNotFlagged` | Does the card respect exclusions, avoid forbidden values, keep required phrases, match the record's tags, and pass the verifier? |
| Provenance | `provenance.factsGrounded`, `provenance.turnNumbers`, `provenance.segmentationLossless`, `provenance.noExcludedMarks` | Is every highlight a real quote from the right answer, and does highlighting never lose or duplicate text? |
| Determinism | `determinism.identical` | Do two runs of the same case produce the same record and card? |
| Verifier | `verifier.probeDetection`, `verifier.cleanProbes`, `verifier.probesPassed`, `verifier.kindsProbed`, `verifier.kindsDetected` | Does the verifier catch every injected violation and stay silent on supported cards? |

Two matching conventions are used on purpose:

- **Lenient** (`entityMatch`): normalised equality, or every meaningful word of
  one side present in the other, with stemming and relationship groups. This is
  the same convention as `backend/scripts/bedrock-eval.ts`, so the two reports
  stay comparable.
- **Strict** (`phraseMatch`): one side must be a whole-word phrase of the other.
  This is what caught the truncated value `Montr` for `Montréal` before the
  Unicode fix, which the lenient match accepts.

## Datasets

`evals/datasets/goldCases.ts` — labels are written from a plain reading of each
transcript, never copied from extractor output.

| Case | What it exercises |
| --- | --- |
| `camera-graduation` | Several people, places, an event anchor and a road trip; card must not invent Paris, mother, grandfather or 1998. |
| `watch-grandfather` | A person, a year and an event; card must not invent a grandmother, a war or Paris. |
| `mug-correction` | A decline, a hedged year, and a correction (`Seattle not Portland`). |
| `gate-exclude-place` | Owner unticks a place at the gate; the card must not mention it, the year must survive. |
| `gate-exclude-two` | Two exclusions in one sentence; the remaining sentences must stay usable. |
| `gate-upgrade-uncertain` | Owner vouches for a hedged year; it must move to `userConfirmedDetails`. |
| `negation-uncle` | "not my dad, it was my uncle" — the negated person must not be confirmed. |
| `unicode-names` | Accented name and place (`Zoë`, `Montréal`). |
| `decline-only` | The owner remembers nothing: zero facts, fallback card, empty provenance. |
| `decline-with-content` | An answer that opens with "I don’t know" but carries content: it must not be swallowed as a decline. |
| `tokyo-multi-fact` | Several people, three places, two years and a move event. |

`evals/datasets/verifierProbes.ts` — one deliberate violation per issue kind
plus three negative controls:

| Probe | Expected issue |
| --- | --- |
| `unsupported-number` | `unsupported_number` |
| `unsupported-place` | `unsupported_place` |
| `unsupported-proper-noun` | `unsupported_proper_noun` |
| `unsupported-relationship` | `unsupported_relationship` |
| `unsupported-emotion` | `unsupported_emotion` |
| `uncertain-as-fact` | `uncertain_presented_as_fact` |
| `superseded-detail` | `superseded_detail` |
| `negated-fact-reversed` | `negated_fact_reversed` |
| `low-evidence-sentence` | `low_evidence_sentence` |
| `user-excluded-detail` | `user_excluded_detail` |
| `clean-supported` | none (must stay silent) |
| `clean-hedged-uncertain` | none (must stay silent) |
| `clean-owner-confirmed` | none (must stay silent) |

## Thresholds: gate vs target

`evals/thresholds.ts` holds one row per metric with two numbers:

- **`min` — the regression gate.** The run fails below it. Every `min` is the
  observed baseline of the deterministic engine.
- **`target` — where we want to be.** Reported, never enforced.

A green run means **"no regression"**. When a known defect is deliberately left
open, its `min` sits below `target` and the gap is listed under "Open findings".
Today every gate sits at its target, because the four defects the first baseline
exposed have been fixed (see "Fixed findings"). Raise a gate only together with a
real improvement; never lower one to hide a regression, and never edit a gold
label to make a run pass.

## Baseline

Local deterministic engine, 11 gold cases, 13 probes:

| Metric | Baseline | Target |
| --- | --- | --- |
| `determinism.identical` | 100% | 100% |
| `extraction.people.f1` / `.strict` | 100% / 100% | 100% |
| `extraction.places.f1` / `.strict` | 100% / 100% | 100% |
| `extraction.dates.f1`, `extraction.events.f1` | 100% | 100% |
| `extraction.uncertain.recall` | 100% | 100% |
| `extraction.mustNotBeConfirmed.cleanRate` | 100% | 100% |
| `extraction.mustNotBeAnyFact.cleanRate` | 100% | 100% |
| `grounding.excerpt` / `sourceIsOwner` / `valueInSource` | 100% / 100% / 100% | 100% |
| all `gate.*` | 100% | 100% |
| `synthesis.exclusionCompliance` | 100% | 100% |
| `synthesis.forbiddenAbsent` | 100% | 100% |
| `synthesis.verificationPass`, `tagListsMatch`, `requiredPresent`, `uncertainNotAsserted` | 100% | 100% |
| all `provenance.*` | 100% | 100% |
| `verifier.probeDetection` / `cleanProbes` | 100% / 100% | 100% |
| `verifier.kindsDetected` | 10 of 10 | 10 |

The first baseline (10 gold cases, before the fixes below) measured
`extraction.people.strict` 91.7%, `extraction.places.*` 90%,
`extraction.mustNotBeAnyFact.cleanRate` 80%, `grounding.valueInSource` 94% and
`synthesis.forbiddenAbsent` 83.3%. Those gates were raised together with the
fixes, so the same defects cannot come back silently.

## Fixed findings

The first baseline exposed four real defects. All four are fixed; each has a
regression test in `tests/extractorTruthfulnessFixes.test.ts` and a gold case in
the evaluation.

1. **Accented names and places were truncated.** `Montréal` came out as `Montr`
   and `my grandmother Zoë` as `My grandmother Zo`, which also broke
   `grounding.valueInSource`. Cause: ASCII character classes and ASCII `\b` in
   `src/services/memoryExtractor.ts`. Fix: the person, place, correction and
   negation-stripping patterns now use `\p{Lu}\p{Ll}+` with the `u` flag and
   Unicode-safe word boundaries (`(?<![\p{L}\p{N}])` / `(?![\p{L}\p{N}])`).
2. **A decline was stored as a fact.** A recognised non-answer was pushed into
   `uncertainDetails`, so "I don't remember." was offered at the fact
   confirmation gate and collected as a provenance fact. Fix: the decline branch
   no longer creates a fact. Decline awareness now lives only in
   `ConversationMemoryState.unresolvedReferences` and in the running summary
   ("The owner declined to answer once/twice/N times"), which is where the
   object needs it.
3. **Some declines were not recognised.** The pattern only understood ASCII
   apostrophes and "don't really know", so "I really don’t know." stayed a
   verbatim statement and became the whole card. Fix: typographic apostrophes are
   normalised, and the anchored whole-message pattern now allows filler words and
   adverbs ("No, I honestly can’t recall, sorry."). The short-answer branch
   deliberately still does **not** include "don't know", so an answer with
   content — "I don’t know the name of the shop, but my aunt bought it in
   Zürich." — is never swallowed (gold case `decline-with-content`).
4. **A corrected-away value stayed uncertain.** `removeSupersededFact` only ran
   on the five confirmed buckets, so after "Actually, Seattle not Portland" the
   gate still offered Portland. Fix: corrections now also clear
   `uncertainDetails`.

One follow-on defect surfaced while fixing these: with no statements left, the
empty-state card body ("No confirmed memories were recorded …") was flagged as
an unsupported proper noun, because "No" was missing from the verifier's list of
sentence openers. Negation openers (`No`, `Not`, `None`, `Nothing`, `Neither`,
`Never`, `Nobody`) were added to `IGNORED_SENTENCE_STARTERS` in
`src/services/storyVerifier.ts`; the verifier's evidence rules are otherwise
unchanged.

## Open findings

None. Every metric is at its target on the current deterministic engine.

## Not covered

- **The real model path.** `backend/scripts/bedrock-eval.ts` still runs three
  shared scenarios against the live adapter and has no gate decisions,
  exclusions or upgrades. Extending it needs AWS credentials and a real run, so
  it was left untouched.
- **UI behaviour.** The evaluation calls the same service functions the UI
  calls, but it does not render pages or drive the browser.
- **Voice, image opt-in and archive import/export.** Covered by their own unit
  tests, not by this evaluation.
- **Non-English conversations.** All transcripts are English; `unicode-names` and
  `decline-with-content` are the only non-ASCII data.
- **Long conversations and performance.** Every case is a handful of turns.
- **Story quality as a human would judge it.** The checks are mechanical:
  grounding, exclusions, forbidden values, verifier issues. A card can pass every
  metric and still read badly.

## Extending it

- **Add a gold case:** append to `GOLD_CASES` in `evals/datasets/goldCases.ts`
  with the transcript and the labels a careful reader would write. Use
  `mustNotBeAnyFact` for anything that must not be offered as a fact at all, and
  `knownGaps` to explain an expected miss instead of hiding it.
- **Add a probe:** append to `VERIFIER_PROBES` with the issue kind the verifier
  must raise, or `expectClean: true` for a negative control.
- **Change a threshold:** edit `evals/thresholds.ts` and say why in `note`. If a
  metric moves because the product improved, raise `min` to the new baseline so
  the improvement cannot regress.
