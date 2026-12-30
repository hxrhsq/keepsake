import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCardNarration,
  createSpeechSession,
  describeSpeechError,
  getDefaultSpeechLanguage,
  getNarrationLanguage,
  getSpeechRecognitionCtor,
  grantVoiceConsent,
  hasVoiceConsent,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mergeTranscript,
  speakText,
  stopSpeaking,
} from '../src/services/speech';
import type {
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionResultLike,
} from '../src/services/speech';

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static nextStartThrows = false;
  static nextStopThrows = false;

  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
  onend: (() => void) | null = null;
  started = 0;
  stopped = 0;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start(): void {
    if (FakeRecognition.nextStartThrows) throw new Error('start failed');
    this.started += 1;
  }

  stop(): void {
    if (FakeRecognition.nextStopThrows) throw new Error('already stopped');
    this.stopped += 1;
  }
}

class FakeUtterance {
  static instances: FakeUtterance[] = [];

  lang = '';
  rate = 1;
  pitch = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  text: string;

  constructor(text: string) {
    this.text = text;
    FakeUtterance.instances.push(this);
  }
}

function makeResult(transcript: string, isFinal: boolean): SpeechRecognitionResultLike {
  return { isFinal, length: 1, 0: { transcript } };
}

function emitResults(
  recognition: FakeRecognition,
  entries: Array<{ transcript: string; isFinal: boolean }>,
): void {
  recognition.onresult?.({
    resultIndex: 0,
    results: entries.map((entry) => makeResult(entry.transcript, entry.isFinal)),
  });
}

function lastRecognition(): FakeRecognition {
  const instance = FakeRecognition.instances.at(-1);
  if (!instance) throw new Error('no recognition instance was created');
  return instance;
}

function lastUtterance(): FakeUtterance {
  const instance = FakeUtterance.instances.at(-1);
  if (!instance) throw new Error('no utterance was created');
  return instance;
}

beforeEach(() => {
  FakeRecognition.instances = [];
  FakeRecognition.nextStartThrows = false;
  FakeRecognition.nextStopThrows = false;
  FakeUtterance.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('speech support detection', () => {
  it('reports no support when the browser exposes nothing', () => {
    vi.stubGlobal('navigator', {});
    expect(isSpeechRecognitionSupported()).toBe(false);
    expect(isSpeechSynthesisSupported()).toBe(false);
    expect(getSpeechRecognitionCtor()).toBeNull();
  });

  it('accepts the WebKit-prefixed recognition constructor', () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    expect(isSpeechRecognitionSupported()).toBe(true);
    expect(getSpeechRecognitionCtor()).toBe(FakeRecognition);
  });

  it('prefers the standard constructor when both exist', () => {
    class StandardRecognition extends FakeRecognition {}
    vi.stubGlobal('SpeechRecognition', StandardRecognition);
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    expect(getSpeechRecognitionCtor()).toBe(StandardRecognition);
  });

  it('requires both the synthesiser and the utterance class', () => {
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
    expect(isSpeechSynthesisSupported()).toBe(false);

    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    expect(isSpeechSynthesisSupported()).toBe(true);
  });

  it('resolves the language from the browser and falls back to en-US', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    expect(getDefaultSpeechLanguage()).toBe('zh-CN');

    vi.stubGlobal('navigator', { language: 'not a language tag' });
    expect(getDefaultSpeechLanguage()).toBe('en-US');

    vi.stubGlobal('navigator', {});
    expect(getDefaultSpeechLanguage()).toBe('en-US');
  });

  it('reads aloud in the page language rather than the browser locale', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    vi.stubGlobal('document', { documentElement: { lang: 'en' } });
    expect(getNarrationLanguage()).toBe('en');

    vi.stubGlobal('document', { documentElement: { lang: 'not a tag' } });
    expect(getNarrationLanguage()).toBe('en-US');

    vi.stubGlobal('document', {});
    expect(getNarrationLanguage()).toBe('en-US');
  });
});

describe('speech recognition session', () => {
  it('returns null when recognition is unsupported', () => {
    const onTranscript = vi.fn();
    expect(createSpeechSession({ onTranscript })).toBeNull();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('starts a continuous, interim session in the resolved language', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    vi.stubGlobal('navigator', { language: 'en-GB' });

    const session = createSpeechSession({ onTranscript: vi.fn() });
    const recognition = lastRecognition();

    expect(session).not.toBeNull();
    expect(recognition.started).toBe(1);
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(recognition.maxAlternatives).toBe(1);
    expect(recognition.lang).toBe('en-GB');

    session?.stop();
    expect(recognition.stopped).toBe(1);
  });

  it('honours an explicit language override', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    vi.stubGlobal('navigator', { language: 'en-GB' });
    createSpeechSession({ language: 'zh-TW', onTranscript: vi.fn() });
    expect(lastRecognition().lang).toBe('zh-TW');
  });

  it('delivers interim text without committing it', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    const onTranscript = vi.fn();
    createSpeechSession({ onTranscript });

    emitResults(lastRecognition(), [{ transcript: 'my dad', isFinal: false }]);
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenLastCalledWith('my dad', false);
  });

  it('delivers every final utterance exactly once', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    const onTranscript = vi.fn();
    createSpeechSession({ onTranscript });
    const recognition = lastRecognition();

    emitResults(recognition, [{ transcript: 'my dad', isFinal: false }]);
    emitResults(recognition, [{ transcript: 'my dad gave me this watch', isFinal: true }]);
    expect(onTranscript).toHaveBeenLastCalledWith('my dad gave me this watch', true);

    // Results keep accumulating in the same session; the first final must not repeat.
    emitResults(recognition, [
      { transcript: 'my dad gave me this watch', isFinal: true },
      { transcript: 'in Portland', isFinal: true },
    ]);
    expect(onTranscript).toHaveBeenLastCalledWith('in Portland', true);

    const finalCalls = onTranscript.mock.calls.filter((call) => call[1] === true);
    expect(finalCalls).toHaveLength(2);
  });

  it('reports a final and a following interim in the same event', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    const onTranscript = vi.fn();
    createSpeechSession({ onTranscript });

    emitResults(lastRecognition(), [
      { transcript: 'first sentence', isFinal: true },
      { transcript: 'second one', isFinal: false },
    ]);

    expect(onTranscript).toHaveBeenNthCalledWith(1, 'first sentence', true);
    expect(onTranscript).toHaveBeenNthCalledWith(2, 'second one', false);
  });

  it('surfaces errors and session end through callbacks', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    const onError = vi.fn();
    const onEnd = vi.fn();
    createSpeechSession({ onTranscript: vi.fn(), onError, onEnd });
    const recognition = lastRecognition();

    recognition.onerror?.({ error: 'not-allowed' });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Microphone access was blocked'));

    recognition.onend?.();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('returns null and reports an error when start() throws', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    FakeRecognition.nextStartThrows = true;

    const onError = vi.fn();
    const session = createSpeechSession({ onTranscript: vi.fn(), onError });

    expect(session).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('never throws when stop() fails', () => {
    vi.stubGlobal('SpeechRecognition', FakeRecognition);
    const session = createSpeechSession({ onTranscript: vi.fn() });
    FakeRecognition.nextStopThrows = true;
    expect(() => session?.stop()).not.toThrow();
  });
});

describe('speech error messages', () => {
  it('maps known codes to plain language', () => {
    expect(describeSpeechError('not-allowed')).toContain('Microphone access was blocked');
    expect(describeSpeechError('service-not-allowed')).toContain('Microphone access was blocked');
    expect(describeSpeechError('no-speech')).toContain('did not catch anything');
    expect(describeSpeechError('audio-capture')).toContain('No microphone');
    expect(describeSpeechError('network')).toContain('network connection');
    expect(describeSpeechError('aborted')).toContain('stopped');
  });

  it('falls back to a typing-friendly message', () => {
    expect(describeSpeechError('something-new')).toContain('keep typing');
    expect(describeSpeechError(undefined)).toContain('keep typing');
  });
});

describe('transcript merging', () => {
  it('appends spoken text to what is already typed', () => {
    expect(mergeTranscript('', 'hello there')).toBe('hello there');
    expect(mergeTranscript('My dad', 'gave me this')).toBe('My dad gave me this');
    expect(mergeTranscript('My dad   ', 'gave me this')).toBe('My dad gave me this');
  });

  it('keeps the base text when there is nothing new to add', () => {
    expect(mergeTranscript('My dad', '   ')).toBe('My dad');
    expect(mergeTranscript('', '')).toBe('');
  });
});

describe('speech synthesis', () => {
  it('speaks trimmed text after cancelling previous playback', () => {
    const cancel = vi.fn();
    const speak = vi.fn();
    vi.stubGlobal('speechSynthesis', { cancel, speak });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('navigator', { language: 'en-US' });

    const onEnd = vi.fn();
    const started = speakText('  Hello there  ', { rate: 0.9, onEnd });

    expect(started).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);

    const utterance = lastUtterance();
    expect(utterance.text).toBe('Hello there');
    expect(utterance.lang).toBe('en-US');
    expect(utterance.rate).toBe(0.9);
    expect(utterance.pitch).toBe(1);
    expect(speak).toHaveBeenCalledWith(utterance);

    utterance.onend?.();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('uses a slightly slower default rate for comfort', () => {
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('navigator', {});

    speakText('Hello');
    expect(lastUtterance().rate).toBe(0.95);
  });

  it('uses the page language for the utterance even when the browser locale differs', () => {
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    vi.stubGlobal('document', { documentElement: { lang: 'en' } });

    speakText('Hello');
    expect(lastUtterance().lang).toBe('en');
  });

  it('reports failure through onError', () => {
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const onError = vi.fn();
    speakText('Hello', { onError });
    lastUtterance().onerror?.();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('does nothing for empty text or missing support', () => {
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: vi.fn() });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    expect(speakText('   ')).toBe(false);

    vi.unstubAllGlobals();
    expect(speakText('Hello')).toBe(false);
  });

  it('returns false when the synthesiser throws', () => {
    vi.stubGlobal('speechSynthesis', {
      cancel: vi.fn(),
      speak: () => {
        throw new Error('no voices');
      },
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    expect(speakText('Hello')).toBe(false);
  });

  it('stops playback safely', () => {
    const cancel = vi.fn();
    vi.stubGlobal('speechSynthesis', { cancel, speak: vi.fn() });
    stopSpeaking();
    expect(cancel).toHaveBeenCalledTimes(1);

    vi.stubGlobal('speechSynthesis', {
      cancel: () => {
        throw new Error('boom');
      },
      speak: vi.fn(),
    });
    expect(() => stopSpeaking()).not.toThrow();

    vi.unstubAllGlobals();
    expect(() => stopSpeaking()).not.toThrow();
  });
});

describe('card narration text', () => {
  it('reads title, story and index details in order', () => {
    const text = buildCardNarration({
      title: 'The watch that kept time',
      introduction: 'A watch with a story.',
      body: 'My dad gave me this watch.\n\nIt still ticks.',
      people: ['My dad'],
      places: ['Portland'],
      timePeriod: '2015',
    });

    expect(text).toBe(
      'The watch that kept time. A watch with a story. My dad gave me this watch. It still ticks. People mentioned: My dad. Places mentioned: Portland. Time period: 2015.',
    );
  });

  it('skips empty sections and does not double the title punctuation', () => {
    expect(
      buildCardNarration({
        title: 'Already titled.',
        introduction: '   ',
        body: 'Body text.',
        people: [],
        places: [' '],
      }),
    ).toBe('Already titled. Body text.');
  });
});

describe('voice consent', () => {
  it('stores and reads the one-time consent flag', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });

    expect(hasVoiceConsent()).toBe(false);
    grantVoiceConsent();
    expect(hasVoiceConsent()).toBe(true);
    expect(store.get('keepsake.voice_consent.v1')).toBe('yes');
  });

  it('treats blocked storage as no consent and never throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });

    expect(hasVoiceConsent()).toBe(false);
    expect(() => grantVoiceConsent()).not.toThrow();
  });

  it('reports no consent when storage is absent', () => {
    expect(hasVoiceConsent()).toBe(false);
    expect(() => grantVoiceConsent()).not.toThrow();
  });
});
