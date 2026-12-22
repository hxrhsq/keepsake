# Keepsake

> *Every object has a story. Every story deserves to be remembered.*

**Keepsake** is an English-first, mobile-first storytelling web application designed for users in the United States and Europe. Rather than acting as a generic chatbot, photo gallery, or formal interview questionnaire, Keepsake gives everyday personal objects a quiet first-person voice—inviting their owner into a natural conversation that becomes a personal story card.

---

## Core Journey

1. **Landing Page** — Introduces Keepsake with editorial object photography and an immediate path to begin.
2. **Choose an Object** — Upload a personal object photograph (with instant client-side preview & storage-friendly compression), enter any object name manually, or choose from eight curated sample objects (*Old Camera*, *Leather Jacket*, *Vinyl Record*, *Wristwatch*, *Coffee Mug*, *Postcard*, *Childhood Toy*, *Handwritten Letter*).
3. **The Object Speaks & Dynamic Conversation** — The selected object greets you in the first person with a subtle personality suited to its archetype and responds dynamically to the people, places, milestones, and emotional tone (warm, funny, ordinary, bittersweet, or complicated) in what you share—asking one thoughtful follow-up question at a time.
4. **Story Card & Editor** — Synthesizes your conversation into an editorial story card strictly grounded in the facts and words you provided—never inventing events, dates, people, places, or emotions. Every field (story title, object name, introduction, story prose, people, and places) is editable before and after saving.
5. **My Keepsakes** — A personal archival collection persisted locally in browser `localStorage`, complete with an inviting empty state and full story inspection, editing, and conversation resumption.

---

## Tech Stack

- **React 19** + **TypeScript**
- **Vite**
- **Custom Editorial CSS Design System** (`src/index.css`) — Warm cotton-rag ivory palette, subtle paper grain, `Newsreader` editorial serif + `Plus Jakarta Sans` interface typography
- **Lucide React** icons

---

## Project Structure

```text
keepsake/
├── public/
│   ├── favicon.svg
│   └── images/objects/          # Editorial still-life object photography
├── src/
│   ├── components/
│   │   ├── SiteHeader.tsx       # Minimal navigation & My Keepsakes counter
│   │   ├── LandingPage.tsx      # Page 1: Editorial hero & object preview
│   │   ├── ChooseObjectPage.tsx # Page 2: Photo upload, manual entry & sample objects
│   │   ├── ConversationPage.tsx # Page 3: First-person object dialogue
│   │   ├── StoryCardPage.tsx    # Page 4: Grounded story plate & inline editor
│   │   └── CollectionPage.tsx   # Page 5: My Keepsakes personal archive
│   ├── data/
│   │   └── sampleObjects.ts     # Curated Western object catalog & archetype inference
│   ├── services/
│   │   ├── aiEngine.ts          # StoryEngineProvider interface & LLM adapter boundary
│   │   ├── contextualSimulator.ts # Context-aware persona simulator & grounded prose weaver
│   │   ├── memoryExtractor.ts   # People, places, time markers & emotional tone analysis
│   │   └── storage.ts           # localStorage persistence & archival date formatting
│   ├── types/
│   │   └── keepsake.ts          # Core TypeScript domain interfaces
│   ├── utils/
│   │   └── imageUpload.ts       # Client-side image preview & canvas compression
│   ├── App.tsx
│   ├── index.css
│   └── main.tsx
└── README.md
```

---

## Getting Started

### Prerequisites

- **Node.js** 18+ (Node 22 recommended)
- **npm** 9+

### Installation & Local Development

```bash
cd /home/antigravity/keepsake
npm install
npm run dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`).

### Production Build & Typecheck

```bash
npm run build
npm run preview
```

---

## AI Architecture & Future Cloud / AWS Integration

UI components never generate conversation prompts or story text directly; they call the `StoryEngineProvider` interface defined in `src/types/keepsake.ts` and instantiated in `src/services/aiEngine.ts`:

- **Default Prototype Mode (`ContextualSimulatedEngine`)**: Runs 100% locally with zero API keys required. It analyzes user replies for people, relationships, geographic places, time markers, and emotional register, responds in character without repeating questions, and composes story prose strictly from the user's own words. The UI transparently labels this local prototype mode and never pretends cloud LLM generation or automated image recognition is active.
- **Future LLM / AWS Bedrock Integration (`RemoteLLMEngine`)**: Setting `VITE_KEEP_LLM_ENDPOINT` (and optional `VITE_KEEP_LLM_API_KEY`) switches `storyEngine` to `RemoteLLMEngine`, ready to connect to an AWS API Gateway + AWS Bedrock service (`/opening`, `/reply`, `/synthesize`) without modifying any React components.
