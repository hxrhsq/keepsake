# Keepsake AWS Deployment Guide

> **Current Status:** AWS infrastructure (Lambda + API Gateway + Bedrock + optional S3 & DynamoDB) is **implemented and unit-tested with mocks**, but has **not** been deployed or run against live AWS Bedrock in this environment because no AWS account credentials are attached. Until deployed, the frontend automatically runs in **Local Simulation Mode** and transparently indicates that mode.

---

## Architecture Overview

```text
React + TypeScript (Vite Frontend)
  │  HTTPS POST (No API keys or AWS credentials in browser)
  ▼
Amazon API Gateway (HTTP API, CORS + Rate Throttling)
  │
  ▼
AWS Lambda (Node.js 22, IAM Execution Role, Request Validation, Zero PII Logging)
  │  Converse API (IAM SigV4) + Stage A/B Evidence Verification
  ▼
Amazon Bedrock (Claude 3.5 Sonnet or configured inference profile)

Optional Cloud Persistence (EnableCloudPersistence=true):
  ├── Amazon S3 (Private encrypted bucket + presigned PUT/GET URLs for custom object photos)
  └── Amazon DynamoDB (On-demand table, PK: clientId, SK: storyId)
```

---

## Backend API Contract

All routes live under your API Gateway stage URL (e.g. `https://<api-id>.execute-api.<region>.amazonaws.com/prod`):

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Lightweight health check (`{ "status": "ok" }`, exposes no internal config) |
| `/opening` | `POST` | Generates first-person object greeting (`StructuredConversationResponse`) |
| `/reply` | `POST` | Generates contextual follow-up from validated messages (`ConversationMemoryState` is recomputed on the server; client-supplied `memoryState` is ignored; last message must be `sender: "person"`) |
| `/story/extract` | `POST` | **Stage A**: Extracts strictly traceable `ConfirmedMemoryRecord` verified against user messages (budget-gated JSON corrective retry, ≥ 6s remaining) |
| `/story/synthesize` | `POST` | **Stage B**: Composes truthful narrative card verified against Stage A evidence (budget-gated corrective retry, ≥ 8s remaining) |
| `/photos/upload-url` | `POST` | Optional (503 when disabled): Returns a 5-minute presigned S3 PUT URL for JPEG/PNG/WebP photos (max 2 MB; `WHEN_REQUIRED` checksums keep only ContentLength signed, not CRC32) |
| `/stories/save` | `POST` | Optional (503 when disabled): Persists a story to DynamoDB with `expiresAt` TTL (rejects inline `data:` image URLs) and deletes any replaced old S3 photo after a successful write |
| `/stories/list` | `POST` | Optional (503 when disabled): Lists saved stories for `clientId` (paginated with `ExclusiveStartKey`, up to 50 pages) with fresh 1-hour presigned GET photo URLs |
| `/stories/delete` | `POST` | Optional (503 when disabled): Deletes a saved story from DynamoDB and deletes its S3 photo (uses stored `cloudImageKey`, or validated body `cloudImageKey` as fallback); S3 cleanup failures are logged and do not block |

> **Important note on `clientId`:** When `EnableCloudPersistence=true`, the browser generates an anonymous `keepsake.client_id.v1` identifier to scope stories per browser without adding user accounts or login screens. This is **not authentication**—anyone with the identifier could access those records. Add Cognito/OIDC before multi-device private accounts.

---

## Security & Privacy Controls

1. **Zero Frontend Secrets**: The React app only reads the public `VITE_KEEPSAKE_API_BASE_URL`. No AWS keys, Bedrock tokens, or bearer secrets exist anywhere in frontend code or bundles.
2. **Least-Privilege IAM & Model Alignment**: The Lambda role grants `bedrock:InvokeModel` on cross-region destination foundation models (`arn:aws:bedrock:*::foundation-model/${BedrockFoundationModelId}`), the inference profile (either `!Ref BedrockModelId` for a full ARN or an `inference-profile/${BedrockModelId}` ARN), and the matching regional foundation model. `BedrockModelId` defaults to `us.anthropic.claude-3-5-sonnet-20241022-v2:0` (cross-region inference profile) and accepts either a short profile ID or a full `arn:...` inference-profile ARN. When `EnableCloudPersistence=true`, IAM additionally grants `dynamodb:PutItem/GetItem/Query/DeleteItem` and `s3:PutObject/GetObject/DeleteObject` under `photos/*`.
3. **Strict CORS Origin Allowlist (No Wildcard)**:
   - `AllowedOrigin` has **no default** and CloudFormation rejects `'*'` and comma-separated values via `AllowedPattern`.
   - Lambda checks the incoming `Origin` header before invoking Bedrock: disallowed browser origins get `403` without `Access-Control-Allow-Origin`; preflight `OPTIONS` from disallowed origins is rejected; allowed origins receive an exact `Access-Control-Allow-Origin: <origin>` echo plus `Vary: Origin`—never `*`. Even if `ALLOWED_ORIGIN=*` is manually set in Lambda env vars, the handler never emits `*`.
4. **Request Limits & Bounded Rate Limiting**:
   - API Gateway throttling (`ThrottlingRateLimit: 10`, `ThrottlingBurstLimit: 20`).
   - Lambda enforces a 64 KB body limit, max **30 messages** per conversation, max **1,500 characters** per message, a trailing `person` message requirement on `/reply`, and strict photo MIME/size bounds (2 MB). The frontend `fitMessagesForBackend` slides a 30-message / 1,500-char window so long chats stay within bounds automatically.
   - Per-IP in-memory buckets (30 requests/minute per warm instance, `429` with `Retry-After: 60`) now sweep expired keys and are hard-capped at 10,000 tracked IPs so long-lived containers cannot leak memory.
5. **Local Debug Server Isolation**: `npm run dev:api` binds only to `127.0.0.1` (not LAN interfaces) and defaults `ALLOWED_ORIGIN` to `http://localhost:5173,http://127.0.0.1:5173`, protecting local Bedrock credentials from LAN neighbors and cross-site browser calls from untrusted websites.
6. **Server-Side Memory State Rebuild**: `/reply` rebuilds `ConversationMemoryState` on the server from validated messages rather than trusting client JSON in the system prompt.
7. **Privacy-Safe Logging**: Error logs emit only route name and error class—never user memories or conversation transcripts.

> **What CORS does NOT stop:** CORS blocks cross-origin abuse from *browsers* on untrusted websites, but non-browser scripts (`curl`, bots) can ignore CORS and omit `Origin`. Before pointing real public traffic at a deployed stack, add at least one non-browser control:
> - **Native JWT auth on HTTP API** (Amazon Cognito User Pool or any OIDC issuer configured as an API Gateway HTTP API JWT Authorizer; clients then send `Authorization: Bearer <token>`), **and/or**
> - **CloudFront + AWS WAF** in front of the HTTP API with a per-IP rate-based rule (note: API Gateway *HTTP* APIs do not attach AWS WAF directly—put CloudFront in front; direct WAF attachment is for REST APIs), **and**
> - **AWS Budgets + Bedrock cost/token alarms** as a hard financial circuit breaker. Example budget notification setup via AWS Budgets CLI (`aws budgets create-budget ...`) with an SNS topic that emails you at 50%/80% of your monthly Bedrock budget.

---

## Real Bedrock Local Evaluation & Live UI Testing (Before Deploying)

Once you have AWS credentials with `bedrock:InvokeModel` permission in your shell (via `aws configure`, AWS SSO, or temporary env vars):

### 1. Run the 3-Scenario Automated Bedrock Evaluation

> **Inference profile note:** In `us-east-1` and other US regions, Claude 3.5 Sonnet v2 on-demand invocation typically requires the cross-region inference profile ID `us.anthropic.claude-3-5-sonnet-20241022-v2:0` rather than the bare foundation model ID.

```bash
cd backend
npm install
AWS_REGION=us-east-1 \
BEDROCK_MODEL_ID=us.anthropic.claude-3-5-sonnet-20241022-v2:0 \
npm run eval:bedrock
```

This runs the three reference scenarios (`tests/fixtures/conversationScenarios.ts`) through the real `BedrockStoryModelAdapter` and writes a full transcript and verification report to `docs/bedrock-eval-report.md`.

### 2. Run the Full App Locally Against Real Bedrock

```bash
# Terminal 1 — Local API wrapping the Lambda handler (loopback 127.0.0.1 only; uses your shell's AWS credentials)
cd backend
AWS_REGION=us-east-1 BEDROCK_MODEL_ID=us.anthropic.claude-3-5-sonnet-20241022-v2:0 npm run dev:api

# Terminal 2 — Frontend on localhost:5173 pointed at the loopback API (no secrets in browser)
VITE_KEEPSAKE_API_BASE_URL=http://127.0.0.1:8787 npm run dev
```

---

## Step-by-Step Deployment (AWS SAM)

### Prerequisites
- AWS CLI configured (`aws configure`) with permission to deploy CloudFormation, Lambda, API Gateway, IAM (and S3/DynamoDB if enabling cloud persistence).
- AWS SAM CLI installed (`sam --version`).
- Model access enabled in **Amazon Bedrock** in your target region (e.g., `us-east-1`). Anthropic models require a one-time use-case form in the Bedrock console (or `aws bedrock put-use-case-for-model-access`) on first activation. Also verify model lifecycle/EOL status in your region; if migrating off Claude 3.5 Sonnet v2, pass matching `BedrockModelId` and `BedrockFoundationModelId`.

### 1. Build the Backend

```bash
cd backend
npm install
npm run build
```

This runs strict TypeScript type-checking (`tsc -p tsconfig.json --noEmit`) and bundles `src/handler.ts` **together with the pinned AWS SDK v3 dependencies** into a self-contained `dist/handler.mjs` (~860 KB minified, with `createRequire` banner for CJS internals), matching `CodeUri: ./dist` and `Handler: handler.handler` in `template.yaml`. The Lambda runtime's preinstalled AWS SDK version no longer affects production behavior. (Rebuild before every deploy that follows dependency upgrades.)

### 2. Deploy with AWS SAM

```bash
sam deploy \
  --template-file template.yaml \
  --stack-name keepsake-backend \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --parameter-overrides \
    AllowedOrigin=https://your-keepsake-domain.com \
    BedrockModelId=us.anthropic.claude-3-5-sonnet-20241022-v2:0 \
    BedrockFoundationModelId=anthropic.claude-3-5-sonnet-20241022-v2:0 \
    EnableCloudPersistence=true
```

`AllowedOrigin` is mandatory and must be a single exact HTTP(S) origin (never `*`). Pass the exact domain where your built frontend will be served (for Vite local dev against a deployed API, deploy with `AllowedOrigin=http://localhost:5173` for testing, then redeploy with the production domain). Set `EnableCloudPersistence=false` if you only want Bedrock AI endpoints and browser `localStorage`.

`BedrockFoundationModelId` has a default matching the default Claude 3.5 Sonnet v2 family and only needs to be overridden if you switch `BedrockModelId` to another model family (e.g., a newer Sonnet or Nova model). `BedrockModelId` accepts a cross-region profile ID (`us.anthropic...`), a full inference-profile ARN (`arn:aws:bedrock:...:inference-profile/...`), or a bare regional foundation-model ID.

### Data Protection & Retention Behavior (Cloud Persistence)

- **`DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`** are set on both `KeepsakePhotosBucket` (S3) and `KeepsakeStoriesTable` (DynamoDB). Running `sam delete` **will not delete** the bucket or table—`aws s3 rb s3://<bucket> --force` and `aws dynamodb delete-table --table-name <table>` must be run manually when you intentionally decommission them.
- **DynamoDB TTL**: The table enables TTL on `expiresAt`. New writes store an expiry timestamp **180 days** after save by default (configurable in code via `retentionDays` option or `STORY_RETENTION_DAYS` Lambda env var, valid range 7–3650 days). Pre-existing items without `expiresAt` are never expired until re-saved. DynamoDB TTL deletions run asynchronously.
- **Point-in-Time Recovery (PITR)**: Enabled on the stories table for accidental-write recovery; note that AWS bills continuous backup storage separately.
- **S3 hygiene**: Incomplete multipart uploads are aborted after 7 days, and the API deletes replaced/deleted story photos from S3 after DynamoDB succeeds.
- **Timeout budget**: Lambda `Timeout` is 25s (API Gateway HTTP API max 30s). Handler model calls receive an `AbortController` tied to `getRemainingTimeInMillis() - 2000` so Lambda can return `504` cleanly before being hard-killed; Stage A / Stage B corrective retries only run when at least 6s / 8s of Lambda budget remains. Frontend timeouts are 26s for opening/reply and 28s for extract/synthesize.

### 3. Connect the Frontend

Copy the `KeepsakeApiBaseUrl` output from CloudFormation into `.env.local` in the project root:

```bash
VITE_KEEPSAKE_API_BASE_URL=https://xxxxxxxxxx.execute-api.us-east-1.amazonaws.com/prod
```

Rebuild or restart the frontend:

```bash
npm run dev
# or
npm run build
```

When `VITE_KEEPSAKE_API_BASE_URL` is configured, Keepsake automatically switches to **Real AI Mode**, syncs saved stories when cloud persistence is enabled, and seamlessly falls back to **Local Simulation Mode** if the API times out or becomes unreachable.
