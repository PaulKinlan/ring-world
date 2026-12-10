// AudioWorkletProcessor host for `CaveDripEngine` (`arcward-cave-drip`, 28th registered worklet).
import { CaveDripEngine } from './engine.ts';
import { CAVE_DRIP_PROCESSOR_NAME, type CaveDripSampleInput } from './types.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

export type CaveDripWorkletMessage =
  | { readonly type: 'sample'; readonly patch?: Readonly<CaveDripSampleInput> }
  | {
      readonly type: 'drip';
      readonly strength?: number;
      readonly pan?: number;
      readonly pitchScale?: number;
    }
  | { readonly type: 'rumble'; readonly strength?: number; readonly pan?: number }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id?: number }
  | { readonly type: 'stop' };

interface CaveDripProcessorOptions {
  readonly initialSample?: Readonly<CaveDripSampleInput>;
}

class CaveDripProcessor extends AudioWorkletProcessor {
  readonly #engine: CaveDripEngine;
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = (options?.processorOptions ?? undefined) as
      | CaveDripProcessorOptions
      | undefined;
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#engine = new CaveDripEngine(sr, procOpts?.initialSample);
    this.port.onmessage = (ev: MessageEvent) => {
      const msg = ev?.data as CaveDripWorkletMessage | null | undefined;
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'sample':
          this.#engine.setSample(msg.patch);
          break;
        case 'drip':
          this.#engine.triggerCaveDrip(msg.strength, msg.pan, msg.pitchScale);
          break;
        case 'rumble':
          this.#engine.triggerRockfallRumble(msg.strength, msg.pan);
          break;
        case 'reset':
          this.#engine.reset();
          break;
        case 'stats':
          try {
            this.port.postMessage({
              type: 'stats',
              id: msg.id,
              stats: this.#engine.stats(),
            });
          } catch {
            // Port may be closed during teardown.
          }
          break;
        case 'stop':
          this.#stopped = true;
          this.#engine.reset();
          break;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const bus = outputs[0];
    if (!bus || bus.length === 0) return true;
    const outL = bus[0];
    if (!outL) return true;
    const outR = bus.length > 1 ? bus[1] : null;
    this.#engine.renderBlock(outL, outR);
    for (let ch = 2; ch < bus.length; ch++) {
      const extra = bus[ch];
      if (extra) extra.set(outL);
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(CAVE_DRIP_PROCESSOR_NAME, CaveDripProcessor);
}
