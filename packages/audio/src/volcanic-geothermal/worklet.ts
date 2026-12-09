// AudioWorkletProcessor wrapper for `VolcanicGeothermalEngine` (`arcward-volcanic-geothermal`).
import { VolcanicGeothermalEngine } from './engine.ts';
import { VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, type VolcanicGeothermalSample } from './types.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

class VolcanicGeothermalProcessor extends AudioWorkletProcessor {
  readonly #engine: VolcanicGeothermalEngine;
  #monoScratch = new Float32Array(128);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = options?.processorOptions as
      | { initialSample?: Readonly<Partial<VolcanicGeothermalSample>> }
      | undefined;
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#engine = new VolcanicGeothermalEngine(sr, procOpts?.initialSample);
    this.port.onmessage = (ev: MessageEvent) => {
      const msg = ev?.data as Record<string, unknown> | null | undefined;
      if (!msg || typeof msg !== 'object') return;
      const type = msg.type;
      if (type === 'sample') {
        this.#engine.setSample(msg.patch as Partial<VolcanicGeothermalSample>);
      } else if (type === 'reset') {
        this.#engine.reset();
      } else if (type === 'stats') {
        try {
          const s = this.#engine.stats();
          this.port.postMessage({
            type: 'stats',
            id: typeof msg.id === 'number' ? msg.id : 0,
            blocks: s.blocks,
            activeBubbles: s.activeBubbles,
            steamEnv: s.steamEnv,
            tremorEnv: s.tremorEnv,
            peakAbs: s.peakAbs,
          });
        } catch {
          // Ignore closed MessagePort errors.
        }
      } else if (type === 'stop') {
        this.#stopped = true;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0) return true;
    const ch1 = out[1];
    if (ch1) {
      this.#engine.renderBlock(ch0, ch1);
      for (let c = 2; c < out.length; c++) {
        out[c]?.set(ch0);
      }
    } else {
      if (this.#monoScratch.length < ch0.length) {
        this.#monoScratch = new Float32Array(ch0.length);
      }
      const scratch = this.#monoScratch.subarray(0, ch0.length);
      this.#engine.renderBlock(ch0, scratch);
      for (let i = 0; i < ch0.length; i++) {
        ch0[i] = 0.5 * ((ch0[i] ?? 0) + (scratch[i] ?? 0));
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, VolcanicGeothermalProcessor);
}
