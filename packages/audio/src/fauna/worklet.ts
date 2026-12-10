// AudioWorkletProcessor `'arcward-fauna'`: zero-allocation procedural wildlife & ecology chorus
// synthesizer (`docs/tasks/audio-fauna.md`, `docs/design/25-audio.md`).
import {
  FAUNA_PROCESSOR,
  type FaunaWorkletIn,
  type FaunaWorkletOptions,
  type FaunaWorkletOut,
} from './protocol.ts';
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

class FaunaProcessor extends AudioWorkletProcessor {
  readonly #voice: FaunaVoice;
  readonly #params = emptyFaunaAudioParams();
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts =
      rawOpts && typeof rawOpts === 'object' ? (rawOpts as Partial<FaunaWorkletOptions>) : {};
    if (opts.initialParams) sanitizeFaunaAudioParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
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
        const out: FaunaWorkletOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeVoices: this.#voice.activeVoices,
          totalCalls: this.#voice.totalCalls,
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
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? null;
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
  registerProcessor(FAUNA_PROCESSOR, FaunaProcessor);
}
