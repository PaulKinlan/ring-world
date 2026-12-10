// AudioWorkletProcessor wrapper for `ObsidianSteppeEngine` (`arcward-obsidian-steppe`, 32nd AudioWorklet).
import { ObsidianSteppeEngine } from './engine.ts';
import { OBSIDIAN_STEPPE_PROCESSOR_NAME, type ObsidianSteppeSampleInput } from './types.ts';

interface WorkletPortLike {
  onmessage: ((ev: { readonly data?: unknown }) => void) | null;
  postMessage(data: unknown): void;
}

declare abstract class AudioWorkletProcessor {
  readonly port: WorkletPortLike;
  constructor(options?: { readonly processorOptions?: Record<string, unknown> });
  abstract process(
    inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
    parameters: Readonly<Record<string, Float32Array>>,
  ): boolean;
}

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: {
    readonly processorOptions?: Record<string, unknown>;
  }) => AudioWorkletProcessor,
): void;

const BaseProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {} as unknown as typeof AudioWorkletProcessor);

export class ObsidianSteppeProcessor extends BaseProcessor {
  readonly #engine: ObsidianSteppeEngine;
  #stopped = false;

  constructor(options?: { readonly processorOptions?: Record<string, unknown> }) {
    super(options);
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    const rawOpts = options?.processorOptions;
    const procOpts =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts) ? rawOpts : undefined;
    const init = procOpts?.initialSample as Readonly<ObsidianSteppeSampleInput> | undefined;
    this.#engine = new ObsidianSteppeEngine(sr, init);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) => {
        const msg = ev?.data as Record<string, unknown> | undefined;
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch as Readonly<ObsidianSteppeSampleInput> | undefined);
            break;
          case 'shard':
            this.#engine.triggerShardClink(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.72,
              typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
              typeof msg.pitchScale === 'number' && Number.isFinite(msg.pitchScale)
                ? msg.pitchScale
                : 1,
            );
            break;
          case 'column':
            this.#engine.triggerColumnResonance(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.7,
              typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
              typeof msg.pitchScale === 'number' && Number.isFinite(msg.pitchScale)
                ? msg.pitchScale
                : 1,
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
              // Ignore detached port errors.
            }
            break;
          case 'stop':
            this.#stopped = true;
            this.#engine.reset();
            break;
          default:
            break;
        }
      };
    }
  }

  override process(
    _inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
  ): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    if (!Array.isArray(out) || out.length === 0) return true;
    const outL = out[0];
    if (!(outL instanceof Float32Array) || outL.length === 0) return true;
    const outR =
      out.length > 1 && out[1] instanceof Float32Array && out[1].length >= outL.length
        ? out[1]
        : outL;
    this.#engine.process(outL, outR);
    for (let c = 2; c < out.length; c++) {
      const extra = out[c];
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
    registerProcessor(OBSIDIAN_STEPPE_PROCESSOR_NAME, ObsidianSteppeProcessor);
  } catch {
    // Processor may already be registered in hot-reload or test harnesses.
  }
}
