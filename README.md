# Keepsake

Keepsake helps an adult who is sorting through a parent's things and doesn't know where to start asking. You choose one object, and the object asks you about itself, one question at a time. Your answers become a short story card that you can save, edit and print.

![The "Before we write" screen. Two of your sentences are worth a look, each with Keep, Edit and Leave out. Six more will be used as you said them, and one short answer is left out.](docs/images/before-we-write.jpg)

*Before the story is written, you decide what goes in. The interview in these pictures is invented.*

Live app: https://keepsake-k8ri6g.amplify.app/

## The public demo runs without live AI for now

Our Gemini key is on Google's free tier. There, Google may use what is sent to improve its products, and people may read it. Visitors share family memories here, so we don't send them on those terms.

In the public demo this means:

- The object asks built-in questions, and it doesn't look at its photo.
- The card holds your own sentences, in the order you said them. No AI writes it.
- Everything else works the same, including your last word on every sentence.
- With live AI switched off, this version sends nothing you write or upload to an AI.

The home page and the interview say so too. Live AI needs a key on Google's paid tier, set up on the backend as described in [Deploy it](#deploy-it). The app then shows who receives your words, without a change to its code.

To try live AI with invented content, [run it on your own computer](#run-it).

![An interview with a leather jacket. The object asks what you kept in its pockets, and a small label says "Built-in questions".](docs/images/interview.jpg)

*An invented interview without live AI. The questions are built in.*

## What makes it different

- **The object asks about its own photo** (with live AI only). If you agree, an AI looks at the photo and lists a few marks or materials it can see, and the object may ask about them. The list is shown to you as the AI's, not as your words, and you can remove anything it got wrong.
- **You have the last word on every sentence.** Before the story is written, you see every sentence you said. You can keep it, reword it or leave it out. The story is written from what you kept.
- **You can compare the story with your own words.** Select any sentence on the card, and Keepsake shows the closest thing you said. It doesn't claim that the sentence is right. That is for you to judge.

![A finished card, "The Leather Jacket", with a photo and three short paragraphs. Every sentence can be selected.](docs/images/story-card.jpg)

*The card from the same invented interview, made without AI: the sentences that were kept, now about the jacket instead of to it.*

To see a finished card without an interview, choose "See an Example Card" on the home page. It is fictional and labelled as such.

- **One object, several memories** (not on the live site yet). You can keep a story in a family archive and invite relatives to add their own memory of the same object. Every memory stays word for word under its author's name. When two people remember something differently, both versions stay, side by side. A relative's words are never sent to an AI.

To see how that looks, choose "See how a family remembers it" on the home page. That family is fictional too, needs no account, and uses the same page as a real shared story.

![The fictional family story, "Four people remember it." Nora's card sits above two "Remembered differently" comparisons where Helen and Frank keep their own words side by side.](docs/images/family-example.jpg)

*The built-in fictional family demo: relatives' memories stay word for word beside the story.*

## How it uses AI

The AI is **Google Gemini**. When it is switched on, it describes the photo, writes the object's questions and writes the card. The default model is `gemini-3.5-flash-lite`, and [a setting](docs/AWS_DEPLOYMENT.md#2-set-up-gemini) can choose another.

The object can't remember anything, so the backend usually rejects an answer in which it claims a memory. It also usually rejects names, places, numbers and relatives that you never mentioned. In a story it also rejects a sentence when most of its meaningful words aren't yours, or when it clearly turns what you said into its opposite. A rejected answer gets one more try. If that fails too, you get a standard question, or a card made of your own sentences, and the app says that AI did not write it.

Without AI, the app runs in local simulation, as the public demo does now.

## What happens to your photos and words

**When AI is off,** nothing you write or upload is sent to an AI.

**When AI is on,** the app says so before it sends your words or your photo:

- The object's name, your note and your answers go to Google Gemini. The photo goes only if you agree. It is first made smaller, which also removes hidden data such as its location.
- The app shows this notice: "Google says it keeps this for 55 days to check for misuse, and does not use what is sent on its paid tier to improve its products. For adults (18+) only."
- An answer is sent during the interview, before you decide whether to leave it out. Leaving it out keeps it out of the story. It does not take it back from Google.

**In both cases:**

- Saved stories are kept in your browser. A saved story includes the whole interview, also the sentences you left out.
- Whoever runs the site can also turn on cloud saving. Saved stories and photos are then copied to Amazon DynamoDB and Amazon S3 under a random ID kept in your browser. That ID is not a sign-in: anyone who has it could read them. In the 2027-01-02 check of the live site, `POST /stories/list` returned `503` (cloud storage off), so cards stay in the visitor's browser for now.
- The cloud copy holds the whole interview too, with one exception. If you left out or reworded something and the backend is too old to store those choices, it gets only the sentences you settled.
- The backend does not log what you write.
- While AI is on, the backend stores a scrambled form of your network address, to share out the daily AI limit. It is set to expire after two days.
- The page loads its fonts from Google Fonts.

**In the family archive,** which needs an account and is not on the live site yet:

| | You, the owner | A relative you invited | Someone with an unused invite link | Anyone else |
| --- | --- | --- | --- | --- |
| The story and its photo | read, change, remove | read | your name, the object's name, who the link is for and when it ends | nothing |
| Everyone's memories | read | read, and change only their own | nothing | nothing |
| The sentences you kept from the interview | read | nothing | nothing | nothing |

- A story goes there only when you add it. Sentences you left out never do, not even into the copy that only you can read.
- It is a separate copy. Removing a card from My Keepsakes doesn't remove it from the archive, and changes reach the archive only when you choose "Update the archive copy".
- Whoever runs the site can read its database, as with any hosted app.

## Known limits

- **Limited testing with the real Gemini model.** Two invented evaluations have run against `gemini-3.5-flash-lite` on 2027-01-02: an earlier version (4 interviews, 21 calls, no fallback) and the revised prompts (3 interviews, 14 calls, 13 of 13 answers used at the first try, ~$0.0050 / ~$0.0017 per interview, no `"50MM"` lens hallucination). A follow-up fix for unmentioned-death condolences and repetitive photo-detail questions has been verified in unit tests only, not re-run against real Gemini; `gemini-3.6-flash` has not been tried yet, and the automated tests use made-up model answers.
- **The checks compare words, not meaning.** A story can use only your words and still be wrong, for example by swapping who did what.
- **The AI check misses things.** It doesn't notice when a doubt is dropped, for example when "maybe around 2015" becomes "in 2015". It can miss an invented event, feeling or reason when enough words of the sentence are yours, and an unfamiliar name at the start of a sentence.
- **Contradictions are not noticed.** If you say "Mom bought it" and later "Dad bought it", nothing points that out.
- **"Worth a look" is a hint.** It finds only some signs, such as "I think", "never" or a correction. A sentence it doesn't point out can still be wrong.
- **Local simulation is simple.** Its questions are fixed and only partly follow what you say. It turns "I wore you" into "I wore this jacket" only where a short list of patterns applies. Other sentences stay as you said them.
- **The card's lists of people and places can be incomplete.** They leave out names from sentences that sound unsure, deny something or were corrected.
- **The family archive hasn't been deployed.** The public site runs the built-in fictional family demo (`#family/example`) without a cloud database for now. On the Amplify Gen 3 local stack, 135 direct Data API RLS/access tests and 37 two-person browser walkthrough checks passed; a follow-up migration (`20270102122606`) fixing user-delete cascades and `--mutate` rule mutations were not re-run in Docker. More limits are listed in [its documentation](docs/FAMILY_ARCHIVE.md#known-limits).
- **English only.**

## Run it

You need Node.js 22.12 or later in version 22, or version 24.

**Without AI.** No account or key is needed:

```bash
npm ci
npm run dev
```

**With real AI on your own computer, for invented content only.** You need a Gemini API key. A free-tier key is allowed here, so don't enter real memories, names or photos: Google may use what you send, and people may read it.

```bash
npm ci
npm --prefix backend ci
npm run local:ai
```

The program asks for the key, keeps it only in memory and prints the address to open. Only your computer can reach that address. So far this has been tested only with a fake Gemini. [docs/LOCAL_AI.md](docs/LOCAL_AI.md) explains the call limit, other models and filming.

**With AI through the real backend code, on a paid key.** You need a Gemini API key from a Google Cloud project with billing enabled. Real requests cost money. Set `GEMINI_PAID_TIER_CONFIRMED=yes` only if you have checked that the key is on the paid tier: on the free tier Google may use what you write, which the app's notice says does not happen. In Bash:

```bash
# Terminal 1: the backend, on your computer
cd backend
npm ci
read -rsp 'Gemini API key: ' GEMINI_API_KEY; echo
export GEMINI_API_KEY GEMINI_PAID_TIER_CONFIRMED=yes AI_DAILY_LIMIT_USD=3
npm run dev:api

# Terminal 2: the app, in the project folder
VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev
```

The key stays in the backend. Anything in a `VITE_` variable ends up in the browser, so never put a secret there.

**With the family archive.** You need Docker and the AWS CLI, version 2. No AWS account is used, and emails go to a test mailbox on your computer:

```bash
aws amplifygen3 local run    # sign-in and database on port 3001; it prints the site's address
```

Without it, the site works as usual and the archive stays hidden. [docs/FAMILY_ARCHIVE.md](docs/FAMILY_ARCHIVE.md) covers the rules, the tests and what deploying it would take.

## Test it

```bash
npm test                         # no key needed, no requests to an AI
npm run lint
npm run build
npm --prefix backend run build   # needs "npm ci" in backend/ first
npm run test:family              # the archive's access rules; needs the local family archive above
```

`npm run eval:model`, in `backend/`, holds three short invented interviews with the real model. It sends paid requests, so read [Local Evaluation](docs/AWS_DEPLOYMENT.md#local-evaluation--live-ui-testing-before-deploying) first.

## How it is built

```text
Browser: React and TypeScript, built with Vite, hosted on AWS Amplify
  │
  ├─ AI off: local simulation, in the browser
  │
  └─ AI on: Amazon API Gateway ─► AWS Lambda
                                    ├─► Google Gemini: photo details, questions, story
                                    ├─► Amazon DynamoDB: daily spending limit for AI
                                    └─► Amazon DynamoDB and Amazon S3: cloud saving (optional)
```

The family archive is built with AWS Amplify Gen 3 and the Amplify skill from the AWS Agent Toolkit ([log of its use](docs/AMPLIFY_SKILL_LOG.md)). It has no server code of its own, and it is not deployed yet:

```text
Browser ─► Amplify sign-in: email and password, with a confirmed address
        └► Amplify Data API ─► Postgres: row level security decides what each person may read and write
```

AWS Amplify hosts the site, Amazon API Gateway provides the API, and AWS Lambda runs the server code. Amazon DynamoDB keeps the daily spending limit. Cloud saving is optional and adds a DynamoDB table for stories and Amazon S3 for photos. AI stays off unless the backend has a Gemini key, a confirmation that it is on the paid tier, and a daily limit in dollars.

| To read about | Start with |
| --- | --- |
| The owner's choices before writing | [src/services/beforeWeWrite.ts](src/services/beforeWeWrite.ts) |
| Comparing a story sentence with your words | [src/services/storyTrace.ts](src/services/storyTrace.ts) |
| Rejecting invented names, numbers and memories | [src/services/answerCheck.ts](src/services/answerCheck.ts) |
| What may be said about a photo | [src/services/photoObservations.ts](src/services/photoObservations.ts) |
| The retry and the fallback | [backend/src/storyModelAdapter.ts](backend/src/storyModelAdapter.ts) |
| The daily limit | [backend/src/spendLimit.ts](backend/src/spendLimit.ts) |
| The AWS resources | [backend/template.yaml](backend/template.yaml) |
| Who can read what in the family archive | [migrations/](migrations/20270102074831_family_archive.sql) |
| What an archived story takes with it | [src/services/archiveSnapshot.ts](src/services/archiveSnapshot.ts) |

## What it costs to run

- **Public demo today:** **$0/month** on AWS Amplify's Basic plan (static hosting; live AI and the cloud database are switched off).
- **With paid Google Gemini (`gemini-3.5-flash-lite`):** at paid-tier token pricing ($0.30/1M input, $2.50/1M output), two 2027-01-02 invented evaluations came to about **$0.0067 across four interviews** (Eval 1: 21 calls, 14,693 input / 902 output tokens, ~$0.0017 per interview) and **$0.0050 across three interviews** (Eval 2: 14 calls, 11,525 input / 616 output tokens, ~$0.0017 per interview; 13/13 first-try pass, no `"50MM"` hallucination). Real interviews vary with length and photos.
- **Daily spending limit:** the backend requires `AiDailyLimitUsd` at deploy time (for example `$3`/day) and tracks spend in Amazon DynamoDB (two writes per AI call, estimated at about **$0.04/month** at 1,000 calls/day). Once the day's limit is reached, AI switches off until midnight Pacific time.
- **Optional family archive (not deployed):** Amplify Gen 3 managed Postgres and sign-in are included on the Basic plan ($0/month; unused backends pause after 7 days, and built-in sign-up emails are capped at 100 per AWS account, Region and UTC day).

## Deploy it

The order matters, because the site tells visitors who receives their words, and it learns that from the backend:

1. Deploy the backend with AWS SAM.
2. Open `/ai-service` on the new API. With AI on, it must name Google Gemini.
3. Set `VITE_KEEPSAKE_API_BASE_URL` to the API's address, then build and deploy the site.

The family archive is deployed separately, and needs the account owner's approval: see [Deploying it](docs/FAMILY_ARCHIVE.md#deploying-it).

[docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md) has the exact steps. It also covers costs, every API route, security, and what Google's terms require.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md). Keepsake is available under the [MIT License](LICENSE).
