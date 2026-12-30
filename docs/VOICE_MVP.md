# Voice MVP — Speak Your Answers & Read Aloud

Zero-cost voice support built only on the browser's Web Speech API. There is no
backend change, no audio storage, no new dependency and no telemetry.

## What was added

| Surface | Control | Behaviour |
| --- | --- | --- |
| Interview (`ConversationPage`) | **Speak** / **Stop** button next to the answer box | Dictate an answer. Interim words appear in the box as you talk; final phrases are appended once and stay editable before you press **Send**. |
| Interview | **Read questions aloud** toggle (left rail) | Each new object question is spoken once, automatically. Turning the toggle off stops playback immediately. |
| Story card (`StoryCardPage`) | **Read aloud** / **Stop reading** | Reads title, introduction, body, then "People mentioned", "Places mentioned" and "Time period" when present. |

Both controls are hidden when the browser does not expose the matching API, so
the app never shows a button that cannot work.

## Browser support (honest)

| Capability | Chrome / Edge | Safari | Firefox |
| --- | --- | --- | --- |
| Speech recognition (`SpeechRecognition` / `webkitSpeechRecognition`) | Yes (cloud service) | Partial (`webkitSpeechRecognition`, needs a user gesture, quality varies) | No |
| Speech synthesis (`speechSynthesis`) | Yes | Yes | Yes |

When recognition is missing the **Speak** button is not rendered and typing is
unchanged. When synthesis is missing, both read-aloud controls are not rendered.

## Privacy

- Keepsake never records, stores or uploads audio, and adds no analytics.
- Speech recognition is performed by the browser vendor. In Chrome and Edge the
  audio is sent to Google's speech service; Safari uses Apple's. This is a
  browser behaviour Keepsake cannot change, which is why the first tap on
  **Speak** shows a plain-language notice and requires **Start speaking** before
  the microphone is used. The acknowledgement is stored once in `localStorage`
  (`keepsake.voice_consent.v1`) and can be cleared with site data.
- If `localStorage` is blocked, consent is treated as not granted and the notice
  is shown again.

## Behaviour details

- **Interim vs. final text.** Interim transcripts are shown but never committed.
  Each final utterance is delivered exactly once (results that stay in the
  session's result list are not replayed), then appended to the text already in
  the box with a single space.
- **Typing while recording.** Editing the box during a recording re-anchors the
  spoken text, so later phrases are appended after your edit.
- **Stopping.** The session stops when you press **Stop**, when you press
  **Send**, when recognition errors, or when you leave the page. Text already in
  the box is never discarded.
- **Errors** are shown as a short line under the composer and never block typing:
  blocked microphone, no speech detected, no microphone device, network required,
  or a generic "keep typing" fallback.
- **Read-aloud** cancels any previous utterance before speaking, plays each
  object question at most once per message id, and stops on unmount, on card
  switch, and when you start editing a card.
- **Languages.** Recognition follows `navigator.language` (you speak your own
  language). Read-aloud follows the page language (`<html lang>`), so an English
  card is not read by a Chinese voice on a `zh-CN` browser.
- **Rate.** Read-aloud defaults to `0.95` for a calmer pace; recognition uses one
  alternative and continuous mode.

## Not included (deliberately)

- No server-side transcription, no audio files in exports, no wake word.
- No voice picker, no per-message replay, no speed control in the UI.
- No offline speech model.
- No telemetry or usage metrics of any kind.

## Verification

- `tests/voiceMvp.test.ts` (31 tests) covers support detection, constructor
  preference, language resolution, interim/final delivery without duplication,
  error and end callbacks, start/stop failures, transcript merging, synthesis
  cancel/speak ordering, narration text, and consent storage (including blocked
  storage).
- Manual browser checks on the built app: consent notice, blocked-microphone
  message, interim → final append into the answer box, stop on send, read-aloud
  toggle state, card narration text captured from `speechSynthesis.speak`, and
  no console warnings or errors.
- **Not verified here:** real microphone dictation on physical devices, Safari
  and Firefox behaviour, and audible voice quality — this environment has no
  microphone permission and no audio output.
