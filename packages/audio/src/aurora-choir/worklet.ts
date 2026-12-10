// AudioWorkletProcessor wrapper for `AuroraChoirEngine` (`arcward-aurora-choir`, 29th AudioWorklet).
import { AuroraChoirEngine } from './engine.ts';
import { AURORA_CHOIR_PROCESSOR_NAME, type AuroraChoirSampleInput } from './types.ts';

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

const MONO_SCRATCH_FRAMES = 128;

export class AuroraChoirProcessor extends BaseProcessor {
  readonly #engine: AuroraChoirEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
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
    const init = procOpts?.initialSample as Readonly<AuroraChoirSampleInput> | undefined;
    this.#engine = new AuroraChoirEngine(sr, init);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) => {
        const msg = ev?.data as Record<string, unknown> | undefined;
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch as Readonly<AuroraChoirSampleInput> | undefined);
            break;
          case 'glint':
            this.#engine.triggerCoronaGlint(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.75,
              typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
              typeof msg.pitchScale === 'number' && Number.isFinite(msg.pitchScale)
                ? msg.pitchScale
                : 1,
            );
            break;
          case 'chime':
            this.#engine.triggerEclipseChime(
              typeof msg.strength === 'number' && Number.isFinite(msg.strength)
                ? msg.strength
                : 0.85,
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
    const outR = out.length > 1 && out[1] instanceof Float32Array ? out[1] : null;
    if (outR) {
      this.#engine.process(outL, outR);
    } else {
      // Zero-allocation mono downmix so left-channel stereo content is never overwritten by right.
      for (let offset = 0; offset < outL.length; offset += MONO_SCRATCH_FRAMES) {
        const chunkLen = Math.min(MONO_SCRATCH_FRAMES, outL.length - offset);
        const sL =
          chunkLen === MONO_SCRATCH_FRAMES
            ? this.#monoScratchL
            : this.#monoScratchL.subarray(0, chunkLen);
        const sR =
          chunkLen === MONO_SCRATCH_FRAMES
            ? this.#monoScratchR
            : this.#monoScratchR.subarray(0, chunkLen);
        this.#engine.process(sL, sR);
        for (let i = 0; i < chunkLen; i++) {
          outL[offset + i] = 0.5 * ((sL[i] ?? 0) + (sR[i] ?? 0));
        }
      }
    }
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
    registerProcessor(AURORA_CHOIR_PROCESSOR_NAME, AuroraChoirProcessor);
  } catch {
    // Processor may already be registered in hot-reload or test harnesses.
  }
}
