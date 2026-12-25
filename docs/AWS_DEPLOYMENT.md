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
| `/reply` | `POST` | Generates contextual follow-up using full messages + `ConversationMemoryState` |
| `/story/extract` | `POST` | **Stage A**: Extracts strictly traceable `ConfirmedMemoryRecord` verified against user messages |
| `/story/synthesize` | `POST` | **Stage B**: Composes truthful narrative card verified against Stage A evidence (with one corrective retry) |
| `/photos/upload-url` | `POST` | Optional (503 when disabled): Returns a 5-minute presigned S3 PUT URL for JPEG/PNG/WebP photos (max 2 MB) |
| `/stories/save` | `POST` | Optional (503 when disabled): Persists a story to DynamoDB (rejects inline `data:` image URLs) |
| `/stories/list` | `POST` | Optional (503 when disabled): Lists saved stories for `clientId` with fresh 1-hour presigned GET photo URLs |
| `/stories/delete` | `POST` | Optional (503 when disabled): Deletes a saved story from DynamoDB |

> **Important note on `clientId`:** When `EnableCloudPersistence=true`, the browser generates an anonymous `keepsake.client_id.v1` identifier to scope stories per browser without adding user accounts or login screens. This is **not authentication**—anyone with the identifier could access those records. Add Cognito/OIDC before multi-device private accounts.

---

## Security & Privacy Controls

1. **Zero Frontend Secrets**: The React app only reads the public `VITE_KEEPSAKE_API_BASE_URL`. No AWS keys, Bedrock tokens, or bearer secrets exist anywhere in frontend code or bundles.
2. **Least-Privilege IAM**: The Lambda role grants `bedrock:InvokeModel` (supporting both foundation models and cross-region inference profiles), and adds `dynamodb:PutItem/Query/DeleteItem` + `s3:PutObject/GetObject` under `photos/*` only when `EnableCloudPersistence=true`.
3. **Request Limits & Validation**:
   - API Gateway throttling (`ThrottlingRateLimit: 10`, `ThrottlingBurstLimit: 20`).
   - Lambda enforces a 64 KB body limit, max 40 messages per conversation, max 2,000 characters per message, strict photo MIME/size bounds (2 MB), and soft per-IP rate limiting.
4. **Privacy-Safe Logging**: Error logs emit only route name and error class—never user memories or conversation transcripts.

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
# Terminal 1 — Local API wrapping the Lambda handler (uses your shell's AWS credentials)
cd backend
AWS_REGION=us-east-1 BEDROCK_MODEL_ID=us.anthropic.claude-3-5-sonnet-20241022-v2:0 npm run dev:api

# Terminal 2 — Frontend pointed at the local API (no secrets in browser)
VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev
```

---

## Step-by-Step Deployment (AWS SAM)

### Prerequisites
- AWS CLI configured (`aws configure`) with permission to deploy CloudFormation, Lambda, API Gateway, IAM (and S3/DynamoDB if enabling cloud persistence).
- AWS SAM CLI installed (`sam --version`).
- Model access enabled in **Amazon Bedrock** in your target region (e.g., `us-east-1`).

### 1. Build the Backend

```bash
cd backend
npm install
npm run build
```

This runs strict TypeScript type-checking (`tsc -p tsconfig.json --noEmit`) and bundles `src/handler.ts` into `dist/handler.mjs`, matching `CodeUri: ./dist` and `Handler: handler.handler` in `template.yaml`.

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
    EnableCloudPersistence=true
```

Set `EnableCloudPersistence=false` if you only want Bedrock AI endpoints and browser `localStorage`.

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
