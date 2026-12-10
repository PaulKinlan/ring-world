// AudioWorkletProcessor wrapping `BiomeAmbienceEngine` (`arcward-biome-ambience`).
// Zero per-block allocations, defensive message/port guards, and clean `stop` shutdown.
import { BiomeAmbienceEngine } from './engine.ts';
import { BIOME_AMBIENCE_PROCESSOR_NAME, type BiomeAmbienceSample } from './types.ts';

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

interface BiomeAmbienceWorkletOptions {
  readonly initialSample?: Readonly<Partial<BiomeAmbienceSample>>;
}

type BiomeAmbienceMessage =
  | { readonly type: 'sample'; readonly patch?: Readonly<Partial<BiomeAmbienceSample>> }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id?: number }
  | { readonly type: 'stop' };

const MONO_SCRATCH_FRAMES = 128;

class BiomeAmbienceProcessor extends AudioWorkletProcessor {
  readonly #engine: BiomeAmbienceEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const maybeOpts = options?.processorOptions;
    const procOpts: BiomeAmbienceWorkletOptions | null =
      maybeOpts && typeof maybeOpts === 'object' && !Array.isArray(maybeOpts)
        ? (maybeOpts as BiomeAmbienceWorkletOptions)
        : null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new BiomeAmbienceEngine(sr, procOpts?.initialSample);

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<BiomeAmbienceMessage | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch);
            break;
          case 'reset':
            this.#engine.reset();
            break;
          case 'stats': {
            const s = this.#engine.getStats();
            try {
              this.port.postMessage({
                type: 'stats',
                id: typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0,
                blocks: s.blocks,
                activeChirps: s.activeChirps,
                coastalEnv: s.coastalEnv,
                canopyEnv: s.canopyEnv,
                alpineEnv: s.alpineEnv,
                axialEnv: s.axialEnv,
                peakAbs: s.peakAbs,
              });
            } catch {
              // Isolate closed-port throws.
            }
            break;
          }
          case 'stop':
            this.#stopped = true;
            this.#engine.reset();
            break;
        }
      };
    }
  }

  override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs)) return true;
    const out = outputs[0];
    if (!Array.isArray(out) || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0 || ch0.length === 0) return true;
    const n = ch0.length;

    const ch1 = out.length >= 2 ? out[1] : undefined;
    if (!ch1 || ch1.length === 0) {
      if (n <= MONO_SCRATCH_FRAMES) {
        this.#engine.processBlock(ch0, this.#monoScratchR);
        for (let i = 0; i < n; i++) {
          ch0[i] = 0.5 * ((ch0[i] ?? 0) + (this.#monoScratchR[i] ?? 0));
        }
      } else {
        for (let offset = 0; offset < n; offset += MONO_SCRATCH_FRAMES) {
          const chunk = Math.min(MONO_SCRATCH_FRAMES, n - offset);
          const scratchL =
            chunk === MONO_SCRATCH_FRAMES
              ? this.#monoScratchL
              : this.#monoScratchL.subarray(0, chunk);
          const scratchR =
            chunk === MONO_SCRATCH_FRAMES
              ? this.#monoScratchR
              : this.#monoScratchR.subarray(0, chunk);
          this.#engine.processBlock(scratchL, scratchR);
          for (let i = 0; i < chunk; i++) {
            ch0[offset + i] = 0.5 * ((scratchL[i] ?? 0) + (scratchR[i] ?? 0));
          }
        }
      }
      return true;
    }

    const frames = Math.min(n, ch1.length);
    this.#engine.processBlock(ch0, ch1);
    for (let c = 2; c < out.length; c++) {
      const extra = out[c];
      if (!extra) continue;
      const len = Math.min(frames, extra.length);
      for (let i = 0; i < len; i++) {
        extra[i] = ch0[i] ?? 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(BIOME_AMBIENCE_PROCESSOR_NAME, BiomeAmbienceProcessor);
  } catch {
    // Already registered in this AudioWorkletGlobalScope.
  }
}
