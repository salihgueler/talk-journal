/**
 * The browser's speech recognition is not in TypeScript's DOM lib, so this file
 * declares the small part of it the app uses and wraps it in a restartable session.
 */

interface SpeechAlternative {
  readonly transcript: string;
}

interface SpeechResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechAlternative;
}

interface SpeechResultList {
  readonly length: number;
  readonly [index: number]: SpeechResult;
}

interface SpeechResultEvent extends Event {
  readonly resultIndex: number;
  readonly results: SpeechResultList;
}

interface SpeechErrorEvent extends Event {
  readonly error: string;
}

interface SpeechRecognizer extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognizerConstructor = new () => SpeechRecognizer;

interface SpeechWindow {
  SpeechRecognition?: SpeechRecognizerConstructor;
  webkitSpeechRecognition?: SpeechRecognizerConstructor;
}

function recognizerClass(): SpeechRecognizerConstructor | null {
  const w = window as unknown as SpeechWindow;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return recognizerClass() !== null;
}

export interface SpeechHandlers {
  /** A finished phrase. */
  onFinal(text: string): void;
  /** The phrase still being heard; empty string clears it. */
  onInterim(text: string): void;
  /** Permission denied or the service stopped for good. */
  onFatal(message: string): void;
}

/**
 * Starts recognition and keeps it running: browsers end a session after a
 * pause in speech, so `onend` restarts it until `stop()` is called.
 */
export function startSpeech(handlers: SpeechHandlers, lang: string): { stop(): void } {
  const Recognizer = recognizerClass();
  if (!Recognizer) {
    handlers.onFatal('Live transcript is not available in this browser.');
    return { stop() {} };
  }
  let active = true;
  let recognizer: SpeechRecognizer | null = null;

  const begin = () => {
    const r = new Recognizer();
    r.continuous = true;
    r.interimResults = true;
    r.lang = lang;
    r.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0]?.transcript.trim() ?? '';
        if (!text) continue;
        if (result.isFinal) handlers.onFinal(text);
        else interim += `${text} `;
      }
      handlers.onInterim(interim.trim());
    };
    r.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        active = false;
        handlers.onFatal('The browser blocked speech recognition, so there is no live transcript.');
      }
    };
    r.onend = () => {
      handlers.onInterim('');
      if (active) {
        // A short delay avoids a tight loop when the service ends immediately.
        window.setTimeout(() => active && begin(), 250);
      }
    };
    recognizer = r;
    try {
      r.start();
    } catch {
      // start() throws if a session is already running; the next onend retries.
    }
  };

  begin();
  return {
    stop() {
      active = false;
      recognizer?.stop();
    },
  };
}
