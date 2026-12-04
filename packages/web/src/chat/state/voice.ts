/**
 * Voice dictation for the composer, by the engine the hub's dictation role says (`ChatCapabilities.dictation`):
 * - `model` whose model streams (`dictation.streaming` `live` or `text`): stream the microphone to the hub as 24 kHz
 *   PCM while the person speaks (`dictate`), the text heard coming back as it is heard (`StreamedDictation`, over a
 *   `PcmSource`; the browser's is `MicrophonePcm`, an AudioWorklet);
 * - `model` otherwise: record from the microphone, upload the clip, and have the hub transcribe it with the dictation
 *   model (`RecordedDictation`, over a `Recorder`; the browser's is `MediaRecorderSource`);
 * - `browser`: the browser's own speech recognition, no model call (`SpeechDictation`, over a `SpeechRecognizer`).
 * Each is a `Dictation`, so `VoiceStore` runs them the same way and tests use fakes of each. Engines that hear as the
 * person speaks report the text so far (`VoiceStore.heard`), which the composer shows until it is finalised on stop.
 */
import { DICTATION_SAMPLE_RATE, type ChatCapabilities, type ContentRef, type DictationAudio, type DictationHeard } from '@fnloom/core';
import { ref } from 'vue';
import { problemText } from '../../state/problems.ts';
import type { ChatApi } from '../api.ts';

/** The dictation engines, as the hub names them. */
export type DictationEngineName = NonNullable<ChatCapabilities['dictation']>['engine'];

/** How this browser dictates: an engine, or the model engine streaming (`stream`, for a model that streams). */
export type DictationMode = DictationEngineName | 'stream';

/** The way to dictate for the hub's dictation setting: `stream` when the model engine's model streams. */
export function dictationMode(dictation: Pick<NonNullable<ChatCapabilities['dictation']>, 'engine' | 'streaming'>): DictationMode {
  return dictation.engine === 'model' && (dictation.streaming === 'live' || dictation.streaming === 'text') ? 'stream' : dictation.engine;
}

/** One way of turning speech into text: start listening, then stop for the text (or cancel for none). */
export interface Dictation {
  /**
   * Start listening; `heard` hears the text so far while the person speaks, where the engine knows it. Rejects with a
   * `NotAllowedError` DOMException when the microphone is refused.
   */
  start(language?: string, heard?: (text: string) => void): Promise<void>;
  /** Stop and give the text heard. */
  stop(): Promise<string>;
  /** Stop and throw away what was heard. */
  cancel(): void;
}

// ─── The model engine: record, upload, transcribe ─────────────────────────────

/** A microphone that records one clip at a time. */
export interface Recorder {
  /** Start recording. Rejects with a `NotAllowedError` DOMException when permission is denied. */
  start(): Promise<void>;
  /** Stop and return the clip. */
  stop(): Promise<Blob>;
  /** Stop and throw the clip away. */
  cancel(): void;
}

/** Records with the browser's `MediaRecorder`. */
export class MediaRecorderSource implements Recorder {
  #recorder: MediaRecorder | undefined;
  #chunks: Blob[] = [];

  /** Whether this browser can record. */
  static available(): boolean {
    return typeof navigator !== 'undefined' && 'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined';
  }

  async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.#chunks = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (event) => { if (event.data.size > 0) { this.#chunks.push(event.data); } };
    recorder.start();
    this.#recorder = recorder;
  }

  stop(): Promise<Blob> {
    const recorder = this.#recorder;
    if (recorder === undefined) { return Promise.reject(new Error('Not recording.')); }
    return new Promise((resolve) => {
      recorder.onstop = () => {
        for (const track of recorder.stream.getTracks()) { track.stop(); }
        resolve(new Blob(this.#chunks, { type: recorder.mimeType === '' ? 'audio/webm' : recorder.mimeType }));
      };
      recorder.stop();
      this.#recorder = undefined;
    });
  }

  cancel(): void {
    const recorder = this.#recorder;
    if (recorder === undefined) { return; }
    recorder.onstop = () => { for (const track of recorder.stream.getTracks()) { track.stop(); } };
    recorder.stop();
    this.#recorder = undefined;
  }
}

/** Dictation by the hub's dictation model: the clip is uploaded and transcribed by the hub (one model call). */
export class RecordedDictation implements Dictation {
  readonly #recorder: Recorder;
  readonly #upload: (clip: Blob) => Promise<ContentRef>;
  readonly #api: Pick<ChatApi, 'transcribe'>;

  constructor(recorder: Recorder, upload: (clip: Blob) => Promise<ContentRef>, api: Pick<ChatApi, 'transcribe'>) {
    this.#recorder = recorder;
    this.#upload = upload;
    this.#api = api;
  }

  start(): Promise<void> {
    return this.#recorder.start();
  }

  async stop(): Promise<string> {
    const clip = await this.#recorder.stop();
    const audio = await this.#upload(clip);
    return (await this.#api.transcribe.call({ audio })).text;
  }

  cancel(): void {
    this.#recorder.cancel();
  }
}

// ─── The model engine, streaming: PCM to the hub while the person speaks ──────

/** A microphone that gives 16-bit mono PCM at `DICTATION_SAMPLE_RATE` in pieces while it records. */
export interface PcmSource {
  /** Start recording; each piece goes to `piece`. Rejects with a `NotAllowedError` DOMException when refused. */
  start(piece: (pcm: Uint8Array) => void): Promise<void>;
  /** Stop, once the last piece has gone to `piece`. */
  stop(): Promise<void>;
  /** Stop at once. */
  cancel(): void;
}

/** The microphone through an AudioWorklet (`public/pcm-worklet.js`) that resamples it to `DICTATION_SAMPLE_RATE` PCM. */
export class MicrophonePcm implements PcmSource {
  #context: AudioContext | undefined;
  #stream: MediaStream | undefined;
  #node: AudioWorkletNode | undefined;

  /** Whether this browser can stream the microphone as PCM. */
  static available(): boolean {
    return typeof navigator !== 'undefined' && 'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function'
      && typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined';
  }

  async start(piece: (pcm: Uint8Array) => void): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const context = new AudioContext();
    try {
      await context.audioWorklet.addModule('/pcm-worklet.js');
      const node = new AudioWorkletNode(context, 'pcm-capture', { processorOptions: { rate: DICTATION_SAMPLE_RATE }, numberOfInputs: 1, numberOfOutputs: 0 });
      node.port.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data instanceof ArrayBuffer) { piece(new Uint8Array(event.data)); }
      };
      context.createMediaStreamSource(stream).connect(node);
      this.#node = node;
    } catch (error) {
      for (const track of stream.getTracks()) { track.stop(); }
      void context.close();
      throw error;
    }
    this.#context = context;
    this.#stream = stream;
  }

  async stop(): Promise<void> {
    const node = this.#node;
    if (node !== undefined) {
      const pieces = node.port.onmessage;
      const flushed = new Promise<void>((resolve) => {
        node.port.onmessage = (event: MessageEvent<unknown>) => {
          if (event.data === 'flushed') { resolve(); return; }
          pieces?.call(node.port, event);
        };
      });
      node.port.postMessage('flush');
      // a context that no longer runs never answers: don't wait on it for long
      await Promise.race([flushed, new Promise((resolve) => { setTimeout(resolve, 500); })]);
    }
    this.cancel();
  }

  cancel(): void {
    for (const track of this.#stream?.getTracks() ?? []) { track.stop(); }
    if (this.#node !== undefined) { this.#node.port.onmessage = null; }
    void this.#context?.close();
    this.#context = undefined;
    this.#stream = undefined;
    this.#node = undefined;
  }
}

/** Pieces pushed in, read out in order as an async iterable that ends when `end` is called. */
export class Pieces<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  #ended = false;
  #wake: (() => void) | undefined;

  push(item: T): void {
    if (this.#ended) { return; }
    this.#items.push(item);
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      const item = this.#items.shift();
      if (item !== undefined) { yield item; continue; }
      if (this.#ended) { return; }
      await new Promise<void>((resolve) => { this.#wake = resolve; });
      this.#wake = undefined;
    }
  }
}

/** Base64 of some bytes. */
export function base64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) { text += String.fromCharCode(...bytes.subarray(at, at + 0x8000)); }
  return btoa(text);
}

/** The dictation call: PCM pieces in, what was heard out (`ChatApi.dictate`). */
export type DictateCall = (stream: AsyncIterable<DictationAudio>, signal: AbortSignal) => AsyncIterable<DictationHeard>;

/**
 * Dictation by a dictation model that streams: the microphone goes to the hub as PCM while the person speaks, and
 * what the model has heard comes back as it hears it (a live model) or once the recording ends; one model call.
 */
export class StreamedDictation implements Dictation {
  readonly #source: PcmSource;
  readonly #dictate: DictateCall;
  #pieces: Pieces<DictationAudio> | undefined;
  #abort: AbortController | undefined;
  #result: Promise<string> | undefined;

  constructor(source: PcmSource, dictate: DictateCall) {
    this.#source = source;
    this.#dictate = dictate;
  }

  async start(_language?: string, heard?: (text: string) => void): Promise<void> {
    const pieces = new Pieces<DictationAudio>();
    await this.#source.start((pcm) => { pieces.push({ pcm: base64(pcm) }); });
    const abort = new AbortController();
    this.#pieces = pieces;
    this.#abort = abort;
    const result = (async () => {
      let text = '';
      for await (const item of this.#dictate(pieces, abort.signal)) {
        if (item.type === 'heard') { heard?.(item.text); } else { text = item.text; }
      }
      return text;
    })();
    // a failure shows when the person stops
    result.catch(() => undefined);
    this.#result = result;
  }

  async stop(): Promise<string> {
    const result = this.#result;
    if (result === undefined) { throw new Error('Not recording.'); }
    this.#result = undefined;
    await this.#source.stop();
    this.#pieces?.end();
    return result;
  }

  cancel(): void {
    this.#source.cancel();
    this.#pieces?.end();
    this.#abort?.abort();
    this.#result = undefined;
  }
}

// ─── The browser engine: its speech recognition ───────────────────────────────

/** What dictation needs of the browser's speech recognition (the Web Speech API's `SpeechRecognition`). */
export interface SpeechRecognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { readonly results: ArrayLike<ArrayLike<{ readonly transcript: string }> & { readonly isFinal: boolean }> }) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** Makes a speech recognizer. */
export type SpeechRecognizerFactory = () => SpeechRecognizer;

/** The browser's speech recognition, where it has one (`SpeechRecognition`, or WebKit's prefixed one). */
export function browserSpeech(win: Window): SpeechRecognizerFactory | undefined {
  const made: unknown = Reflect.get(win, 'SpeechRecognition') ?? Reflect.get(win, 'webkitSpeechRecognition');
  if (typeof made !== 'function') { return undefined; }
  return () => {
    const recognizer: unknown = Reflect.construct(made, []);
    if (!isRecognizer(recognizer)) { throw new Error('This browser’s speech recognition is not usable.'); }
    return recognizer;
  };
}

function isRecognizer(value: unknown): value is SpeechRecognizer {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'start') === 'function' && typeof Reflect.get(value, 'stop') === 'function';
}

/** The speech errors that mean the microphone was refused. */
const REFUSED = new Set(['not-allowed', 'service-not-allowed']);

/** Dictation by the browser's speech recognition: no upload and no model call. */
export class SpeechDictation implements Dictation {
  readonly #make: SpeechRecognizerFactory;
  #recognizer: SpeechRecognizer | undefined;
  #heard: string[] = [];
  #error: string | undefined;
  #ended: (() => void) | undefined;

  constructor(make: SpeechRecognizerFactory) {
    this.#make = make;
  }

  start(language?: string, heard?: (text: string) => void): Promise<void> {
    const recognizer = this.#make();
    this.#heard = [];
    this.#error = undefined;
    recognizer.lang = language ?? '';
    recognizer.continuous = true;
    // the guesses as the person speaks, for the composer to show; only final results are kept
    recognizer.interimResults = heard !== undefined;
    recognizer.onresult = (event) => {
      const results = Array.from(event.results);
      this.#heard = results.filter((result) => result.isFinal).map((result) => result[0]?.transcript.trim() ?? '');
      heard?.(results.map((result) => result[0]?.transcript.trim() ?? '').filter((part) => part !== '').join(' '));
    };
    recognizer.onend = () => { this.#ended?.(); };
    return new Promise((resolve, reject) => {
      recognizer.onerror = (event) => {
        this.#error = event.error;
        if (REFUSED.has(event.error)) { reject(new DOMException('The microphone is blocked.', 'NotAllowedError')); }
      };
      recognizer.start();
      this.#recognizer = recognizer;
      resolve();
    });
  }

  stop(): Promise<string> {
    const recognizer = this.#recognizer;
    if (recognizer === undefined) { return Promise.reject(new Error('Not listening.')); }
    this.#recognizer = undefined;
    return new Promise((resolve, reject) => {
      this.#ended = () => {
        this.#ended = undefined;
        if (this.#error !== undefined && this.#error !== 'no-speech' && this.#heard.length === 0) { reject(new Error(`Speech recognition failed (${this.#error}).`)); return; }
        resolve(this.#heard.filter((part) => part !== '').join(' '));
      };
      recognizer.stop();
    });
  }

  cancel(): void {
    this.#ended = undefined;
    this.#recognizer?.abort();
    this.#recognizer = undefined;
  }
}

// ─── The store ────────────────────────────────────────────────────────────────

/** Where dictation is. */
export type VoiceState = 'idle' | 'recording' | 'transcribing' | 'denied' | 'failed';

/** The ways this browser can dictate (one it can't is left out). */
export type DictationEngines = Partial<Record<DictationMode, Dictation>>;

/** Dictation for the composer, by whichever engine the hub picked. */
export class VoiceStore {
  readonly #engines: DictationEngines;
  readonly #clock: () => number;
  #active: Dictation | undefined;

  readonly state = ref<VoiceState>('idle');
  /** When recording started, for the elapsed time. */
  readonly startedAt = ref(0);
  readonly problem = ref('');
  /** What has been heard so far while recording, where the engine knows it (finalised on stop). */
  readonly heard = ref('');

  constructor(engines: DictationEngines, clock: () => number = Date.now) {
    this.#engines = engines;
    this.#clock = clock;
  }

  /** Whether this browser can dictate this way (streaming falls back to recording a clip). */
  can(mode: DictationMode): boolean {
    return this.#engine(mode) !== undefined;
  }

  /** The dictation for a way, a browser that can't stream recording a clip instead. */
  #engine(mode: DictationMode): Dictation | undefined {
    return this.#engines[mode] ?? (mode === 'stream' ? this.#engines.model : undefined);
  }

  /** Start listening this way (in a BCP 47 language, when the hub's role names one). */
  async start(engine: DictationMode, language?: string): Promise<void> {
    if (this.state.value === 'recording' || this.state.value === 'transcribing') { return; }
    this.problem.value = '';
    this.heard.value = '';
    const dictation = this.#engine(engine);
    if (dictation === undefined) {
      this.state.value = 'failed';
      this.problem.value = engine === 'browser' ? 'This browser can’t recognise speech. An admin can switch dictation to a model.' : 'This browser can’t record audio.';
      return;
    }
    try {
      this.#active = dictation;
      await dictation.start(language, (text) => { if (this.#active === dictation) { this.heard.value = text; } });
      this.startedAt.value = this.#clock();
      this.state.value = 'recording';
    } catch (error) {
      this.#active = undefined;
      const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
      this.state.value = denied ? 'denied' : 'failed';
      this.problem.value = denied
        ? 'The microphone is blocked. Allow it in your browser’s site settings to dictate.'
        : "Couldn't start the microphone.";
    }
  }

  /** Stop and turn what was heard into text; resolves with the text (undefined when it failed). */
  async stop(): Promise<string | undefined> {
    const dictation = this.#active;
    if (this.state.value !== 'recording' || dictation === undefined) { return undefined; }
    this.#active = undefined;
    this.state.value = 'transcribing';
    try {
      const text = await dictation.stop();
      this.state.value = 'idle';
      this.heard.value = '';
      return text;
    } catch (error) {
      this.heard.value = '';
      this.state.value = 'failed';
      this.problem.value = problemText(error, "Couldn't transcribe that.");
      return undefined;
    }
  }

  cancel(): void {
    if (this.state.value === 'recording') { this.#active?.cancel(); }
    this.#active = undefined;
    this.heard.value = '';
    this.state.value = 'idle';
  }

  /** Put away a problem message. */
  dismiss(): void {
    this.problem.value = '';
    if (this.state.value === 'denied' || this.state.value === 'failed') { this.state.value = 'idle'; }
  }
}
