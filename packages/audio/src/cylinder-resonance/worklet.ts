// AudioWorkletProcessor wrapping `CylinderResonanceEngine` (`arcward-cylinder-resonance`).
import { CylinderResonanceEngine } from './engine.ts';
import { CYLINDER_RESONANCE_PROCESSOR_NAME, type CylinderResonanceSample } from './types.ts';

declare const sampleRate: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

class CylinderResonanceProcessor extends AudioWorkletProcessor {
  readonly #engine: CylinderResonanceEngine;
  #monoScratch = new Float32Array(128);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = options?.processorOptions as
      | { initialSample?: Partial<CylinderResonanceSample> }
      | undefined;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new CylinderResonanceEngine(sr, procOpts?.initialSample);

    this.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'sample' && msg.patch && typeof msg.patch === 'object') {
        this.#engine.setSample(msg.patch as Partial<CylinderResonanceSample>);
      } else if (msg.type === 'reset') {
        this.#engine.reset();
      } else if (msg.type === 'stats') {
        const s = this.#engine.getStats();
        try {
          this.port.postMessage({
            type: 'stats',
            id: typeof msg.id === 'number' ? msg.id : 0,
            blocks: s.blocks,
            coriolisEnv: s.coriolisEnv,
            windowEnv: s.windowEnv,
            axialEnv: s.axialEnv,
            peakAbs: s.peakAbs,
          });
        } catch {
          // Isolate closed-port errors.
        }
      } else if (msg.type === 'stop') {
        this.#stopped = true;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    if (!outL) return true;

    if (out.length === 1) {
      if (this.#monoScratch.length < outL.length) {
        this.#monoScratch = new Float32Array(outL.length);
      }
      const scratchR = this.#monoScratch.subarray(0, outL.length);
      this.#engine.processBlock(outL, scratchR);
      for (let i = 0; i < outL.length; i++) {
        outL[i] = 0.5 * ((outL[i] ?? 0) + (scratchR[i] ?? 0));
      }
      return true;
    }

    const outR = out[1] as Float32Array;
    this.#engine.processBlock(outL, outR);
    for (let ch = 2; ch < out.length; ch++) {
      const extra = out[ch];
      if (extra) extra.set(outL);
    }
    return true;
  }
}

registerProcessor(CYLINDER_RESONANCE_PROCESSOR_NAME, CylinderResonanceProcessor);
