# Keepsake AWS Deployment Guide

> **Current Status:** The backend is **deployed but not yet reliable**. On 2027-01-02, `GET /health` returned `200`, but in a 7-call test of the production backend 3 calls returned `200` and 4 returned `502`, on `/reply` and `/story/synthesize`. Reliability work is under way. Which model provider answered those calls has not been verified. The automated tests use mocks, not live services. When `VITE_KEEPSAKE_API_BASE_URL` is not set, the frontend runs in **Local Simulation Mode** and indicates that mode.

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
  │  Stage A/B Evidence Verification
  ▼
One model provider, chosen by the operator with ModelProvider:
  ├── gemini (default): Google Gemini, paid tier only (HTTPS, API key)
  └── bedrock: Amazon Bedrock, Nova Pro or another configured model (Converse API, IAM SigV4)

Optional Cloud Persistence (EnableCloudPersistence=true):
  ├── Amazon S3 (Private encrypted bucket + presigned PUT/GET URLs for custom object photos)
  └── Amazon DynamoDB (On-demand table, PK: clientId, SK: storyId)
```

The backend never switches providers by itself. Without a key for Gemini, AI is off: the app runs in Local Simulation Mode and sends nothing to a model. If the chosen provider fails, the request fails, and the frontend continues in Local Simulation Mode. To change provider, deploy again with a different `ModelProvider`.

---

## Backend API Contract

All routes live under your API Gateway stage URL (e.g. `https://<api-id>.execute-api.<region>.amazonaws.com/prod`):

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Lightweight health check (`{ "status": "ok" }`, exposes no internal config) |
| `/ai-service` | `GET` | Says whether AI is on and, if so, who receives the user's words and photo. The app shows this before sending anything |
| `/photos/observe` | `POST` | Describes visible details in one JPEG, PNG or WebP photo of up to 512 KB |
| `/opening` | `POST` | Generates first-person object greeting (`StructuredConversationResponse`) |
| `/reply` | `POST` | Generates contextual follow-up using full messages + `ConversationMemoryState` |
| `/story/extract` | `POST` | **Stage A**: Extracts strictly traceable `ConfirmedMemoryRecord` verified against user messages |
| `/story/synthesize` | `POST` | **Stage B**: Composes the narrative card and checks its words against Stage A evidence (with one corrective retry) |
| `/photos/upload-url` | `POST` | Optional (503 when disabled): Returns a 5-minute presigned S3 PUT URL for JPEG/PNG/WebP photos (max 2 MB) |
| `/stories/save` | `POST` | Optional (503 when disabled): Persists a story to DynamoDB (rejects inline `data:` image URLs) |
| `/stories/list` | `POST` | Optional (503 when disabled): Lists saved stories for `clientId` with fresh 1-hour presigned GET photo URLs |
| `/stories/delete` | `POST` | Optional (503 when disabled): Deletes a saved story from DynamoDB |

> **Important note on `clientId`:** When `EnableCloudPersistence=true`, the browser generates an anonymous `keepsake.client_id.v1` identifier to scope stories per browser without adding user accounts or login screens. This is **not authentication**—anyone with the identifier could access those records. Add Cognito/OIDC before multi-device private accounts.

---

## Security & Privacy Controls

1. **Zero Frontend Secrets**: The React app only reads the public `VITE_KEEPSAKE_API_BASE_URL`. No AWS keys, Bedrock tokens, or bearer secrets exist anywhere in frontend code or bundles.
2. **Least-Privilege IAM**: The Lambda role grants `bedrock:InvokeModel` only on the model in `BedrockModelId`, and adds `dynamodb:PutItem/Query/DeleteItem` + `s3:PutObject/GetObject` under `photos/*` only when `EnableCloudPersistence=true`.
3. **Request Limits & Validation**:
   - API Gateway throttling for all visitors together: 10 requests per second with bursts of 20, and 1 per second with bursts of 3 on `/photos/observe`.
   - The per-address limits (30 requests and 6 photos a minute) are counted **separately in each Lambda instance**, so they slow down abuse but do not cap it.
   - None of these limits spending. **Set a hard spending cap or budget with the model provider** before making the app public.
   - Lambda enforces a 64 KB body limit (about 700 KB on `/photos/observe` only), max 40 messages per conversation, max 2,000 characters per message, strict photo MIME/size bounds (2 MB), and soft per-IP rate limiting.
4. **Privacy-Safe Logging**: Error logs emit only the route, the error class, a fixed reason code and the provider's HTTP status—never user memories, photos, conversation transcripts or provider messages.

---

## Local Evaluation & Live UI Testing (Before Deploying)

Both commands below make **paid calls** to the configured provider. Set the provider's variables in your shell first, and never type a key into a command that your shell history keeps:

- **Gemini (default):** `GEMINI_API_KEY`. Read [Option A](#option-a-google-gemini-default) before you set it.
- **Bedrock:** `MODEL_PROVIDER=bedrock`, `AWS_REGION`, `BEDROCK_MODEL_ID`, and AWS credentials with `bedrock:InvokeModel`. In US regions, Nova Pro normally needs the inference profile ID `us.amazon.nova-pro-v1:0`.

```bash
# Three reference scenarios through the real adapter; writes docs/model-eval-report.md
cd backend
npm install
npm run eval:model

# The full app against the real model
npm run dev:api                                             # Terminal 1, in backend/
VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev   # Terminal 2, in the project root
```

---

## Step-by-Step Deployment (AWS SAM)

### Prerequisites
- AWS CLI configured (`aws configure`) with permission to deploy CloudFormation, Lambda, API Gateway, IAM (and S3/DynamoDB if enabling cloud persistence).
- AWS SAM CLI installed (`sam --version`).
- For Gemini (the default): an API key from a Google Cloud project with billing enabled. See Option A.
- For Bedrock only: model access enabled in **Amazon Bedrock** in your target region (e.g., `us-east-1`).

### 1. Build the Backend

```bash
cd backend
npm install
npm run build
```

This runs strict TypeScript type-checking (`tsc -p tsconfig.json --noEmit`) and bundles `src/handler.ts` into `dist/handler.mjs`, matching `CodeUri: ./dist` and `Handler: handler.handler` in `template.yaml`.

### 2. Deploy with AWS SAM

`ModelProvider` decides which model service the backend calls. Use one of the two options below.

#### Option A: Google Gemini (default)

**Use a paid key only.** The key must belong to a Google Cloud project with an active billing account. On the unpaid tier, Google ["uses the content you submit to the Services and any generated responses to provide, improve, and develop Google products", and "human reviewers may read, annotate, and process your API input and output"](https://ai.google.dev/gemini-api/terms#data-use-unpaid). Keepsake visitors share family memories and photos, and the app tells them that Google does not use these to improve its products. That is true only on the [paid tier](https://ai.google.dev/gemini-api/terms#data-use-paid). The backend cannot tell which tier a key belongs to, so check it before you deploy.

**Before you make the app public**, read these points in [Google's terms](https://ai.google.dev/gemini-api/terms):

- You may use the API, and offer the app to users, only in an [available region](https://ai.google.dev/gemini-api/docs/available-regions).
- The app must not be "directed towards" or "likely to be accessed by individuals under the age of 18". The app's notice says it is for adults only.
- The API is for "professional or business purposes, not for consumer use".

In Bash, read the key into a variable without showing it, then deploy:

```bash
read -rsp 'Gemini API key: ' GEMINI_API_KEY; echo

sam deploy \
  --template-file template.yaml \
  --stack-name keepsake-backend \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --parameter-overrides \
    AllowedOrigin=https://your-keepsake-domain.com \
    ModelProvider=gemini \
    GeminiApiKey="$GEMINI_API_KEY" \
    EnableCloudPersistence=true

unset GEMINI_API_KEY
```

> **Protect the key.** Never commit it, and do not type it directly into the `sam deploy` command, because your shell history would keep it. If you use `sam deploy --guided`, do not save the key to `samconfig.toml`: that file is not in `.gitignore`.

`GeminiApiKey` is empty by default. Without it the stack still deploys, AI is off, and the app runs in Local Simulation Mode.

**Upgrading an older stack:** the parameters of the previous provider no longer exist, and `ModelProvider` accepts only `gemini` or `bedrock`. Pass both parameters above.

**What Google does with the data.**

- It does not use paid-tier prompts or responses to improve its products. It [logs them "for a limited period of time, solely for detecting and preventing violations" of its use policy, and "this data may be stored transiently or cached in any country in which Google or its agents maintain facilities"](https://ai.google.dev/gemini-api/terms#data-use-paid). The app therefore names no processing location. Google's [usage policy page](https://ai.google.dev/gemini-api/docs/usage-policies) gives 55 days for these logs.
- Separately, Google AI Studio can [log requests for the project owner](https://ai.google.dev/gemini-api/docs/logs-datasets), and does so by default for projects created since 26 October 2026. The backend turns this off on every request (`store: false`). Turn it off in the project's AI Studio settings as well.

**Model.** `GeminiModelId` defaults to [`gemini-3.6-flash`](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash), for text and photos. Another model must support the [`minimal` thinking level](https://ai.google.dev/gemini-api/docs/thinking#thinking-levels), or every request fails; `gemini-3.8-flash` does not support it.

**Cost.** [From 1 January 2027](https://ai.google.dev/gemini-api/docs/pricing) this model costs $1.50 per million input tokens and $7.50 per million output tokens, thinking included. From that price, as an **estimate and not a measurement**:

| | Input tokens | Output tokens | Cost |
| --- | --- | --- | --- |
| One photo | about 1,500 (up to 1,120 for the image, the rest prompt) | about 250 | about $0.004 |
| One full interview | about 15,200 | about 2,600 | about $0.04 |

A full interview here means one photo, the opening, five replies, and the two story steps. The image figure is Google's [maximum at the default resolution](https://ai.google.dev/gemini-api/docs/media-resolution#token-counts). Text tokens are the measured prompt lengths divided by four characters per token. Answer lengths are assumed, with 100 thinking tokens per call. Retries add to this.

#### Option B: Amazon Bedrock

This option needs Bedrock model access on your AWS account. It uses the Lambda function's IAM role, so there is no API key.

```bash
sam deploy \
  --template-file template.yaml \
  --stack-name keepsake-backend \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --parameter-overrides \
    AllowedOrigin=https://your-keepsake-domain.com \
    ModelProvider=bedrock \
    BedrockModelId=us.amazon.nova-pro-v1:0 \
    EnableCloudPersistence=true
```

`BedrockModelId` accepts two kinds of ID, and the IAM policy follows the one you choose:

- **US cross-region inference profile** (`us.*`, the default): the role may invoke that profile, and its foundation model in `us-east-1`, `us-east-2` and `us-west-2` (plus `us-west-1` when the stack runs there), only through that profile. These are the [destination Regions AWS lists for Nova Pro](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-pro.html); check the list again if you change the model.
- **Foundation model** (for example `amazon.nova-pro-v1:0`): the role may invoke that model in the stack's own Region.

`eu.*`, `apac.*` and `global.*` profiles are rejected; supporting one means adding its destination Regions to the policy in `template.yaml`. An existing stack gets a changed policy only when you deploy it again.

With either option, set `EnableCloudPersistence=false` if you only want the AI endpoints and browser `localStorage`.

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
