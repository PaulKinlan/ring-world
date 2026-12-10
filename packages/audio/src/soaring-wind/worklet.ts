// AudioWorkletProcessor wrapper for `SoaringWindEngine` (`arcward-soaring-wind`, 26th worklet).
import { SoaringWindEngine } from './engine.ts';
import { SOARING_WIND_PROCESSOR_NAME, type SoaringWindSampleInput } from './types.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

interface SoaringWindWorkletMessage {
  readonly type?: string;
  readonly sample?: Readonly<SoaringWindSampleInput>;
  readonly strength?: number;
  readonly pan?: number;
  readonly id?: number;
}

class SoaringWindProcessor extends AudioWorkletProcessor {
  readonly #engine: SoaringWindEngine;
  #monoScratch = new Float32Array(128);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const initial = (
      options?.processorOptions as { initialSample?: Readonly<SoaringWindSampleInput> } | undefined
    )?.initialSample;
    this.#engine = new SoaringWindEngine(
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000,
      initial,
    );
    this.port.onmessage = (ev: MessageEvent) => {
      if (!ev || typeof ev !== 'object') return;
      const msg = (ev as { data?: unknown }).data as SoaringWindWorkletMessage | null | undefined;
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'sample':
          this.#engine.setSample(msg.sample);
          break;
        case 'gust':
          this.#engine.triggerThermalGust(msg.strength, msg.pan);
          break;
        case 'reset':
          this.#engine.reset();
          break;
        case 'stop':
          this.#stopped = true;
          this.#engine.reset();
          break;
        case 'stats':
          try {
            this.port.postMessage({ type: 'stats', id: msg.id, stats: this.#engine.stats() });
          } catch {
            // Isolate closed-port errors.
          }
          break;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0 || ch0.length === 0) return true;

    if (out.length === 1) {
      if (this.#monoScratch.length < ch0.length) {
        this.#monoScratch = new Float32Array(ch0.length);
      }
      this.#engine.render(ch0, this.#monoScratch);
      for (let i = 0; i < ch0.length; i++) {
        ch0[i] = 0.5 * ((ch0[i] ?? 0) + (this.#monoScratch[i] ?? 0));
      }
      return true;
    }

    const ch1 = out[1];
    if (!ch1) return true;
    this.#engine.render(ch0, ch1);
    for (let c = 2; c < out.length; c++) {
      out[c]?.set(ch0);
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(SOARING_WIND_PROCESSOR_NAME, SoaringWindProcessor);
}
