// AudioWorkletProcessor `'arcward-system-space'`: zero-allocation M6 system-space acoustics
// synthesizer (`docs/tasks/audio-system-space.md`, `docs/design/25-audio.md`).
import {
  SYSTEM_SPACE_PROCESSOR,
  type SystemSpaceWorkletIn,
  type SystemSpaceWorkletOptions,
  type SystemSpaceWorkletOut,
} from './protocol.ts';
import {
  emptySystemSpaceAudioParams,
  mergeSystemSpaceAudioParams,
  sanitizeSystemSpaceAudioParams,
} from './types.ts';
import { SystemSpaceVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class SystemSpaceProcessor extends AudioWorkletProcessor {
  readonly #voice: SystemSpaceVoice;
  readonly #params = emptySystemSpaceAudioParams();
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts: Partial<SystemSpaceWorkletOptions> =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as Partial<SystemSpaceWorkletOptions>)
        : {};
    if (opts.initialParams) sanitizeSystemSpaceAudioParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new SystemSpaceVoice(sr, opts.seed ?? 0x9e37_79b9, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<SystemSpaceWorkletIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: SystemSpaceWorkletIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeSystemSpaceAudioParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.triggerEvent(m.kind, m.pan, m.intensity);
        break;
      case 'seed':
        this.#voice.setSeed(m.seed);
        break;
      case 'stats': {
        const out: SystemSpaceWorkletOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeVoices: this.#voice.activeVoices,
          totalEvents: this.#voice.totalEvents,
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
  registerProcessor(SYSTEM_SPACE_PROCESSOR, SystemSpaceProcessor);
}
