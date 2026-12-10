// AudioWorkletProcessor wrapping `WaterAcousticsEngine` (`arcward-water-acoustics`).
import { WaterAcousticsEngine } from './engine.ts';
import { WATER_ACOUSTICS_PROCESSOR_NAME, type WaterAcousticsSample } from './types.ts';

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

const MONO_SCRATCH_FRAMES = 128;

class WaterAcousticsProcessor extends AudioWorkletProcessor {
  readonly #engine: WaterAcousticsEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const maybeOpts = options?.processorOptions;
    const procOpts =
      maybeOpts && typeof maybeOpts === 'object' && !Array.isArray(maybeOpts)
        ? (maybeOpts as { initialSample?: Partial<WaterAcousticsSample> })
        : null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new WaterAcousticsEngine(sr, procOpts?.initialSample);

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'sample' && msg.patch && typeof msg.patch === 'object') {
          this.#engine.setSample(msg.patch as Partial<WaterAcousticsSample>);
        } else if (msg.type === 'reset') {
          this.#engine.reset();
        } else if (msg.type === 'stats') {
          const s = this.#engine.getStats();
          try {
            this.port.postMessage({
              type: 'stats',
              id: typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0,
              blocks: s.blocks,
              activeBubbles: s.activeBubbles,
              whaleActive: s.whaleActive,
              hydrophoneEnv: s.hydrophoneEnv,
              cascadeEnv: s.cascadeEnv,
              peakAbs: s.peakAbs,
            });
          } catch {
            // Isolate closed-port errors.
          }
        } else if (msg.type === 'stop') {
          this.#stopped = true;
          this.#engine.reset();
        }
      };
    }
  }

  override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs)) return true;
    const out = outputs[0];
    if (!Array.isArray(out) || out.length === 0) return true;
    const outL = out[0];
    if (!outL || outL.length === 0) return true;
    const n = outL.length;

    const outR = out.length >= 2 ? out[1] : undefined;
    if (!outR || outR.length === 0) {
      if (n <= MONO_SCRATCH_FRAMES) {
        this.#engine.processBlock(outL, this.#monoScratchR);
        for (let i = 0; i < n; i++) {
          outL[i] = 0.5 * ((outL[i] ?? 0) + (this.#monoScratchR[i] ?? 0));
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
            outL[offset + i] = 0.5 * ((scratchL[i] ?? 0) + (scratchR[i] ?? 0));
          }
        }
      }
      return true;
    }

    const frames = Math.min(n, outR.length);
    this.#engine.processBlock(outL, outR);
    for (let ch = 2; ch < out.length; ch++) {
      const extra = out[ch];
      if (!extra) continue;
      const len = Math.min(frames, extra.length);
      for (let i = 0; i < len; i++) {
        extra[i] = outL[i] ?? 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(WATER_ACOUSTICS_PROCESSOR_NAME, WaterAcousticsProcessor);
  } catch {
    // Already registered in this AudioWorkletGlobalScope.
  }
}
