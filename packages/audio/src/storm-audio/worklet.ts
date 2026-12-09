// AudioWorkletProcessor wrapping `WeatherAudioEngine` (`arcward-weather-audio`).
// Zero per-block allocations, defensive message/port guards, and clean `stop` shutdown.
import { WeatherAudioEngine } from './engine.ts';
import { WEATHER_AUDIO_PROCESSOR_NAME, type WeatherAudioParams } from './types.ts';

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

interface WeatherAudioWorkletOptions {
  readonly initialParams?: Readonly<Partial<WeatherAudioParams>>;
}

type WeatherAudioMessage =
  | { readonly type: 'params'; readonly patch?: Readonly<Partial<WeatherAudioParams>> }
  | {
      readonly type: 'thunder';
      readonly distanceM?: number;
      readonly azimuthRad?: number;
      readonly intensity?: number;
    }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id?: number }
  | { readonly type: 'stop' };

class WeatherAudioProcessor extends AudioWorkletProcessor {
  readonly #engine: WeatherAudioEngine;
  #stopped = false;
  #monoScratch = new Float32Array(128);

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const procOpts = (options?.processorOptions ?? null) as WeatherAudioWorkletOptions | null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new WeatherAudioEngine(sr, procOpts?.initialParams);

    this.port.onmessage = (ev: MessageEvent<WeatherAudioMessage | null>) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'params':
          this.#engine.setParams(msg.patch);
          break;
        case 'thunder':
          this.#engine.triggerThunder(
            typeof msg.distanceM === 'number' ? msg.distanceM : 1_500,
            typeof msg.azimuthRad === 'number' ? msg.azimuthRad : 0,
            typeof msg.intensity === 'number' ? msg.intensity : 1,
          );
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
              activeThunder: s.activeThunder,
              pendingThunder: s.pendingThunder,
              precipEnvelope: s.precipEnvelope,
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
  registerProcessor(WEATHER_AUDIO_PROCESSOR_NAME, WeatherAudioProcessor);
}
