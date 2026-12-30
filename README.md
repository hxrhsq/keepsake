# Keepsake

> *Every object has a story. Every story deserves to be remembered.*

**Keepsake** is an English-first, mobile-first AI memory storytelling web application crafted for users in the United States and Europe. Everyday objects speak in the first person, gently inviting their owner into a natural conversation that becomes a truthful, editable editorial story card.

---

## Core Journey

1. **Landing Page** — Warm editorial photography and an immediate invitation to begin.
2. **Choose an Object** — Upload a photograph (with client-side preview & compression), enter any object name manually, or choose from eight curated Western everyday objects (*Old Camera*, *Leather Jacket*, *Vinyl Record*, *Wristwatch*, *Coffee Mug*, *Postcard*, *Childhood Toy*, *Handwritten Letter*).
3. **The Object Speaks & Dynamic Conversation** — Each object speaks in character using its archetype personality (*Old Camera*: curious, observant, adventurous; *Leather Jacket*: confident, slightly witty, nostalgic; *Coffee Mug*: familiar, gentle, conversational; etc.). Conversation memory tracks actual user-answered topics, confirmed vs. uncertain entities, user corrections, and questions already asked—never marking a topic complete merely because the AI asked about it. Answers can be typed or dictated (**Speak** button, browser Web Speech API), and questions can be read aloud for older relatives.
4. **Two-Stage Truthful Story Card & Editor** —
   - **Stage A (Fact Extraction)**: Extracts confirmed people, relationships, locations, events, dates, direct statements, uncertain details, and user corrections—each traceable to the user's own messages.
   - **Fact Confirmation Gate (owner in the loop)**: Before any prose is written, the extracted facts are shown as a checklist with each item's source quote and answer number. Unticking a detail removes it (including its phrase inside verbatim statements), "Mark as certain" promotes an uncertain detail, and the card is composed only after explicit confirmation. Decisions are stored on the story and re-applied on every recompile.
   - **Stage B (Story Synthesis)**: Composes a narrative from the owner-confirmed Stage A facts with deterministic verification against user messages (names including sentence-initial/Unicode names, numbers, places, relationships, emotions, negation reversals, superseded values, uncertain details, and details the owner excluded). The UI labels passed cards as traced to your words and asks you to review—deterministic checks reduce fabrication risk but cannot guarantee it mathematically.
   - **Provenance View**: Every fact used in the card is underlined in the title, introduction and body; clicking a mark shows the owner's own words and which answer it came from. A "Where this card came from" panel lists details used, details kept as uncertain (with a one-click "Actually, this is certain" upgrade) and details deliberately not written (unverified or owner-excluded).
   - **Manual Edit Protection**: Users can edit every field (title, object name, introduction, body, people, places). Once manually edited, Keepsake will never silently overwrite the user's changes without explicit confirmation.
5. **My Keepsakes** — Personal archival collection persisted in browser `localStorage` with graceful storage error handling, full conversation resumption, and archive export/import.

### Owner-in-the-Loop Features

- **Fact confirmation gate** (`src/components/FactConfirmationPage.tsx`, `src/services/factConfirmation.ts`): see exactly what will be written, leave details out, or vouch for uncertain ones before Stage B runs.
- **Provenance highlights & transparency panel** (`src/components/ProvenanceText.tsx`, `src/services/provenance.ts`): every detail links back to the message it came from.
- **Draft auto-recovery** (`src/services/draftStore.ts`): the in-progress interview (object, messages, compiled card, gate decisions) is autosaved to IndexedDB and offered for resume after a refresh or closed tab; the draft is cleared once the story is saved to My Keepsakes.
- **Full archive export/import** (`src/services/archiveExport.ts`): export one story or the whole collection as a `.zip` (`story.json` full record, `story.md` readable text with fact sources, and the photo when stored in this browser) or as Markdown; import `.zip`/`.json` archives back. Imported stories keep newer local versions, and cloud-sync fields from the exporting browser are stripped.

### Voice (Web Speech MVP)

- **Dictate answers** (`src/services/speech.ts`, interview **Speak** button): interim words appear in the answer box, final phrases are appended once and stay editable before sending; the session stops on send, on error, or when you leave the page.
- **Read aloud** (interview toggle + story card **Read aloud**): object questions are spoken once each, and a finished card is read as title → introduction → body → people/places/time period.
- **Privacy first**: Keepsake records and uploads nothing. Recognition runs in the browser vendor's service (Chrome/Edge use Google's), so the first tap shows a plain-language notice and requires consent; there is no telemetry.
- **Graceful degradation**: controls are hidden when the browser lacks the API (recognition is Chromium-only in practice), and every failure shows a short "keep typing" message instead of blocking the interview.

See [`docs/VOICE_MVP.md`](docs/VOICE_MVP.md) for browser support, privacy notes, behaviour details and what was not verified.

See [`docs/NEW_FEATURES.md`](docs/NEW_FEATURES.md) for behavior details, data shapes, and honest limitations.

---

## Dual-Mode AI & AWS Architecture

UI components communicate exclusively with [`ResilientStoryEngine`](src/services/aiEngine.ts):

1. **Real AI Mode (`BackendStoryAdapter`)**: Enabled when `VITE_KEEPSAKE_API_BASE_URL` points to your deployed Amazon API Gateway endpoint. Calls the AWS Lambda + Amazon Bedrock backend (`backend/src/handler.ts`, `backend/src/bedrockAdapter.ts`), validates structured JSON outputs (`src/services/modelValidation.ts`), and enforces anti-fabrication guardrails.
2. **Local Simulation Mode (`ContextualSimulatedEngine`)**: Active automatically when no backend URL is configured, and serves as a seamless fallback on network failure, timeout, or invalid model responses—displaying a calm in-character notice and an unobtrusive mode indicator (`Local simulation` / `Local simulation (fallback)` / `AI mode`).

### Security Principles
- **Zero frontend secrets**: No API keys, bearer tokens, or AWS credentials are read from `VITE_*` variables or bundled into client code.
- **IAM-based backend**: AWS Lambda invokes Amazon Bedrock via its least-privilege execution IAM role (`backend/template.yaml`).
- **Request validation & privacy**: Backend enforces payload size limits (64 KB) and consistent message bounds (max 30 messages × 1,500 characters; `/reply` requires a trailing user message). Outbound client requests automatically fit long conversations into that window, and never log user conversation bodies.
- **Strict CORS & loopback dev API**: `AllowedOrigin` must be an explicit domain (no `*` default); Lambda rejects unapproved browser origins before invoking Bedrock. Local debug API binds to `127.0.0.1` only. CORS does not stop non-browser bots—see [`docs/AWS_DEPLOYMENT.md`](docs/AWS_DEPLOYMENT.md) for JWT authorizer / WAF / budget alarm recommendations before public launch.

For full AWS API Gateway + Lambda + Bedrock deployment instructions (and optional S3/DynamoDB persistence), see [`docs/AWS_DEPLOYMENT.md`](docs/AWS_DEPLOYMENT.md).

### Audit Hardening & Data Protection Notes
- **Audit fix records**: [`docs/P0_AUDIT_FIXES.md`](docs/P0_AUDIT_FIXES.md) (truthfulness guardrails, CORS/rate limiter, correction & memory-state handling) and [`docs/P1_AUDIT_FIXES.md`](docs/P1_AUDIT_FIXES.md) (Bedrock cross-region IAM, bundled AWS SDK & S3 presign checksums, request/timeout/retry budgets, CloudFormation Retain/PITR/TTL, S3 orphan cleanup, and resilient cloud-sync merging).
- **Optional cloud backup scope**: When `EnableCloudPersistence=true`, stories in browser `localStorage` are mirrored to DynamoDB/S3 keyed by an anonymous browser `clientId`. Sync distinguishes transient network/server errors (retried with bounded backoff, never disabling sync for the session) from a disabled endpoint (503), uses local deletion tombstones to prevent deleted stories from resurrecting on reload, and shows honest sync status in the UI. This is **same-browser cloud backup**, not multi-device sync—`clientId` is not authentication, and backend conditional-write locking is still future work.

---

## Project Structure

```text
keepsake/
├── backend/
│   ├── scripts/
│   │   ├── bedrock-eval.ts      # 3-scenario real-Bedrock quality & truthfulness evaluator
│   │   └── local-api.ts         # Local HTTP server wrapping Lambda handler for live testing
│   ├── src/
│   │   ├── bedrockAdapter.ts    # Server-side Amazon Bedrock Converse adapter + Stage B retry
│   │   ├── handler.ts           # AWS Lambda HTTP API handler (AI + optional S3/DynamoDB routes)
│   │   ├── storage.ts           # Optional DynamoDB story store & S3 presigned photo store
│   │   └── validation.ts        # Strict request validation, MIME/size bounds & rate safety
│   ├── package.json
│   └── template.yaml            # AWS SAM template (API Gateway, Lambda, IAM, optional S3/DDB)
├── docs/
│   ├── AWS_DEPLOYMENT.md        # Step-by-step AWS deployment, Bedrock eval & API contract guide
│   ├── EVALUATION.md            # Local offline evaluation: metrics, datasets, thresholds & findings
│   ├── NEW_FEATURES.md          # Fact confirmation gate, provenance view, draft recovery & archive export/import
│   ├── P0_AUDIT_FIXES.md        # P0 audit fixes & breaking changes
│   ├── P1_AUDIT_FIXES.md        # P1 audit fixes, deploy notes & remaining limits
│   └── VOICE_MVP.md             # Web Speech dictation & read-aloud: support, privacy, limits
├── evals/
│   ├── datasets/
│   │   ├── goldCases.ts         # 11 hand-labelled conversations for the local pipeline
│   │   └── verifierProbes.ts    # 10 injected violations + 3 negative controls for the verifier
│   ├── localEval.ts             # Deterministic runner: extraction, gate, synthesis, provenance, probes
│   ├── localEval.eval.ts        # `npm run eval` entry point; writes evals/reports/ (git-ignored)
│   ├── metrics.ts               # Pure scoring, grounding and matching helpers
│   ├── report.ts                # Aggregation, findings, JSON & Markdown rendering
│   └── thresholds.ts            # Regression gates (`min`) and goals (`target`) per metric
├── public/
│   └── images/objects/          # Editorial still-life photography
├── src/
│   ├── components/              # Landing, ChooseObject, Conversation, FactConfirmation, StoryCard, Collection, Header
│   ├── data/sampleObjects.ts    # Curated sample objects & archetype inference
│   ├── services/
│   │   ├── aiEngine.ts          # Secret-free BackendStoryAdapter & ResilientStoryEngine
│   │   ├── archiveExport.ts     # ZIP/JSON/Markdown archive export & sanitized import
│   │   ├── cloudSync.ts         # Optional S3/DynamoDB background sync (localStorage stays primary)
│   │   ├── contextualSimulator.ts # Local fallback engine & meaning-preserving prose weaver
│   │   ├── draftStore.ts        # IndexedDB autosave/resume of an in-progress interview
│   │   ├── evidence.ts          # Deterministic evidence matching, stemming & hedge detection
│   │   ├── factConfirmation.ts  # Fact gate items, owner decisions & record filtering
│   │   ├── memoryExtractor.ts   # ConversationMemoryState & Stage A confirmed memory extraction
│   │   ├── modelValidation.ts   # JSON parser, fact-evidence verification & anti-fabrication guardrails
│   │   ├── promptArchitecture.ts# Structured character, Stage A & Stage B system prompts
│   │   ├── provenance.ts        # Fact-to-source mapping & text segmentation for highlights
│   │   ├── speech.ts            # Web Speech dictation, read-aloud & voice consent
│   │   ├── storage.ts           # localStorage persistence with graceful error reporting
│   │   └── storyVerifier.ts     # Stage B story-body verification against confirmed evidence
│   ├── types/keepsake.ts        # Core domain models & interfaces
│   └── utils/imageUpload.ts     # Client-side photo upload preview & compression
├── tests/
│   ├── fixtures/
│   │   └── conversationScenarios.ts # 3 reference scenarios (camera, wristwatch, coffee mug)
│   ├── archiveAndDraft.test.ts  # Archive export/import round-trips & draft validation
│   ├── cloudStorage.test.ts     # S3/DynamoDB routes, CloudStorySync & Stage B corrective retry
│   ├── factConfirmation.test.ts # Fact gate, owner exclusions, provenance & end-to-end gate flow
│   ├── p0SecurityAndGuardrails.test.ts # P0 CORS, rate-limit bounds & guardrail regression tests
│   ├── p1Reliability.test.ts    # P1 IAM/template, presign, limits/budgets & cloud sync reliability tests
│   ├── conversation.test.ts     # Context continuity, non-repetition, fallback & guardrails
│   ├── evidenceVerification.test.ts # P0 fact-evidence & story-body verification tests
│   ├── extractorTruthfulnessFixes.test.ts # Unicode names, declines-are-not-facts & superseded uncertain details
│   ├── evalMetrics.test.ts      # Evaluation metric helpers, dataset sanity & threshold wiring
│   ├── scenarios.test.ts        # P1 three-scenario end-to-end local verification
│   ├── securityAndBackend.test.ts # Zero frontend secrets, payload validation & Lambda tests
│   ├── storyGeneration.test.ts  # Truthfulness, corrections, uncertainty, edit preservation
│   └── voiceMvp.test.ts         # Web Speech support, transcripts, read-aloud & consent
├── tsconfig.eval.json           # Type-check config for src + evals
├── vitest.eval.config.ts        # Vitest config used by `npm run eval`
├── .env.example
└── README.md
```

---

## Installation, Running & Testing

```bash
npm install       # Installs app dependencies, including jszip (archive export) and idb-keyval (draft recovery)
npm run dev       # Start local development server (default: Local Simulation Mode)
npm test          # Run Vitest unit & integration test suite
npm run eval      # Run the local evaluation (deterministic, offline) and write evals/reports/
npm run eval:types # Type-check src + evals
npm run lint      # Run Oxlint static checks
npm run build     # Type-check with TypeScript and build production bundle
```

The local evaluation is offline and collects nothing: it writes a JSON and a
Markdown report to `evals/reports/` (git-ignored) and fails on a regression
against `evals/thresholds.ts`. See `docs/EVALUATION.md`.

To connect a deployed AWS backend locally, copy `.env.example` to `.env.local` and set `VITE_KEEPSAKE_API_BASE_URL`.
