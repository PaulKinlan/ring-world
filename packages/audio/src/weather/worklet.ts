// AudioWorkletProcessor `'arcward-weather'`: zero-allocation procedural rain-droplet grains
// and speed-of-sound delayed rolling thunder (`#1189`).
import {
  WEATHER_PROCESSOR,
  type WeatherIn,
  type WeatherOut,
  type WeatherWorkletOptions,
} from './protocol.ts';
import { readWeatherParams, readWeatherSeq, type WeatherViews, weatherViews } from './shared.ts';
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

const READ_EVERY_BLOCKS = 4;

class WeatherProcessor extends AudioWorkletProcessor {
  readonly #voice: WeatherVoice;
  readonly #paramViews: WeatherViews | null;
  readonly #params = emptyWeatherParams();
  #lastSeq = 0;
  #lastArrivalSeq = 0;
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts =
      rawOpts && typeof rawOpts === 'object' ? (rawOpts as Partial<WeatherWorkletOptions>) : {};
    if (opts.initialParams) sanitizeWeatherParams(opts.initialParams, this.#params);
    let paramViews: WeatherViews | null = null;
    if (opts.paramsBuffer) {
      try {
        paramViews = weatherViews(opts.paramsBuffer);
        readWeatherParams(paramViews, this.#params);
        this.#lastSeq = readWeatherSeq(paramViews);
      } catch {
        paramViews = null;
      }
    }
    this.#paramViews = paramViews;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48_000;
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
        if (typeof m.id !== 'number' || !Number.isFinite(m.id)) break;
        const out: WeatherOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeDrops: this.#voice.activeDrops,
          pendingThunder: this.#voice.pendingThunderCount,
          activeThunder: this.#voice.activeThunderVoices,
          totalThunderArrived: this.#voice.totalThunderArrived,
          sharedParams: this.#paramViews !== null,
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
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    if (this.#stopped) {
      if (out) {
        for (let c = 0; c < out.length; c++) out[c]?.fill(0);
      }
      return false;
    }
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? null;
    if (this.#paramViews && (this.#blocks & (READ_EVERY_BLOCKS - 1)) === 0) {
      const seq = readWeatherSeq(this.#paramViews);
      if (seq !== 0 && (seq & 1) === 0 && seq !== this.#lastSeq) {
        if (readWeatherParams(this.#paramViews, this.#params)) {
          this.#lastSeq = seq;
        }
      }
    }
    const n = right ? Math.min(left.length, right.length) : left.length;
    this.#voice.render(left, right, n, this.#params);
    if (left.length > n) left.fill(0, n);
    if (right && right.length > n) right.fill(0, n);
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
        if (ch.length > copyLen) ch.fill(0, copyLen);
      }
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(WEATHER_PROCESSOR, WeatherProcessor);
}
