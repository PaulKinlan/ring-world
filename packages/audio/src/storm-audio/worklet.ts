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

const MONO_SCRATCH_FRAMES = 128;

class WeatherAudioProcessor extends AudioWorkletProcessor {
  readonly #engine: WeatherAudioEngine;
  readonly #monoScratchL = new Float32Array(MONO_SCRATCH_FRAMES);
  readonly #monoScratchR = new Float32Array(MONO_SCRATCH_FRAMES);
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const maybeOpts = options?.processorOptions;
    const procOpts: WeatherAudioWorkletOptions | null =
      maybeOpts && typeof maybeOpts === 'object' && !Array.isArray(maybeOpts)
        ? (maybeOpts as WeatherAudioWorkletOptions)
        : null;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#engine = new WeatherAudioEngine(sr, procOpts?.initialParams);

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<WeatherAudioMessage | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'params':
            this.#engine.setParams(msg.patch);
            break;
          case 'thunder':
            this.#engine.triggerThunder(
              typeof msg.distanceM === 'number' && Number.isFinite(msg.distanceM)
                ? msg.distanceM
                : 1_500,
              typeof msg.azimuthRad === 'number' && Number.isFinite(msg.azimuthRad)
                ? msg.azimuthRad
                : 0,
              typeof msg.intensity === 'number' && Number.isFinite(msg.intensity)
                ? msg.intensity
                : 1,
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
                id: typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0,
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
    registerProcessor(WEATHER_AUDIO_PROCESSOR_NAME, WeatherAudioProcessor);
  } catch {
    // Already registered in this AudioWorkletGlobalScope.
  }
}
