# New Features: Owner-in-the-Loop Trust & Data Portability

This document describes the three first-tier features added after the P0/P1 audit work
(branch `fix/p0-audit`, on top of `aa3e339`). Scope was limited to the audit's
"strongly recommended first" tier; the second/third-tier ideas (voice narration,
timeline view, memory prompts, family accounts) were intentionally not implemented.

## 1. Fact Confirmation Gate

**Where:** `src/components/FactConfirmationPage.tsx`, `src/services/factConfirmation.ts`

Compiling a card no longer jumps straight from Stage A extraction to Stage B prose.
A new `fact-confirm` view lists every traceable fact grouped by category
(People / Relationships / Places / Moments / Dates / Uncertain details), each row
showing the owner's own quote and the answer number it came from.

- **Untick a detail** → it is removed from every record bucket, its phrase is redacted
  from the verbatim statements (an optional leading preposition such as "in" is removed
  with it; a sentence that would be left too thin is dropped), and the value is recorded
  in `memoryRecord.verificationNotes.userExcluded`.
- **Mark an uncertain detail as certain** → it moves from `uncertainDetails` into the
  new `memoryRecord.userConfirmedDetails` bucket with `confidence: 'confirmed'`.
- **"These are correct — write my story"** → stamps `verificationNotes.userConfirmedAt`,
  then runs Stage B on the filtered record via the new
  `StoryEngineProvider.synthesizeStoryFromRecord()` (both engines implement it; the
  resilient engine still falls back to local grounded synthesis if the backend call fails).
- **Persistence**: decisions are stored on the story as `factDecisions`
  (`{ excluded: string[], upgraded: string[] }`, normalized values) plus `factConfirmedAt`,
  and are re-applied whenever the record is re-extracted, so a recompile never resurrects
  a detail the owner removed or re-hedges a detail the owner vouched for.

**Enforcement**: `storyVerifier` gained a `user_excluded_detail` issue kind. If a composed
card mentions a value the owner excluded, verification fails and the engine falls back to
local grounded synthesis on the filtered record. The Stage B system prompt also states
that `userConfirmedDetails` may be written as facts and `verificationNotes.userExcluded`
must never appear.

**Boundaries (honest)**:
- The gate confirms the *fact list*, not the prose. The card stamp reads
  "Facts confirmed by you · Review the wording", never "no invented details".
- An excluded detail can still appear inside a *source quote* shown in the provenance
  panel or popover, because those quotes are the owner's verbatim words.
- Upgrading a detail marks it certain in the record; the already-written prose is not
  rewritten until the card is recompiled (the UI says so).
- The backend accepts the extra optional record fields as-is (no schema change needed);
  a deployed backend that predates this change simply ignores them.

## 2. Provenance View

**Where:** `src/components/ProvenanceText.tsx`, `src/services/provenance.ts`,
`src/components/StoryCardPage.tsx`

- Facts used in the card are underlined in the title, introduction and body. Clicking a
  mark opens a popover with the fact value, the owner's quote and "Your answer #N".
- Matching is case-insensitive, longest-value-first, and never matches inside a word.
- A collapsible **"Where this card came from"** panel lists: details used (with quotes and
  answer numbers), details kept as uncertain (with an "Actually, this is certain" button
  that records the upgrade on the story), and details deliberately not written
  (unverified by evidence, or owner-excluded) with the reason.
- Older stories without a `memoryRecord`, and cards the owner edited by hand, show an
  explicit "nothing to link back to" note instead of pretending to have provenance.

## 3. Draft Auto-Recovery & Full Archive Export/Import

**Where:** `src/services/draftStore.ts` (IndexedDB via `idb-keyval`),
`src/services/archiveExport.ts` (ZIP via `jszip`), `src/services/storage.ts`

### Draft auto-recovery
- The in-progress interview (object, messages, compiled card, gate decisions) is
  autosaved to IndexedDB (`keepsake.interview_draft.v1`) with a 500 ms debounce.
- On load, a banner offers **Resume** or **Discard**; resuming restores the conversation
  or the compiled card with its decisions intact.
- The draft is cleared (and further writes suppressed) once the story is saved to
  My Keepsakes, and a new message re-enables autosave. Starting a new interview while an
  unsaved one exists asks for confirmation first.
- Draft writes never throw into the interview flow; if IndexedDB is unavailable the app
  simply behaves as before.

### Archive export / import
- **Story card**: `Export Archive` (`.zip` with `story.json` full record, `story.md`
  readable text including a "Where these details came from" section, and the photo file
  when the image is stored in this browser) and `Export Markdown`.
- **Collection**: `Export Archive` builds one folder per story plus a top-level
  `archive.json`; `Import Archive` accepts `.zip` or `.json`.
- **Import safety**: every story is sanitized (required title/body/object name, bounded
  strings, safe `data:image/*` or `/images/*` URLs only, unsafe ids regenerated).
  Cloud-sync fields (`cloudImageKey`, `cloudImageDataSignature`, `cloudSyncedAt`) and
  expiring remote/presigned URLs are always stripped, because they belong to the exporting
  browser's anonymous `clientId`.
- **Merge rule**: an imported story replaces a local one only when its `updatedAt` is
  strictly newer; otherwise the local version is kept and counted as skipped. Importing
  also clears that story's deletion tombstone.
- Photos that only exist as expiring presigned URLs are **not** re-downloaded into the
  archive; re-upload the photo if you need a portable copy.

## Dependencies Added

| Package | Version | Purpose |
| --- | --- | --- |
| `jszip` | `^3.10.2` | ZIP archive build/read for export & import |
| `idb-keyval` | `^6.3.0` | Tiny IndexedDB wrapper for draft autosave |

## Verification

- `npm test`: **86/86 tests across 11 files** (new: `tests/factConfirmation.test.ts` 11,
  `tests/archiveAndDraft.test.ts` 11), including an end-to-end gate flow with the local
  engine that asserts an excluded detail never reaches the composed card, and a ZIP
  build → read round-trip.
- `npm run lint`: 0 warnings / 0 errors. Root `npm run build` and backend
  `npm run build` (strict `tsc --noEmit` + esbuild) pass.
- Manual browser smoke test against `vite preview` (local simulation mode):
  interview → gate → untick a place → mark an uncertain year certain → compile →
  card shows "Facts confirmed by you", no excluded place in body or places list,
  provenance popover with quote and answer number, transparency panel listing the
  exclusion → export buttons → page reload → resume banner → resume restores the card →
  save → collection shows Export/Import Archive. Browser console: no warnings or errors.
- **Not verified**: real-backend (Bedrock) Stage B with a gate-filtered record — no AWS
  credentials in this environment; and the actual file contents written by the in-browser
  download buttons (covered by the Node ZIP round-trip test instead).
