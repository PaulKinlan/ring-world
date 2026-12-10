// AudioWorkletProcessor `'arcward-chimes'`: reads lock-free ChimeParams every quantum
// (or via postMessage fallback) with zero heap allocations inside `process()`.
import { emptyChimeParams, mergeChimeParams, sanitizeChimeParams } from './params.ts';
import {
  CHIME_PROCESSOR,
  type ChimeIn,
  type ChimeOut,
  type ChimeWorkletOptions,
} from './protocol.ts';
import { type ChimeViews, chimeViews, readChimeParams, readChimeSeq } from './shared.ts';
import { ChimeVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

const READ_EVERY_BLOCKS = 2;

class ChimeProcessor extends AudioWorkletProcessor {
  readonly #voice: ChimeVoice;
  readonly #paramViews: ChimeViews | null;
  readonly #params = emptyChimeParams();
  #stopped = false;
  #blocks = 0;
  #paramReads = 0;
  #failedParamReads = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts: Partial<ChimeWorkletOptions> =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as Partial<ChimeWorkletOptions>)
        : {};
    if (opts.initialParams) sanitizeChimeParams(opts.initialParams, this.#params);
    let views: ChimeViews | null = null;
    if (opts.paramsBuffer) {
      try {
        views = chimeViews(opts.paramsBuffer);
      } catch {
        views = null;
      }
    }
    this.#paramViews = views;
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new ChimeVoice(sr, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<ChimeIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: ChimeIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeChimeParams(this.#params, m.params);
        break;
      case 'stats': {
        const out: ChimeOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          paramReads: this.#paramReads,
          failedParamReads: this.#failedParamReads,
          chimeLevel: this.#voice.chimeLevel,
          sharedParams: this.#paramViews !== null,
        };
        try {
          this.port?.postMessage(out);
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
    if (this.#stopped) return false;
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    if (!Array.isArray(out)) return true;
    const left = out[0];
    if (!left) return true;
    const right = out[1] ?? null;

    if (this.#paramViews && this.#blocks % READ_EVERY_BLOCKS === 0) {
      this.#paramReads++;
      if (!readChimeParams(this.#paramViews, this.#params)) {
        if (readChimeSeq(this.#paramViews) !== 0) {
          this.#failedParamReads++;
        }
      }
    }

    this.#voice.render(left, right, left.length, this.#params);
    for (let c = 2; c < out.length; c++) {
      const ch = out[c];
      if (!ch) continue;
      if (ch.length === left.length) ch.set(left);
      else {
        const copyLen = Math.min(ch.length, left.length);
        for (let i = 0; i < copyLen; i++) ch[i] = left[i] ?? 0;
      }
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(CHIME_PROCESSOR, ChimeProcessor);
}
