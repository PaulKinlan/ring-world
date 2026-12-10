// AudioWorkletProcessor `'arcward-craft'`: runs `CraftAudioVoice` with zero heap allocations
// inside `process()` (`Refs #1099, Refs #331`).
import {
  CRAFT_AUDIO_PROCESSOR,
  type CraftWorkletIn,
  type CraftWorkletOptions,
} from './protocol.ts';
import {
  emptyCraftAudioFrame,
  emptyCraftAudioParams,
  mergeCraftAudioParams,
  sanitizeCraftAudioParams,
} from './types.ts';
import { CraftAudioVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class CraftAudioProcessor extends AudioWorkletProcessor {
  readonly #voice: CraftAudioVoice;
  readonly #params = emptyCraftAudioParams();
  readonly #frame = emptyCraftAudioFrame();
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts: Partial<CraftWorkletOptions> =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as Partial<CraftWorkletOptions>)
        : {};
    if (opts.initialParams) sanitizeCraftAudioParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new CraftAudioVoice(sr, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<CraftWorkletIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: CraftWorkletIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeCraftAudioParams(this.#params, m.params);
        break;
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

    this.#voice.render(left, right, left.length, this.#params, this.#frame);
    for (let c = 2; c < out.length; c++) {
      const ch = out[c];
      if (!ch) continue;
      if (ch.length === left.length) ch.set(left);
      else {
        const copyLen = Math.min(ch.length, left.length);
        for (let i = 0; i < copyLen; i++) ch[i] = left[i] ?? 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(CRAFT_AUDIO_PROCESSOR, CraftAudioProcessor);
}
