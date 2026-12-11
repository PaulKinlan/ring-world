// AudioWorkletProcessor `'arcward-echo-stones'`: runs `EchoStoneVoice` with zero heap allocations
// inside `process()` (`docs/tasks/audio-echo-stones.md`, Refs #193).
import {
  ECHO_STONE_PROCESSOR,
  type EchoStoneWorkletIn,
  type EchoStoneWorkletOptions,
} from './protocol.ts';
import {
  emptyEchoStoneParams,
  emptyEchoStoneRenderFrame,
  mergeEchoStoneParams,
  sanitizeEchoStoneParams,
} from './types.ts';
import { EchoStoneVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

class EchoStoneProcessor extends AudioWorkletProcessor {
  readonly #voice: EchoStoneVoice;
  readonly #params = emptyEchoStoneParams();
  readonly #frame = emptyEchoStoneRenderFrame();
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts: Partial<EchoStoneWorkletOptions> =
      rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)
        ? (rawOpts as Partial<EchoStoneWorkletOptions>)
        : {};
    if (opts.initialParams) sanitizeEchoStoneParams(opts.initialParams, this.#params);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#voice = new EchoStoneVoice(sr, this.#params);
    if (opts.initialTrigger && typeof opts.initialTrigger === 'object') {
      this.#voice.trigger(
        opts.initialTrigger.timbre,
        opts.initialTrigger.cadence,
        opts.initialTrigger.seed,
        opts.initialTrigger.patina,
      );
    }
    if (Array.isArray(opts.initialStrikes)) {
      for (let i = 0; i < opts.initialStrikes.length; i++) {
        const s = opts.initialStrikes[i];
        if (!s || typeof s !== 'object') continue;
        this.#voice.strike(s.timbre, s.hz, s.velocity, s.patina, s.seed, s.pan, s.noteId);
      }
    }
    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<EchoStoneWorkletIn>) => this.#onMessage(ev?.data);
    }
  }

  #onMessage(m: EchoStoneWorkletIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeEchoStoneParams(this.#params, m.params);
        break;
      case 'trigger':
        this.#voice.trigger(m.timbre, m.cadence, m.seed, m.patina);
        break;
      case 'strike':
        if (m.strike && typeof m.strike === 'object') {
          const s = m.strike;
          this.#voice.strike(s.timbre, s.hz, s.velocity, s.patina, s.seed, s.pan, s.noteId);
        }
        break;
      case 'releaseStrike':
        this.#voice.releaseStrike(m.noteId);
        break;
      case 'fadeStop':
        this.#voice.stop();
        break;
      case 'stop':
        this.#stopped = true;
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    if (!Array.isArray(out)) return true;
    const left = out[0];
    if (!left) return true;
    const right = out[1] ?? null;

    this.#voice.render(left, right, left.length, this.#params, this.#frame);
    for (let c = 2; c < out.length; c++) {
      const ch = out[c];
      if (!ch) continue;
      if (ch.length === left.length) ch.set(left);
      else {
        const copyLen = Math.min(ch.length, left.length);
        for (let i = 0; i < copyLen; i++) ch[i] = left[i] ?? 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(ECHO_STONE_PROCESSOR, EchoStoneProcessor);
}
