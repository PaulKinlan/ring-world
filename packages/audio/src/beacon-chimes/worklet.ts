// AudioWorkletProcessor wrapping `BeaconChimesEngine` (`arcward-beacon-chimes`).
import { BeaconChimesEngine } from './engine.ts';
import { BEACON_CHIMES_PROCESSOR_NAME, type BeaconChimeParams } from './types.ts';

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

class BeaconChimesProcessor extends AudioWorkletProcessor {
  readonly #engine: BeaconChimesEngine;
  #monoScratch = new Float32Array(128);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = options?.processorOptions as
      | { initialParams?: Partial<BeaconChimeParams> }
      | undefined;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new BeaconChimesEngine(sr, procOpts?.initialParams);

    this.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'params' && msg.patch && typeof msg.patch === 'object') {
        this.#engine.setParams(msg.patch as Partial<BeaconChimeParams>);
      } else if (msg.type === 'reset') {
        this.#engine.reset();
      } else if (msg.type === 'stats') {
        const s = this.#engine.getStats();
        try {
          this.port.postMessage({
            type: 'stats',
            id: typeof msg.id === 'number' ? msg.id : 0,
            blocks: s.blocks,
            activeSources: s.activeSources,
            ringingChimes: s.ringingChimes,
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

registerProcessor(BEACON_CHIMES_PROCESSOR_NAME, BeaconChimesProcessor);
