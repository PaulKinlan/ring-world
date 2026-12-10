// AudioWorkletProcessor `'arcward-weather'`: zero-allocation procedural rain-droplet grains
// and speed-of-sound delayed rolling thunder (`#1189`).
import {
  WEATHER_PROCESSOR,
  type WeatherIn,
  type WeatherOut,
  type WeatherWorkletOptions,
} from './protocol.ts';
import { emptyWeatherParams, mergeWeatherParams, sanitizeWeatherParams } from './types.ts';
import { WeatherVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class WeatherProcessor extends AudioWorkletProcessor {
  readonly #voice: WeatherVoice;
  readonly #params = emptyWeatherParams();
  #lastArrivalSeq = 0;
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts =
      rawOpts && typeof rawOpts === 'object' ? (rawOpts as Partial<WeatherWorkletOptions>) : {};
    if (opts.initialParams) sanitizeWeatherParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new WeatherVoice(sr, opts.seed ?? 0x9e37_79b9, this.#params);
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<WeatherIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: WeatherIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeWeatherParams(this.#params, m.params);
        break;
      case 'strike':
        this.#voice.scheduleStrike(m.distanceM, m.pan, m.intensity);
        break;
      case 'stats': {
        const out: WeatherOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeDrops: this.#voice.activeDrops,
          pendingThunder: this.#voice.pendingThunderCount,
          activeThunder: this.#voice.activeThunderVoices,
          totalThunderArrived: this.#voice.totalThunderArrived,
        };
        try {
          this.port.postMessage(out);
        } catch {
          // Ignore closed-port errors if main thread tore down mid-reply.
        }
        break;
      }
      case 'stop':
        this.#stopped = true;
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? null;
    this.#voice.render(left, right, left.length, this.#params);
    if (this.#voice.arrivalSeq !== this.#lastArrivalSeq) {
      this.#lastArrivalSeq = this.#voice.arrivalSeq;
      const msg: WeatherOut = {
        type: 'thunderArrive',
        distanceM: this.#voice.lastArrivalDistM,
        pan: this.#voice.lastArrivalPan,
        intensity: this.#voice.lastArrivalIntensity,
      };
      try {
        this.port.postMessage(msg);
      } catch {
        // Ignore closed-port errors on audio thread.
      }
    }
    for (let c = 2; c < out.length; c++) {
      const ch = out[c];
      if (!ch) continue;
      if (ch.length === left.length) ch.set(left);
      else {
        const copyLen = Math.min(ch.length, left.length);
        for (let i = 0; i < copyLen; i++) ch[i] = left[i] ?? 0;
      }
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(WEATHER_PROCESSOR, WeatherProcessor);
}
