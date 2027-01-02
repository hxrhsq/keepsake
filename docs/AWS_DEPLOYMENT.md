# Keepsake AWS Deployment Guide

## Updating the Live App: Keep This Order

**1. Before you deploy the backend, read the current cloud storage setting, and keep it.**

```bash
# Read only. Use the name of your stack.
aws cloudformation describe-stacks --stack-name keepsake-backend \
  --query "Stacks[0].Parameters[?ParameterKey=='EnableCloudPersistence'].ParameterValue" --output text
```

Pass exactly this value as `EnableCloudPersistence` in the deploy command.

> **Changing `true` to `false` can delete every saved story.** It takes the stories table and the photo bucket out of the stack. The template now says that both must be kept (`DeletionPolicy: Retain`), but a stack that was deployed before this version does not have that rule yet. The CloudFormation documentation does not say whether a rule that arrives in the same update as the removal still counts, so assume that it does not. Deploy this version once with `true`. Only change the value in a later deployment, if at all.

**2. Deploy the backend** with the steps below.

**3. Check that it names Google Gemini:**

```bash
curl https://<api-id>.execute-api.<region>.amazonaws.com/prod/ai-service
# {"available":true,"name":"Google Gemini","dataNotice":"Google says …","seesPhotos":true}
```

With `{"available":false}`, a setting is missing and AI is off. With an error such as 404 or 405, the old backend is still running.

**4. Only then publish the site,** by merging to `main`.

**Why this order:** the site is published as soon as `main` changes, but the backend is deployed by hand. An older backend may send visitors' words to another AI provider, and cannot say to which. The site checks this too: it sends nothing to an AI until the backend has named Google Gemini, and runs in Local Simulation Mode instead. So in the wrong order, visitors would get a site without AI.

**Do not go back to an older backend while AI is on.** The site asks who receives the words at the start of every interview, but not during one. Answers in an interview that is already running would go to the older backend and its AI provider. To undo a release, first turn AI off (`GeminiPaidTierConfirmed=no`), wait until open interviews have ended, and then replace the backend.

**Releasing the site alone, without live AI,** is therefore possible: it works with the backend code on `main` at `5fc60d7`, and `tests/mainBackend.test.ts` checks this against a copy of that code. The backend is deployed by hand, so the one that runs may be older; this was not checked. Cards and photos are still saved, listed and deleted there, but it drops what it does not know: the owner's choices, their note, photo details, the text before edits, and the demo label. When the owner left out or reworded something, the site therefore sends that backend a copy of the card with only the settled sentences. The browser keeps the complete card. It also refuses cards with more than 40 messages or 64 KB, which the card then shows as not synced.

---

> **Current Status:** On 2027-01-02, the backend running on the live site answered `GET /health` with `200`, returned `503` on `POST /stories/list` (cloud storage off, so cards stay in the visitor's browser for now), and failed 4 of 7 AI test calls with `502`, on `/reply` and `/story/synthesize`. That AI code has since been replaced. The new backend described here **has not been deployed yet**. On 2027-01-02, two invented evaluations ran against the real `gemini-3.5-flash-lite`: Eval 1 on an earlier version (4 interviews, 21 calls, no fallback, ~$0.0067) and Eval 2 on the revised prompts (3 interviews, 14 calls, 13/13 first-try pass, ~$0.0050 / ~$0.0017 per interview, no `"50MM"` hallucination). A follow-up fix for unmentioned-death condolences and repetitive photo-detail questions has been verified in unit tests only, not re-run against real Gemini; `gemini-3.6-flash` has not been tried yet, and the automated tests use made-up model answers. The first release of the site runs without live AI. When `VITE_KEEPSAKE_API_BASE_URL` is not set, the frontend runs in **Local Simulation Mode** and indicates that mode.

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
  │  Checks for clear inventions, one retry, then a fallback
  ▼
Google Gemini, paid tier only (HTTPS, API key)

Optional Cloud Persistence (EnableCloudPersistence=true):
  ├── Amazon S3 (Private encrypted bucket + presigned PUT/GET URLs for custom object photos)
  └── Amazon DynamoDB (On-demand table, PK: clientId, SK: storyId)
```

The AI is Google Gemini. AWS provides everything around it: hosting, API Gateway, Lambda, a small DynamoDB table for the [daily limit](#daily-limit) and, optionally, cloud saving with S3 and DynamoDB. Sign-in and a shared database are being built with the family feature and are **not part of this version yet**.

Without a Gemini key, the confirmation that it is on the paid tier, and a daily limit in dollars, AI is off: the app runs in Local Simulation Mode and sends nothing to a model. When the AI is on but gives no usable answer, see [When the AI fails](#when-the-ai-fails).

---

## Backend API Contract

All routes live under your API Gateway stage URL (e.g. `https://<api-id>.execute-api.<region>.amazonaws.com/prod`):

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Lightweight health check (`{ "status": "ok" }`, exposes no internal config) |
| `/ai-service` | `GET` | Says whether AI is on and, if so, who receives the user's words and photo. The app shows this before sending anything |
| `/photos/observe` | `POST` | Describes visible details in one JPEG, PNG or WebP photo of up to 512 KB |
| `/opening` | `POST` | Greets the owner and asks one question. Falls back to a standard greeting |
| `/reply` | `POST` | Asks the next question, from the full conversation. Falls back to a standard question |
| `/story/synthesize` | `POST` | Writes the card from the owner's messages, in one step. Falls back to the owner's own sentences |
| `/photos/upload-url` | `POST` | Optional (503 when disabled): Returns a 5-minute presigned S3 PUT URL for JPEG/PNG/WebP photos (max 2 MB) |
| `/stories/save` | `POST` | Optional (503 when disabled): Persists a story to DynamoDB (rejects inline `data:` image URLs) |
| `/stories/list` | `POST` | Optional (503 when disabled): Lists saved stories for `clientId` with fresh 1-hour presigned GET photo URLs |
| `/stories/delete` | `POST` | Optional (503 when disabled): Deletes a saved story from DynamoDB |

> **Important note on `clientId`:** When `EnableCloudPersistence=true`, the browser generates an anonymous `keepsake.client_id.v1` identifier to scope stories per browser without adding user accounts or login screens. This is **not authentication**—anyone with the identifier could access those records. Add Cognito/OIDC before multi-device private accounts.

### When the AI fails

The backend checks each answer for clear inventions: a memory claimed by the object, or a name, place, number or relative the owner never mentioned. In a story, at least half of each sentence's meaningful words must also be the owner's, and it must not turn what they said into its opposite. These rules are crude: they do not judge whether anything is true.

1. A rejected, cut-off or empty answer, or a network or server error, gets **one retry**. After a rejection, the model is told the specific reasons. Rate limits, blocked content, key or billing errors and timeouts are not retried.
2. Both tries together have **12 seconds**. The browser waits 15 and the Lambda function 25. A retry starts only if at least 3 seconds are left, and at least as long as the first try took.
3. After that the route still answers `200`, with a standard question or the owner's own sentences, and lists why in `fallback_reasons`. The app says that AI did not write it, and the next turn goes to the AI again.
4. After `quota_used_up`, `key_or_billing` or any of the three limit reasons, asking again would fail the same way. The app says so, continues in Local Simulation Mode, and makes no more AI calls until the page is reloaded.

| Reason | Meaning |
| --- | --- |
| `memory_claim`, `invented_name`, `invented_number`, `invented_relative`, `photo_claim`, `unsupported_sentence`, `changed_denial` | The answer was rejected. An invented place counts as a name |
| `malformed`, `truncated`, `empty_answer`, `stopped_early` | The answer was not complete or not in the required format |
| `content_blocked` | Gemini refused the request or the answer |
| `quota_used_up` | Gemini answered 429 and named a daily quota |
| `rate_limited` | Any other 429, such as a limit per minute |
| `daily_limit_reached`, `visitor_limit_reached` | Keepsake's own [daily limit](#daily-limit), for the site or for one address |
| `limit_unavailable` | The daily limit could not be checked, so nothing was sent |
| `key_or_billing`, `request_rejected`, `provider_unavailable` | Gemini answered 401–403, another 4xx, or 5xx. An empty prepaid balance is 402 |
| `timeout`, `network` | No answer in time, or no connection |
| `internal_error` | A bug in the backend. This one does return `502` |

Logs have one line for each try that failed (`keepsake_ai_attempt`): the task, the reasons, the HTTP status and the time. They never hold user text.

---

## Security & Privacy Controls

1. **Zero Frontend Secrets**: The React app only reads the public `VITE_KEEPSAKE_API_BASE_URL`. No AWS keys, Gemini keys, or bearer secrets exist anywhere in frontend code or bundles.
2. **Least-Privilege IAM**: Beyond basic logging, the Lambda role may only call `dynamodb:UpdateItem` on the table of the [daily limit](#daily-limit). It adds `dynamodb:PutItem/Query/DeleteItem` + `s3:PutObject/GetObject` under `photos/*` only when `EnableCloudPersistence=true`.
3. **Request Limits & Validation**:
   - API Gateway throttling for all visitors together: 10 requests per second with bursts of 20, and 1 per second with bursts of 3 on `/photos/observe`.
   - The per-address limits (30 requests and 6 photos a minute) are counted **separately in each Lambda instance**, so they slow down abuse but do not cap it.
   - Spending is capped by the [daily limit](#daily-limit), which counts for all instances together.
   - Lambda enforces a 64 KB body limit (about 700 KB on `/photos/observe`, 350 KB on `/stories/save`), max 40 messages per AI request (400 in a saved story), max 2,000 characters per message, strict photo MIME/size bounds (2 MB), and soft per-IP rate limiting.
   - Two limits that an owner can reach: AI writes a story from at most 40 answers, the note included, and after that the card is made of the owner's own sentences. A card with more than 12,000 characters of text is not saved to the cloud. The app says so in both cases.
4. **Privacy-Safe Logging**: Error logs emit only the route, the error class, a fixed reason code and the provider's HTTP status—never user memories, photos, conversation transcripts or provider messages.

---

## Local Evaluation & Live UI Testing (Before Deploying)

Both commands below send requests to Gemini, which cost money on a paid key. Set `GEMINI_API_KEY` in your shell first, and never type a key into a command that your shell history keeps.

- **The evaluation** sends only invented conversations and the app's own sample photo, and settles a left-out, a reworded and a corrected sentence through “Before we write” just as the app does, so it may also run on a free-tier key. With `--max-calls=18`, it targets the same three interviews on either model (14 expected calls when no retries occur, never more than 18 retries included) in about four minutes, for an estimated $0.004–$0.01 on Lite or $0.02–$0.03 on 3.6 Flash on a paid key. An interview starts only if its worst-case call count (every answer retried) fits in the remaining budget, so even one retry in the first two interviews leaves no room for the third; when comparing models, compare matching completed interviews. Pass `--out=<path>` to keep two reports side by side.
- **The full app** sends whatever you type. It also needs `GEMINI_PAID_TIER_CONFIRMED=yes`, so read [Set up Gemini](#2-set-up-gemini) first, and `AI_DAILY_LIMIT_USD`.

```bash
# Targets the same three interviews on Lite (default) and 3.6 Flash, at most 18 calls each
cd backend
npm install
GEMINI_MODEL_ID=gemini-3.5-flash-lite npm run eval:model -- --max-calls=18 --out=../docs/model-eval-lite.md
GEMINI_MODEL_ID=gemini-3.6-flash      npm run eval:model -- --max-calls=18 --out=../docs/model-eval-36flash.md

# The full app against the real model
npm run dev:api                                             # Terminal 1, in backend/
VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev   # Terminal 2, in the project root
```

---

## Step-by-Step Deployment (AWS SAM)

### Prerequisites
- AWS CLI configured (`aws configure`) with permission to deploy CloudFormation, Lambda, API Gateway, IAM (and S3/DynamoDB if enabling cloud persistence).
- AWS SAM CLI installed (`sam --version`).
- A Gemini API key from a Google Cloud project with billing enabled. See [Set up Gemini](#2-set-up-gemini).

### 1. Build the Backend

```bash
cd backend
npm install
npm run build
```

This runs strict TypeScript type-checking (`tsc -p tsconfig.json --noEmit`) and bundles `src/handler.ts` into `dist/handler.mjs`, matching `CodeUri: ./dist` and `Handler: handler.handler` in `template.yaml`.

### 2. Set Up Gemini

**Use a paid key only.** The key must belong to a Google Cloud project with an active billing account. On the unpaid tier, Google ["uses the content you submit to the Services and any generated responses to provide, improve, and develop Google products", and "human reviewers may read, annotate, and process your API input and output"](https://ai.google.dev/gemini-api/terms#data-use-unpaid). Keepsake visitors share family memories and photos, and the app tells them that Google does not use these to improve its products. That is true only on the [paid tier](https://ai.google.dev/gemini-api/terms#data-use-paid). The backend cannot tell which tier a key belongs to, so the deployment asks you: `GeminiPaidTierConfirmed` has no default, and AI stays off unless it is `yes`. Check the tier on the [AI Studio billing page](https://aistudio.google.com/billing) first.

**A free-tier key must not serve the public**, even for a demo. To try the app or film it on your own computer, with invented content, see [Real AI on your own computer](LOCAL_AI.md). Visitors' memories and photos could be used and read as described above, which the app's notice says does not happen. Google's [terms](https://ai.google.dev/gemini-api/terms) also say: "You may use only Paid Services when making API Clients available to users in the European Economic Area, Switzerland, or the United Kingdom." The daily quota is also small, so the AI would stop after a few interviews.

**Before you make the app public**, read these points in [Google's terms](https://ai.google.dev/gemini-api/terms):

- You may use the API, and offer the app to users, only in an [available region](https://ai.google.dev/gemini-api/docs/available-regions).
- The app must not be "directed towards" or "likely to be accessed by individuals under the age of 18". The app's notice says it is for adults only.
- The API is for "professional or business purposes, not for consumer use".

**What Google does with the data.**

- It does not use paid-tier prompts or responses to improve its products. It [logs them "for a limited period of time, solely for detecting and preventing violations" of its use policy, and "this data may be stored transiently or cached in any country in which Google or its agents maintain facilities"](https://ai.google.dev/gemini-api/terms#data-use-paid). The app therefore names no processing location. Google's [usage policy page](https://ai.google.dev/gemini-api/docs/usage-policies) gives 55 days for these logs.
- Separately, Google AI Studio can [log requests for the project owner](https://ai.google.dev/gemini-api/docs/logs-datasets), and does so by default for projects created since 26 October 2026. The backend turns this off on every request (`store: false`). Turn it off in the project's AI Studio settings as well.

**Model.** `GeminiModelId` defaults to [`gemini-3.5-flash-lite`](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite), for text and photos. [`gemini-3.6-flash`](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash) is larger and costs about four times as much. Any other model must support the [`minimal` thinking level](https://ai.google.dev/gemini-api/docs/thinking#thinking-levels), or every request fails; `gemini-3.8-flash` does not support it.

**Cost.** As of 2 January 2027, [Google's prices](https://ai.google.dev/gemini-api/docs/pricing) per million tokens, thinking included, are $0.30 in and $2.50 out for `gemini-3.5-flash-lite`, and $1.50 and $7.50 for `gemini-3.6-flash`. From these, as an **estimate and not a measurement**:

| | Input tokens | Output tokens | `gemini-3.5-flash-lite` | `gemini-3.6-flash` |
| --- | --- | --- | --- | --- |
| One photo | about 1,500 (up to 1,120 for the image, the rest prompt) | about 250 | about $0.001 | about $0.004 |
| One full interview | about 8,400 | about 1,400 | about $0.006 | about $0.02 |

A full interview here means one photo, the opening, five replies and the story. The image figure is Google's [maximum at the default resolution](https://ai.google.dev/gemini-api/docs/media-resolution#token-counts). Text tokens are the measured prompt lengths divided by four characters per token. Answer lengths are assumed, with 100 thinking tokens per call. A retry costs as much as the call it repeats, so the worst case is about twice as much.

#### Daily limit

`AiDailyLimitUsd` is the most that AI may cost per day for all visitors together. It has no default, so you have to choose; **$3 is a good start**. That is about 500 interviews at the estimate above, or 150 with `gemini-3.6-flash`, and at most about $90 a month.

Before each call, the backend adds the most that call can cost to the day's total in DynamoDB, in one atomic step that fails if the total would go over the limit. After the answer, it corrects that amount to the cost of the tokens Google counted.

- **When something goes wrong, the total is too high rather than too low.** A timeout, a network error or an answer without a token count keeps the full amount. So does a failed correction. An HTTP 4xx or 5xx answer gives the amount back, because Google lists it as ["Not billed"](https://ai.google.dev/gemini-api/docs/billing#am-i-charged-for-failed-requests).
- **If the counter cannot be reached, no AI call is made.** The app says that AI is not available and continues in local simulation.
- **The day changes at midnight Pacific time,** like Google's own quotas.
- **One address may use a fifth of the daily limit,** so that one visitor cannot use up the AI for everyone. People who share an address, such as a household or an office, share that part. Someone with many addresses can still use up the whole day. The cost then stays within the limit, but the AI is off for everybody until midnight.
- **Prices:** the limit is only right while the prices are. They are built in for `gemini-3.5-flash-lite` and `gemini-3.6-flash`, and follow the model you choose. For any other model, set `GeminiInputPrice` and `GeminiOutputPrice`, or AI stays off. Check them when Google changes its [prices](https://ai.google.dev/gemini-api/docs/pricing).

**What is stored:** one item per day with its total, and one per address and day. An address is never stored. Its item is named by a keyed hash (HMAC-SHA256) of the address and the date, with the Gemini key as the secret, so it is different every day and cannot be turned back without that key. Someone who has the key could test addresses one by one. DynamoDB deletes these items after they expire, two days later for addresses and 30 days later for totals; [typically within a few days](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html).

**What it costs:** up to four small writes per call. At [$0.625 per million](https://aws.amazon.com/dynamodb/pricing/on-demand/), 1,000 calls a day cost about $0.08 a month.

**Set Google's limits too,** as a second net: [prepay](https://ai.google.dev/gemini-api/docs/billing#prepay) a small amount with auto-reload off, and set a [monthly spend cap](https://ai.google.dev/gemini-api/docs/billing#project-spend-caps). Google says both can overrun for about 10 minutes.

### 3. Deploy with AWS SAM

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
    GeminiApiKey="$GEMINI_API_KEY" \
    GeminiPaidTierConfirmed=yes \
    AiDailyLimitUsd=3 \
    EnableCloudPersistence=true

unset GEMINI_API_KEY
```

> **Protect the key.** Never commit it, and do not type it directly into the `sam deploy` command, because your shell history would keep it. If you use `sam deploy --guided`, do not save the key to `samconfig.toml`: that file is not in `.gitignore`.

To deploy without AI, leave `GeminiApiKey` out and set `GeminiPaidTierConfirmed=no` and `AiDailyLimitUsd=0`. The app then runs in Local Simulation Mode.

**Upgrading an older stack:** the parameters for earlier AI providers and `ModelProvider` no longer exist. Remove them from your command.

For a **new** stack, set `EnableCloudPersistence=false` if you only want the AI endpoints and browser `localStorage`. For an existing stack, [keep the current value](#updating-the-live-app-keep-this-order).

### 4. Connect the Frontend

First open `<KeepsakeApiBaseUrl>/ai-service` in a browser. With AI on, it must say `"available": true` and name Google Gemini, because the site shows visitors what this route says. If it doesn't, fix the backend before you connect or deploy the site.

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
