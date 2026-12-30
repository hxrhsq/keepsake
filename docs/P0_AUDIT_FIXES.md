# P0 Audit Fixes (Branch `fix/p0-audit`)

This branch addresses the three P0 issue groups from the project audit (baseline: commit `f0bc98b`).

## What Changed

### P0-1 · Truthfulness Guardrails & Honest Copy
- **Title & sentence-initial proper nouns**: `storyVerifier.ts` now checks possessive and preposition-followed names in titles (e.g. `"Margaret's Old Camera"`, `"A Gift from Sarah"`) and checks sentence-initial words in prose (with an allowlist of grammatical/narrative openers so local stories are not falsely flagged).
- **Unicode proper names**: normalization uses NFD accent stripping and Unicode letter classes (`\p{L}`), so names like `José` and `McDonald` are matched correctly rather than stripped or broken.
- **Negation handling**:
  - Stage A fact validation (`verifyTraceableFacts`) rejects values locally negated in their source clause (`isValueLocallyNegated` handles contractions like `didn't` and distinguishes `"Seattle not Portland"` from `"never gave me"`).
  - Stage B verification flags affirmative story sentences that reverse a negated source clause signature (`kind: 'negated_fact_reversed'`).
- **Hedge scoping**: hedges are checked on local clauses mentioning the fact (`splitEvidenceSegments`), not the entire sentence or a broad model-supplied excerpt. A hedge about the year (`"I don't remember the year, but my sister gave it to me in Dublin."`) no longer demotes `my sister` or `Dublin`.
- **Spelled-out numbers**: words such as `seven`, `twenty` are checked against the corpus and match digit equivalents (`7`, `20`).
- **Conversation guard**: `containsFabricatedObjectMemoryClaim` now checks sentence-initial names, Unicode names, and spelled-out numbers.
- **Honest UI copy**: removed `"Confirmed by you · No invented details"` and landing-page `"never fabricated"` claims. Stamps, grounding notes, and copied footers now state that automated checks traced details to user messages and prompt personal review. `README.md` documents that deterministic checks reduce risk rather than proving truth.

### P0-2 · CORS, Public Proxy Exposure & Rate Limiter Memory
- **SAM `AllowedOrigin`**: removed `Default: '*'`; added `AllowedPattern: '^https?://[^*,]+$'` and `MinLength: 9`. CloudFormation now requires an explicit single HTTP(S) origin on deploy.
- **Handler CORS enforcement**: `backend/src/handler.ts` reads request `Origin` headers, rejects unapproved browser origins with `403` (and rejects their `OPTIONS` preflights) **before** calling Bedrock, echoes exact allowed origins with `Vary: Origin`, and never emits `Access-Control-Allow-Origin: *` (even if `ALLOWED_ORIGIN=*` is manually set).
- **Bounded rate limiter**: the in-memory per-IP bucket Map sweeps expired keys and hard-caps tracked IPs at 10,000. `429` responses include `Retry-After: 60`. (Still per warm container; see remaining limits below.)
- **Local dev server**: `backend/scripts/local-api.ts` binds to `127.0.0.1` only, forwards HTTP headers into the handler event, and defaults `ALLOWED_ORIGIN` to local Vite origins.
- **Base64 bodies**: handles API Gateway `isBase64Encoded` request bodies before JSON validation.

### P0-3 · Corrections, Hedge Contamination & Client `memoryState` Trust
- **Cue-less corrections**: `extractCorrectionsFromMessage` recognizes sentence-initial `"It was Seattle, not Portland."` / `"Seattle, not Portland."` without requiring words like `"actually"` or `"sorry"`.
- **Full supersession**: `removeSupersededFact` now also clears `confirmedEvents`; `detail` corrections are written to `confirmedEvents`; `extractEventsFromText` results respect same-message supersession.
- **Clause-scoped local uncertainty**: local `splitIntoClauses` splits on contrast connectors (`", but "`) so uncertainty about one clause doesn't pollute the next.
- **Model-omitted corrections**: `validateConfirmedMemoryRecord` merges deterministic local corrections extracted from the user's actual messages so remote Stage A omissions cannot leave stale values confirmed.
- **Server-side `memoryState` rebuild**: `/reply` ignores client-supplied `memoryState` and rebuilds `ConversationMemoryState` on the server from validated messages (`bedrockAdapter.ts`). Frontend `/reply` no longer sends `memoryState`, and prompt builder nested accesses use safe optional chaining.

## Breaking Changes / Deploy Notes

1. `sam deploy` **must** pass `AllowedOrigin=<exact-https-origin>` in `--parameter-overrides`. Deployments using `AllowedOrigin='*'` now fail CloudFormation parameter validation.
2. Requests with no `Origin` header (curl, server-to-server) are still allowed (subject to throttling). **CORS does not block non-browser bots.** Before exposing the API to real public traffic, add a non-browser control as described in `docs/AWS_DEPLOYMENT.md` (Cognito/OIDC JWT Authorizer on HTTP API, or CloudFront + WAF, plus AWS Budgets alerts).
3. `BedrockStoryModelAdapter.generateReply` no longer accepts/uses `memoryState` (it recomputes state internally); `validateReplyRequest` drops `body.memoryState`.

## Verification

- Root `npm test`: **49/49 tests passing across 8 files** (33 pre-existing + 7 original failing P0 regression probes now passing + 9 new security/guardrail tests).
- Root `npm run lint`: 0 warnings, 0 errors.
- Root `npm run build` and backend `npm run typecheck` / `npm run build`: pass.
- Live smoke test of `local-api.ts`: listener bound to `127.0.0.1` only; `/health` 200; disallowed-origin POST 403; disallowed preflight 403; allowed local preflight 204 with exact ACAO echo.

## Not Included (P1 / P2, intentionally out of scope)

Cross-region Bedrock IAM destination regions, S3 `DeletionPolicy: Retain` and orphan cleanup, IndexedDB draft persistence, 64 KB vs 40×2000 char limit alignment, 15s vs 25s timeout mismatch, and cloud-sync conflict/tombstone handling remain for the P1 pass.
