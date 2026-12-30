/**
 * Browser speech helpers built on the Web Speech API (speech recognition +
 * speech synthesis).
 *
 * Design rules:
 * - Every entry point degrades to a no-op when the browser lacks the API, so the
 *   UI can hide voice controls instead of crashing.
 * - Keepsake never records, stores or uploads audio. Recognition is performed by
 *   the browser vendor (Chrome/Edge use a cloud speech service), which is why the
 *   UI asks for consent before the first use.
 * - No DOM lib types are referenced, so the module can be unit-tested in Node.
 */

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface SpeechSynthesisLike {
  cancel(): void;
  speak(utterance: unknown): void;
}

export interface UtteranceLike {
  lang: string;
  rate: number;
  pitch: number;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export type UtteranceCtor = new (text: string) => UtteranceLike;

export interface SpeechSession {
  stop: () => void;
}

export interface StartSpeechOptions {
  language?: string;
  onTranscript: (transcript: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

export interface SpeakOptions {
  rate?: number;
  pitch?: number;
  onEnd?: () => void;
  onError?: () => void;
}

export interface NarrationStory {
  title: string;
  introduction: string;
  body: string;
  people?: string[];
  places?: string[];
  timePeriod?: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VOICE_CONSENT_KEY = 'keepsake.voice_consent.v1';

function readGlobal<T>(key: string): T | undefined {
  const scope = globalThis as unknown as Record<string, unknown>;
  const value = scope[key];
  if (value === undefined || value === null) return undefined;
  return value as T;
}

/** Standard constructor first, then the WebKit-prefixed one used by Safari. */
export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const standard = readGlobal<unknown>('SpeechRecognition');
  if (typeof standard === 'function') return standard as SpeechRecognitionCtor;

  const webkit = readGlobal<unknown>('webkitSpeechRecognition');
  if (typeof webkit === 'function') return webkit as SpeechRecognitionCtor;

  return null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  const synth = readGlobal<unknown>('speechSynthesis');
  const utterance = readGlobal<unknown>('SpeechSynthesisUtterance');
  return typeof synth === 'object' && typeof utterance === 'function';
}

export function getDefaultSpeechLanguage(): string {
  const nav = readGlobal<{ language?: unknown }>('navigator');
  const language = nav?.language;
  if (typeof language === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)) {
    return language;
  }
  return 'en-US';
}

/**
 * Language used for read-aloud. Reading follows the language of the page text
 * (the app's UI language), not the browser locale — otherwise a zh-CN browser
 * would read English cards with a Chinese voice.
 */
export function getNarrationLanguage(): string {
  const doc = readGlobal<{ documentElement?: { lang?: unknown } }>('document');
  const lang = doc?.documentElement?.lang;
  if (typeof lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) {
    return lang;
  }
  return 'en-US';
}

export function describeSpeechError(code?: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked. Allow the microphone for this site, then try again.';
    case 'no-speech':
      return 'I did not catch anything. Try speaking again.';
    case 'audio-capture':
      return 'No microphone was found on this device.';
    case 'network':
      return 'Speech recognition needs a network connection in this browser.';
    case 'aborted':
      return 'Recording stopped.';
    default:
      return 'Speech recognition is unavailable right now. You can keep typing.';
  }
}

/**
 * Starts a continuous recognition session.
 *
 * `onTranscript` is called with the text of the current utterance only:
 * - interim text arrives with `isFinal === false` and may be replaced;
 * - final text arrives once per utterance with `isFinal === true` and is never
 *   repeated, so the caller can safely append it to the input box.
 */
export function createSpeechSession(options: StartSpeechOptions): SpeechSession | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;

  let recognition: SpeechRecognitionLike;
  try {
    recognition = new Ctor();
  } catch {
    return null;
  }

  let deliveredFinals = 0;

  recognition.lang = options.language ?? getDefaultSpeechLanguage();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: SpeechRecognitionEventLike) => {
    const finals: string[] = [];
    let interim = '';

    for (let i = 0; i < event.results.length; i += 1) {
      const result = event.results[i];
      const alternative = result?.[0];
      if (!alternative) continue;
      if (result.isFinal) {
        finals.push(alternative.transcript.trim());
      } else {
        interim += alternative.transcript;
      }
    }

    const newFinals = finals.slice(deliveredFinals).filter(Boolean);
    deliveredFinals = finals.length;

    if (newFinals.length > 0) {
      options.onTranscript(newFinals.join(' '), true);
    }
    if (interim.trim()) {
      options.onTranscript(interim.trim(), false);
    }
  };

  recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
    options.onError?.(describeSpeechError(event?.error));
  };

  recognition.onend = () => {
    options.onEnd?.();
  };

  try {
    recognition.start();
  } catch {
    options.onError?.(describeSpeechError());
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Already stopped — nothing to do.
      }
    },
  };
}

/** Appends a spoken chunk to the text already in the input box. */
export function mergeTranscript(base: string, transcript: string): string {
  const tail = transcript.trim();
  if (!tail) return base;
  const head = base.replace(/\s+$/, '');
  if (!head) return tail;
  return `${head} ${tail}`;
}

/** Speaks text aloud, cancelling anything already playing. Returns false when unsupported. */
export function speakText(text: string, options: SpeakOptions = {}): boolean {
  const synth = readGlobal<SpeechSynthesisLike>('speechSynthesis');
  const Utterance = readGlobal<UtteranceCtor>('SpeechSynthesisUtterance');
  if (!synth || typeof Utterance !== 'function') return false;

  const trimmed = text.trim();
  if (!trimmed) return false;

  try {
    synth.cancel();
    const utterance = new Utterance(trimmed);
    utterance.lang = getNarrationLanguage();
    utterance.rate = options.rate ?? 0.95;
    utterance.pitch = options.pitch ?? 1;
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = () => options.onError?.();
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  const synth = readGlobal<SpeechSynthesisLike>('speechSynthesis');
  if (!synth) return;
  try {
    synth.cancel();
  } catch {
    // Ignore: nothing is playing.
  }
}

/** Builds the plain text read aloud for a finished story card. */
export function buildCardNarration(story: NarrationStory): string {
  const parts: string[] = [];

  const title = story.title.trim();
  if (title) parts.push(title.endsWith('.') ? title : `${title}.`);

  const introduction = story.introduction.trim();
  if (introduction) parts.push(introduction);

  const body = story.body.trim();
  if (body) parts.push(body);

  const people = (story.people ?? []).map((p) => p.trim()).filter(Boolean);
  if (people.length > 0) parts.push(`People mentioned: ${people.join(', ')}.`);

  const places = (story.places ?? []).map((p) => p.trim()).filter(Boolean);
  if (places.length > 0) parts.push(`Places mentioned: ${places.join(', ')}.`);

  const timePeriod = (story.timePeriod ?? '').trim();
  if (timePeriod) parts.push(`Time period: ${timePeriod}.`);

  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function hasVoiceConsent(): boolean {
  try {
    const storage = readGlobal<StorageLike>('localStorage');
    return storage?.getItem(VOICE_CONSENT_KEY) === 'yes';
  } catch {
    return false;
  }
}

export function grantVoiceConsent(): void {
  try {
    readGlobal<StorageLike>('localStorage')?.setItem(VOICE_CONSENT_KEY, 'yes');
  } catch {
    // Private mode or blocked storage: consent stays per-session only.
  }
}
