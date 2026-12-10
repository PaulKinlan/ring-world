// AudioWorkletProcessor host for `CaveDripEngine` (`arcward-cave-drip`, 28th registered worklet).
import { CaveDripEngine } from './engine.ts';
import { CAVE_DRIP_PROCESSOR_NAME, type CaveDripSampleInput } from './types.ts';

interface WorkletPortLike {
  onmessage: ((ev: { readonly data?: unknown }) => void) | null;
  postMessage(data: unknown): void;
}

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: WorkletPortLike;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

const BaseProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {} as unknown as typeof AudioWorkletProcessor);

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

export class CaveDripProcessor extends BaseProcessor {
  readonly #engine: CaveDripEngine;
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const procOpts =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as CaveDripProcessorOptions)
        : undefined;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new CaveDripEngine(sr, procOpts?.initialSample);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) => {
        const msg = ev?.data as CaveDripWorkletMessage | null | undefined;
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch);
            break;
          case 'drip':
            this.#engine.triggerCaveDrip(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.72,
              typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
              typeof msg.pitchScale === 'number' && Number.isFinite(msg.pitchScale)
                ? msg.pitchScale
                : 1,
            );
            break;
          case 'rumble':
            this.#engine.triggerRockfallRumble(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.68,
              typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
            );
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
  }

  process(
    _inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
  ): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const bus = outputs[0];
    if (!Array.isArray(bus) || bus.length === 0) return true;
    const outL = bus[0];
    if (!(outL instanceof Float32Array) || outL.length === 0) return true;
    const outR = bus.length > 1 && bus[1] instanceof Float32Array ? bus[1] : null;
    this.#engine.renderBlock(outL, outR);
    for (let ch = 2; ch < bus.length; ch++) {
      const extra = bus[ch];
      if (!(extra instanceof Float32Array)) continue;
      const len = Math.min(extra.length, outL.length);
      for (let i = 0; i < len; i++) {
        extra[i] = outL[i] ?? 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(CAVE_DRIP_PROCESSOR_NAME, CaveDripProcessor);
  } catch {
    // Processor may already be registered in hot-reload or test harnesses.
  }
}
