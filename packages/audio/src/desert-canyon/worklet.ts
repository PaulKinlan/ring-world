// AudioWorkletProcessor wrapper for `DesertCanyonEngine` (`arcward-desert-canyon`).
import { DesertCanyonEngine } from './engine.ts';
import { DESERT_CANYON_PROCESSOR_NAME, type DesertCanyonSampleInput } from './types.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

const MONO_SCRATCH_FRAMES = 128;

class DesertCanyonProcessor extends AudioWorkletProcessor {
  readonly #engine: DesertCanyonEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const maybeOpts = options?.processorOptions;
    const procOpts =
      maybeOpts && typeof maybeOpts === 'object' && !Array.isArray(maybeOpts)
        ? (maybeOpts as { initialSample?: Readonly<DesertCanyonSampleInput> })
        : null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new DesertCanyonEngine(sr, procOpts?.initialSample);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent) => {
        const msg = ev?.data as Record<string, unknown> | null | undefined;
        if (!msg || typeof msg !== 'object') return;
        const type = msg.type;
        if (type === 'sample') {
          this.#engine.setSample(msg.patch as DesertCanyonSampleInput);
        } else if (type === 'crackle') {
          this.#engine.triggerCrackle(
            typeof msg.strength === 'number' && Number.isFinite(msg.strength) ? msg.strength : 0.75,
            typeof msg.pan === 'number' && Number.isFinite(msg.pan) ? msg.pan : 0,
          );
        } else if (type === 'reset') {
          this.#engine.reset();
        } else if (type === 'stats') {
          try {
            const s = this.#engine.stats();
            this.port.postMessage({
              type: 'stats',
              id: typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0,
              blocks: s.blocks,
              activeCrackles: s.activeCrackles,
              crackleCount: s.crackleCount,
              duneEnv: s.duneEnv,
              whistleEnv: s.whistleEnv,
              saltationEnv: s.saltationEnv,
              peakAbs: s.peakAbs,
            });
          } catch {
            // Ignore closed MessagePort errors.
          }
        } else if (type === 'stop') {
          this.#stopped = true;
          this.#engine.reset();
        }
      };
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs)) return true;
    const out = outputs[0];
    if (!Array.isArray(out) || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0 || ch0.length === 0) return true;
    const n = ch0.length;
    const ch1 = out.length >= 2 ? out[1] : undefined;
    if (ch1 && ch1.length > 0) {
      const frames = Math.min(n, ch1.length);
      this.#engine.renderBlock(ch0, ch1);
      for (let c = 2; c < out.length; c++) {
        const extra = out[c];
        if (!extra) continue;
        const len = Math.min(frames, extra.length);
        for (let i = 0; i < len; i++) {
          extra[i] = ch0[i] ?? 0;
        }
      }
    } else if (n <= MONO_SCRATCH_FRAMES) {
      this.#engine.renderBlock(ch0, this.#monoScratchR);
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
        this.#engine.renderBlock(scratchL, scratchR);
        for (let i = 0; i < chunk; i++) {
          ch0[offset + i] = 0.5 * ((scratchL[i] ?? 0) + (scratchR[i] ?? 0));
        }
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(DESERT_CANYON_PROCESSOR_NAME, DesertCanyonProcessor);
  } catch {
    // Already registered in this AudioWorkletGlobalScope.
  }
}
