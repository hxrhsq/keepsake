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
  ├── qwen (default): Alibaba Cloud Qwen, US (Virginia) region only (HTTPS, API key)
  └── bedrock: Amazon Bedrock, Nova Pro or another configured model (Converse API, IAM SigV4)

Optional Cloud Persistence (EnableCloudPersistence=true):
  ├── Amazon S3 (Private encrypted bucket + presigned PUT/GET URLs for custom object photos)
  └── Amazon DynamoDB (On-demand table, PK: clientId, SK: storyId)
```

The backend never switches providers or regions by itself. If the setup for the chosen provider is incomplete, AI is off: the app runs in Local Simulation Mode and sends nothing to a model. If the chosen provider fails, the request fails, and the frontend continues in Local Simulation Mode. To change provider, deploy again with a different `ModelProvider`.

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

- **Qwen (default):** `QWEN_API_KEY`, `QWEN_BASE_URL` and `QWEN_WORKSPACE_SCOPE=us`. Read [Option A](#option-a-alibaba-cloud-qwen-us-virginia-default) before you set them.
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
- For Qwen (the default): an API key for an Alibaba Cloud Model Studio workspace in US (Virginia) whose deployment scope is "United States". See Option A.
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

#### Option A: Alibaba Cloud Qwen, US (Virginia) (default)

**Check the workspace before you enter the key.** The US address alone does not keep data in the US. A workspace in US (Virginia) has one of two [service deployment scopes](https://www.alibabacloud.com/help/en/model-studio/usa-virginia-global), chosen when it is created:

- **Global:** inference may run on "any available node, including within China". Do not use this one. A key from such a workspace would work without any error, and visitors' photos could be processed in China.
- **United States:** "inference restricted to within the US". Use this one.

In the Model Studio console, open **Workspaces** in the US (Virginia) region and confirm that the workspace shows "United States". Then set `QwenWorkspaceScope=us`. The backend cannot check this itself. Because of this setting, the app tells visitors: "Alibaba Cloud says it processes this in the United States".

AI stays off unless all three are set: `QwenApiKey`, `QwenBaseUrl` and `QwenWorkspaceScope=us`. The stack still deploys, and the app runs in Local Simulation Mode.

In Bash, read the key into a variable without showing it, then deploy:

```bash
read -rsp 'Qwen API key: ' QWEN_API_KEY; echo

sam deploy \
  --template-file template.yaml \
  --stack-name keepsake-backend \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --parameter-overrides \
    AllowedOrigin=https://your-keepsake-domain.com \
    ModelProvider=qwen \
    QwenApiKey="$QWEN_API_KEY" \
    QwenBaseUrl=https://YOUR-WORKSPACE-ID.us-east-1.maas.aliyuncs.com/compatible-mode/v1 \
    QwenWorkspaceScope=us \
    EnableCloudPersistence=true

unset QWEN_API_KEY
```

> **Protect the key.** Never commit it, and do not type it directly into the `sam deploy` command, because your shell history would keep it. If you use `sam deploy --guided`, do not save the key to `samconfig.toml`: that file is not in `.gitignore`.

**Upgrading an older stack:** `ModelProvider=bailian` and the `Bailian*` parameters no longer exist. Pass the parameters above. An old key for another region will not work here.

**Allowed hosts.** Only `{WorkspaceId}.us-east-1.maas.aliyuncs.com` is accepted. Other regions are refused, and so is `dashscope-us.aliyuncs.com`: it accepts keys from every workspace, so the address would say nothing about the scope.

**What Alibaba Cloud does with the data.** It [keeps prompts and responses "for no more than 30 days"](https://www.alibabacloud.com/help/en/model-studio/data-retention-policy) by default, longer where law or service security requires it, and says it [will never use them for model training](https://www.alibabacloud.com/help/en/model-studio/privacy-notice). Its [Product Terms](https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-product-terms-of-service-v-3-8-0), section 4.48.1(viii), say something different: content "will be transferred to, stored, and processed in the country where Alibaba Cloud, its affiliates, or its sub-contractors maintain facilities for Model Studio Service. This may be a jurisdiction different from your location". So **the contract does not promise US-only processing**. Only the documentation and the workspace setting say so, which is why the app attributes the claim to Alibaba Cloud. Its [Privacy Policy](https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy) says the services "are not intended for minors (persons under the age of 18)", so the app's notice says it is for adults only.

**Models and cost.** `QwenModelId` and `QwenVisionModelId` default to [`qwen3.8-flash`](https://www.alibabacloud.com/help/en/model-studio/qwen3-8-flash), which costs $0.15 per million input tokens and $0.47 per million output tokens with the US scope. From that price, as an **estimate and not a measurement**:

| | Input tokens | Output tokens | Cost |
| --- | --- | --- | --- |
| One photo | about 1,100 (770 for a 1024×768 image, the rest prompt) | about 150 | about $0.0003 |
| One full interview | about 13,400 | about 1,700 | about $0.003 |

A full interview here means one photo, the opening, five replies, and the two story steps. Image tokens follow Alibaba's [one token per 32×32 pixels](https://www.alibabacloud.com/help/en/model-studio/vision). Text tokens are the measured prompt lengths divided by four characters per token, with assumed answer lengths. Retries add to this.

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
