// AudioWorkletProcessor `'arcward-building'`: zero-allocation modular building acoustics
// and enclosed-shelter wind muffling (#1453).
import {
  BUILDING_PROCESSOR,
  type BuildingAudioIn,
  type BuildingAudioOut,
  type BuildingWorkletOptions,
} from './protocol.ts';
import {
  emptyBuildingAudioParams,
  mergeBuildingAudioParams,
  sanitizeBuildingAudioParams,
} from './types.ts';
import { BuildingVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class BuildingProcessor extends AudioWorkletProcessor {
  readonly #voice: BuildingVoice;
  readonly #params = emptyBuildingAudioParams();
  #stopped = false;
  #blocks = 0;

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const opts = (options?.processorOptions ?? {}) as Partial<BuildingWorkletOptions>;
    if (opts.initialParams) sanitizeBuildingAudioParams(opts.initialParams, this.#params);
    this.#voice = new BuildingVoice(sampleRate, opts.seed ?? 0x517c_c1b7, this.#params);
    this.port.onmessage = (ev: MessageEvent<BuildingAudioIn>) => this.#onMessage(ev?.data);
  }

  #onMessage(m: BuildingAudioIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeBuildingAudioParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.trigger(m.kind, m.action, m.pan, m.gain);
        break;
      case 'stats': {
        const out: BuildingAudioOut = {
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

registerProcessor(BUILDING_PROCESSOR, BuildingProcessor);
