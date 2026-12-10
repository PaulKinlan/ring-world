// AudioWorkletProcessor wrapping `HabitatAcousticsEngine` (`arcward-habitat-acoustics`).
import { HabitatAcousticsEngine } from './engine.ts';
import {
  HABITAT_ACOUSTICS_PROCESSOR_NAME,
  type HabitatAcousticProfile,
  type HabitatAcousticsParams,
  type HabitatAcousticsWorkletMessage,
  type HabitatRingInput,
} from './types.ts';

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

interface HabitatProcessorOptions {
  readonly ring?: HabitatRingInput;
  readonly profile?: HabitatAcousticProfile;
  readonly initialParams?: Readonly<Partial<HabitatAcousticsParams>>;
}

const MONO_SCRATCH_FRAMES = 128;

class HabitatAcousticsProcessor extends AudioWorkletProcessor {
  readonly #engine: HabitatAcousticsEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
  #blocks = 0;
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const maybeOpts = options?.processorOptions;
    const rawOpts: HabitatProcessorOptions =
      maybeOpts && typeof maybeOpts === 'object' && !Array.isArray(maybeOpts)
        ? (maybeOpts as HabitatProcessorOptions)
        : {};
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new HabitatAcousticsEngine({
      sampleRate: sr,
      ring: rawOpts.ring,
      profile: rawOpts.profile,
      initialParams: rawOpts.initialParams,
    });

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<HabitatAcousticsWorkletMessage | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'params':
            if (msg.patch && typeof msg.patch === 'object') {
              this.#engine.setParams(msg.patch);
            }
            break;
          case 'profile':
            if (msg.profile && typeof msg.profile === 'object') {
              this.#engine.setProfile(msg.profile);
            }
            break;
          case 'reset':
            this.#engine.reset();
            break;
          case 'stats': {
            const id = typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0;
            try {
              this.port.postMessage({
                type: 'stats',
                id,
                blocks: this.#blocks,
                isEnclosedCylinder: this.#engine.profile.isEnclosedCylinder,
                rt60S: this.#engine.profile.rt60S,
                activeChirps: this.#engine.activeChirps,
                peakAbs: this.#engine.peakAbs,
              });
            } catch {
              // Ignore closed port during teardown.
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
    const outL = out[0];
    if (!outL || outL.length === 0) return true;
    const n = outL.length;

    const outR = out.length >= 2 ? out[1] : undefined;
    if (outR && outR.length > 0) {
      const frames = Math.min(n, outR.length);
      this.#engine.processBlock(outL, outR, frames);
      if (out.length > 2) {
        for (let ch = 2; ch < out.length; ch++) {
          const dst = out[ch];
          if (!dst) continue;
          const len = Math.min(frames, dst.length);
          for (let i = 0; i < len; i++) {
            dst[i] = outL[i] ?? 0;
          }
        }
      }
    } else if (n <= MONO_SCRATCH_FRAMES) {
      this.#engine.processBlock(outL, this.#monoScratchR, n);
      for (let i = 0; i < n; i++) {
        outL[i] = 0.5 * ((outL[i] ?? 0) + (this.#monoScratchR[i] ?? 0));
      }
    } else {
      // Chunk larger-than-128 mono renders through pre-allocated scratch buffers (zero allocations in process()).
      for (let offset = 0; offset < n; offset += MONO_SCRATCH_FRAMES) {
        const chunk = Math.min(MONO_SCRATCH_FRAMES, n - offset);
        this.#engine.processBlock(this.#monoScratchL, this.#monoScratchR, chunk);
        for (let i = 0; i < chunk; i++) {
          outL[offset + i] = 0.5 * ((this.#monoScratchL[i] ?? 0) + (this.#monoScratchR[i] ?? 0));
        }
      }
    }

    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(HABITAT_ACOUSTICS_PROCESSOR_NAME, HabitatAcousticsProcessor);
  } catch {
    // Already registered in this AudioWorkletGlobalScope.
  }
}
