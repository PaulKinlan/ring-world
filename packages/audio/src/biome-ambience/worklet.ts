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

class BiomeAmbienceProcessor extends AudioWorkletProcessor {
  readonly #engine: BiomeAmbienceEngine;
  #stopped = false;
  #monoScratch = new Float32Array(128);

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = (options?.processorOptions ?? null) as BiomeAmbienceWorkletOptions | null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new BiomeAmbienceEngine(sr, procOpts?.initialSample);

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
              id: typeof msg.id === 'number' ? msg.id : 0,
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

  override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0 || ch0.length === 0) return true;

    if (out.length === 1) {
      if (this.#monoScratch.length < ch0.length) {
        this.#monoScratch = new Float32Array(ch0.length);
      }
      const scratchR = this.#monoScratch.subarray(0, ch0.length);
      this.#engine.processBlock(ch0, scratchR);
      for (let i = 0; i < ch0.length; i++) {
        ch0[i] = 0.5 * ((ch0[i] ?? 0) + (scratchR[i] ?? 0));
      }
      return true;
    }

    const ch1 = out[1] as Float32Array;
    this.#engine.processBlock(ch0, ch1);
    for (let c = 2; c < out.length; c++) {
      const extra = out[c];
      if (extra) extra.set(ch0.subarray(0, extra.length));
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(BIOME_AMBIENCE_PROCESSOR_NAME, BiomeAmbienceProcessor);
}
