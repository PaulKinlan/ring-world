// AudioWorkletProcessor `'arcward-fauna'`: zero-allocation procedural wildlife & ecology chorus
// synthesizer (`docs/tasks/audio-fauna.md`, `docs/design/25-audio.md`).
import {
  FAUNA_PROCESSOR,
  type FaunaWorkletIn,
  type FaunaWorkletOptions,
  type FaunaWorkletOut,
} from './protocol.ts';
import { type FaunaViews, faunaViews, readFaunaParams, readFaunaSeq } from './shared.ts';
import { emptyFaunaAudioParams, mergeFaunaAudioParams, sanitizeFaunaAudioParams } from './types.ts';
import { FaunaVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

const READ_EVERY_BLOCKS = 4;

class FaunaProcessor extends AudioWorkletProcessor {
  readonly #voice: FaunaVoice;
  readonly #paramViews: FaunaViews | null;
  readonly #params = emptyFaunaAudioParams();
  #lastSeq = 0;
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts =
      rawOpts && typeof rawOpts === 'object' ? (rawOpts as Partial<FaunaWorkletOptions>) : {};
    if (opts.initialParams) sanitizeFaunaAudioParams(opts.initialParams, this.#params);
    let paramViews: FaunaViews | null = null;
    if (opts.paramsBuffer) {
      try {
        paramViews = faunaViews(opts.paramsBuffer);
        readFaunaParams(paramViews, this.#params);
        this.#lastSeq = readFaunaSeq(paramViews);
      } catch {
        paramViews = null;
      }
    }
    this.#paramViews = paramViews;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48_000;
    this.#voice = new FaunaVoice(sr, opts.seed ?? 0x9e37_79b9, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<FaunaWorkletIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: FaunaWorkletIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeFaunaAudioParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.triggerCall(m.kind, m.pan, m.intensity);
        break;
      case 'stats': {
        if (typeof m.id !== 'number' || !Number.isFinite(m.id)) break;
        const out: FaunaWorkletOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeVoices: this.#voice.activeVoices,
          totalCalls: this.#voice.totalCalls,
          sharedParams: this.#paramViews !== null,
        };
        try {
          this.port.postMessage(out);
        } catch {
          // Ignore closed-port errors if main thread tore down mid-reply.
        }
        break;
      }
      case 'stop':
        this.#stopped = true;
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    if (this.#stopped) {
      if (out) {
        for (let c = 0; c < out.length; c++) out[c]?.fill(0);
      }
      return false;
    }
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? null;
    if (this.#paramViews && (this.#blocks & (READ_EVERY_BLOCKS - 1)) === 0) {
      const seq = readFaunaSeq(this.#paramViews);
      if (seq !== 0 && (seq & 1) === 0 && seq !== this.#lastSeq) {
        if (readFaunaParams(this.#paramViews, this.#params)) {
          this.#lastSeq = seq;
        }
      }
    }
    const n = right ? Math.min(left.length, right.length) : left.length;
    this.#voice.render(left, right, n, this.#params);
    if (left.length > n) left.fill(0, n);
    if (right && right.length > n) right.fill(0, n);
    for (let c = 2; c < out.length; c++) {
      const ch = out[c];
      if (!ch) continue;
      if (ch.length === left.length) ch.set(left);
      else {
        const copyLen = Math.min(ch.length, left.length);
        for (let i = 0; i < copyLen; i++) ch[i] = left[i] ?? 0;
        if (ch.length > copyLen) ch.fill(0, copyLen);
      }
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(FAUNA_PROCESSOR, FaunaProcessor);
}
