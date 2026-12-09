// AudioWorkletProcessor `'arcward-survival'`: zero-allocation visor breath, heartbeat,
// shelter warmth & suit pressurization synthesizer (docs/tasks/audio-survival.md).
import {
  SURVIVAL_PROCESSOR,
  type SurvivalAudioIn,
  type SurvivalAudioOut,
  type SurvivalWorkletOptions,
} from './protocol.ts';
import {
  emptySurvivalAudioParams,
  mergeSurvivalAudioParams,
  sanitizeSurvivalAudioParams,
} from './types.ts';
import { SurvivalVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class SurvivalProcessor extends AudioWorkletProcessor {
  readonly #voice: SurvivalVoice;
  readonly #params = emptySurvivalAudioParams();
  #stopped = false;
  #blocks = 0;

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const opts = (options?.processorOptions ?? {}) as Partial<SurvivalWorkletOptions>;
    if (opts.initialParams) sanitizeSurvivalAudioParams(opts.initialParams, this.#params);
    this.#voice = new SurvivalVoice(sampleRate, opts.seed ?? 0x517c_c1b7, this.#params);
    this.port.onmessage = (ev: MessageEvent<SurvivalAudioIn>) => this.#onMessage(ev?.data);
  }

  #onMessage(m: SurvivalAudioIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeSurvivalAudioParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.trigger(m.kind, m.pan, m.gain, this.#params.mono);
        break;
      case 'stats': {
        const out: SurvivalAudioOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeTriggers: this.#voice.activeTriggers,
          totalTriggers: this.#voice.totalTriggers,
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
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const left = out[0];
    if (!left) return true;
    const right = out[1];
    if (right) {
      this.#voice.render(left, right, left.length, this.#params);
    } else {
      const prevMono = this.#params.mono;
      this.#params.mono = true;
      try {
        this.#voice.render(left, left, left.length, this.#params);
      } finally {
        this.#params.mono = prevMono;
      }
    }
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

registerProcessor(SURVIVAL_PROCESSOR, SurvivalProcessor);
