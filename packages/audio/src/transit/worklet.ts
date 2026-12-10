// AudioWorkletProcessor `'arcward-transit'`: zero-allocation Wave M4-A maglev transit acoustics (#1598).
import {
  TRANSIT_PROCESSOR,
  type TransitAudioIn,
  type TransitAudioOut,
  type TransitWorkletOptions,
} from './protocol.ts';
import {
  emptyTransitAudioParams,
  mergeTransitAudioParams,
  sanitizeTransitAudioParams,
} from './types.ts';
import { TransitVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class TransitProcessor extends AudioWorkletProcessor {
  readonly #voice: TransitVoice;
  readonly #params = emptyTransitAudioParams();
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts: Partial<TransitWorkletOptions> =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as Partial<TransitWorkletOptions>)
        : {};
    if (opts.initialParams) sanitizeTransitAudioParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new TransitVoice(sr, opts.seed ?? 0x71a2_5170, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<TransitAudioIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: TransitAudioIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeTransitAudioParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.trigger(m.kind, m.pan, m.gain, m.stationKind, this.#params.mono);
        break;
      case 'stats': {
        const out: TransitAudioOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeTriggers: this.#voice.activeTriggers,
          totalTriggers: this.#voice.totalTriggers,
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
  registerProcessor(TRANSIT_PROCESSOR, TransitProcessor);
}
