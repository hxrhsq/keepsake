# Keepsake AWS Deployment Guide

> **Current Status:** AWS infrastructure is **architected, implemented, and ready for deployment** under `backend/`, but has **not** been deployed in this environment because no AWS account credentials are attached. Until deployed, the frontend automatically runs in **Local Simulation Mode** and transparently indicates that mode.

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
  │  Converse API (IAM SigV4)
  ▼
Amazon Bedrock (Claude 3.5 Sonnet or configured foundation model)

Optional Cloud Persistence (EnableCloudPersistence=true):
  ├── Amazon S3 (Private encrypted bucket for uploaded object photographs)
  └── Amazon DynamoDB (On-demand table for saved story cards & metadata)
```

---

## Backend API Contract

All routes live under your API Gateway stage URL (e.g. `https://<api-id>.execute-api.<region>.amazonaws.com/prod`):

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Lightweight health check (`{ "status": "ok" }`, exposes no internal config) |
| `/opening` | `POST` | Generates first-person object greeting (`StructuredConversationResponse`) |
| `/reply` | `POST` | Generates contextual follow-up using full messages + `ConversationMemoryState` |
| `/story/extract` | `POST` | **Stage A**: Extracts strictly traceable `ConfirmedMemoryRecord` from user messages |
| `/story/synthesize` | `POST` | **Stage B**: Composes truthful narrative card strictly from Stage A confirmed facts |

---

## Security & Privacy Controls

1. **Zero Frontend Secrets**: The React app only reads the public `VITE_KEEPSAKE_API_BASE_URL`. No AWS keys, Bedrock tokens, or bearer secrets exist anywhere in frontend code or bundles.
2. **Least-Privilege IAM**: The Lambda role grants only `bedrock:InvokeModel` on the specific configured foundation model ARN.
3. **Request Limits & Validation**:
   - API Gateway throttling (`ThrottlingRateLimit: 10`, `ThrottlingBurstLimit: 20`).
   - Lambda enforces a 64 KB body limit, max 40 messages per conversation, max 2,000 characters per message, and soft per-IP rate limiting.
4. **Privacy-Safe Logging**: Error logs emit only route name and error class—never user memories or conversation transcripts.

---

## Step-by-Step Deployment (AWS SAM)

### Prerequisites
- AWS CLI configured (`aws configure`) with permission to deploy CloudFormation, Lambda, API Gateway, and IAM.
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
    BedrockModelId=anthropic.claude-3-5-sonnet-20241022-v2:0 \
    EnableCloudPersistence=false
```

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

When `VITE_KEEPSAKE_API_BASE_URL` is configured, Keepsake automatically switches to **Real AI Mode**, and seamlessly falls back to **Local Simulation Mode** if the API times out or becomes unreachable.
