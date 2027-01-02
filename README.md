# Keepsake

> *Every object has a story. Every story deserves to be remembered.*

**Keepsake** is an English-first, mobile-first AI memory storytelling web application crafted for users in the United States and Europe. Everyday objects speak in the first person, gently inviting their owner into a natural conversation that becomes a truthful, editable editorial story card.

---

## Core Journey

1. **Landing Page** — Warm editorial photography and an immediate invitation to begin.
2. **Choose an Object** — Upload a photograph (with client-side preview & compression), enter any object name manually, or choose from eight curated Western everyday objects (*Old Camera*, *Leather Jacket*, *Vinyl Record*, *Wristwatch*, *Coffee Mug*, *Postcard*, *Childhood Toy*, *Handwritten Letter*).
3. **The Object Speaks & Dynamic Conversation** — Each object speaks in character using its archetype personality (*Old Camera*: curious, observant, adventurous; *Leather Jacket*: confident, slightly witty, nostalgic; *Coffee Mug*: familiar, gentle, conversational; etc.). Conversation memory tracks actual user-answered topics, confirmed vs. uncertain entities, user corrections, and questions already asked—never marking a topic complete merely because the AI asked about it.
4. **Two-Stage Truthful Story Card & Editor** —
   - **Stage A (Fact Extraction)**: Extracts confirmed people, relationships, locations, events, dates, direct statements, uncertain details, and user corrections—each traceable to the user's own messages.
   - **Stage B (Story Synthesis)**: Composes a readable narrative strictly from Stage A confirmed facts without inventing names, dates, places, or emotions, preserving quoted dialogue and generic expressions.
   - **Manual Edit Protection**: Users can edit every field (title, object name, introduction, body, people, places). Once manually edited, Keepsake will never silently overwrite the user's changes without explicit confirmation.
5. **My Keepsakes** — Personal archival collection persisted in browser `localStorage` with graceful storage error handling and full conversation resumption.
6. **Family Archive** (optional, needs an account) — Keep a story across devices and invite relatives to add their own memory of the same object. Each person's words stay verbatim under their own name; when memories differ, both are shown side by side. Built with AWS Amplify Gen 3 sign-in, Postgres and the Data API. See [`docs/FAMILY_ARCHIVE.md`](docs/FAMILY_ARCHIVE.md).

---

## Dual-Mode AI & AWS Architecture

UI components communicate exclusively with [`ResilientStoryEngine`](src/services/aiEngine.ts):

1. **Real AI Mode (`BackendStoryAdapter`)**: Enabled when `VITE_KEEPSAKE_API_BASE_URL` points to your deployed Amazon API Gateway endpoint. Calls the AWS Lambda backend (`backend/src/handler.ts`, `backend/src/bedrockAdapter.ts`), which uses either Alibaba Cloud Qwen or Amazon Bedrock as set by `MODEL_PROVIDER`, validates structured JSON outputs (`src/services/modelValidation.ts`), and enforces anti-fabrication guardrails.
2. **Local Simulation Mode (`ContextualSimulatedEngine`)**: Active automatically when no backend URL is configured, and serves as a seamless fallback on network failure, timeout, or invalid model responses—displaying a calm in-character notice and an unobtrusive mode indicator (`Local simulation` / `Local simulation (fallback)` / `AI mode`).

### Security Principles
- **Zero frontend secrets**: No API keys, bearer tokens, or AWS credentials are read from `VITE_*` variables or bundled into client code.
- **Server-side model access**: AWS Lambda calls Qwen with an API key supplied at deploy time, or Amazon Bedrock through its least-privilege IAM execution role (`backend/template.yaml`).
- **Request validation & privacy**: Backend enforces payload size limits (64 KB), message count/length bounds, and never logs user conversation bodies.

For full AWS API Gateway + Lambda deployment instructions with Qwen or Bedrock (and optional S3/DynamoDB persistence), see [`docs/AWS_DEPLOYMENT.md`](docs/AWS_DEPLOYMENT.md).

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
│   └── AWS_DEPLOYMENT.md        # Step-by-step AWS deployment, Bedrock eval & API contract guide
├── public/
│   └── images/objects/          # Editorial still-life photography
├── src/
│   ├── components/              # Landing, ChooseObject, Conversation, StoryCard, Collection, Header
│   ├── data/sampleObjects.ts    # Curated sample objects & archetype inference
│   ├── services/
│   │   ├── aiEngine.ts          # Secret-free BackendStoryAdapter & ResilientStoryEngine
│   │   ├── cloudSync.ts         # Optional S3/DynamoDB background sync (localStorage stays primary)
│   │   ├── contextualSimulator.ts # Local fallback engine & meaning-preserving prose weaver
│   │   ├── evidence.ts          # Deterministic evidence matching, stemming & hedge detection
│   │   ├── memoryExtractor.ts   # ConversationMemoryState & Stage A confirmed memory extraction
│   │   ├── modelValidation.ts   # JSON parser, fact-evidence verification & anti-fabrication guardrails
│   │   ├── promptArchitecture.ts# Structured character, Stage A & Stage B system prompts
│   │   ├── storage.ts           # localStorage persistence with graceful error reporting
│   │   └── storyVerifier.ts     # Stage B story-body verification against confirmed evidence
│   ├── types/keepsake.ts        # Core domain models & interfaces
│   └── utils/imageUpload.ts     # Client-side photo upload preview & compression
├── tests/
│   ├── fixtures/
│   │   └── conversationScenarios.ts # 3 reference scenarios (camera, wristwatch, coffee mug)
│   ├── bedrockIamPolicy.test.ts # Bedrock permissions resolved from backend/template.yaml
│   ├── cloudStorage.test.ts     # S3/DynamoDB routes, CloudStorySync & Stage B corrective retry
│   ├── conversation.test.ts     # Context continuity, non-repetition, fallback & guardrails
│   ├── evidenceVerification.test.ts # P0 fact-evidence & story-body verification tests
│   ├── exampleStory.test.ts     # Example card lines traced to its sample conversation
│   ├── scenarios.test.ts        # P1 three-scenario end-to-end local verification
│   ├── securityAndBackend.test.ts # Zero frontend secrets, payload validation & Lambda tests
│   └── storyGeneration.test.ts  # Truthfulness, corrections, uncertainty, edit preservation
├── .env.example
└── README.md
```

---

## Installation, Running & Testing

```bash
npm install
npm run dev       # Start local development server (default: Local Simulation Mode)
npm test          # Run Vitest unit & integration test suite
npm run lint      # Run Oxlint static checks
npm run build     # Type-check with TypeScript and build production bundle
```

To connect a deployed AWS backend locally, copy `.env.example` to `.env.local` and set `VITE_KEEPSAKE_API_BASE_URL`.
