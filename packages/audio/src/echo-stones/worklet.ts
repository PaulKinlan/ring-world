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

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const opts = (options?.processorOptions ?? {}) as Partial<EchoStoneWorkletOptions>;
    if (opts.initialParams) sanitizeEchoStoneParams(opts.initialParams, this.#params);
    this.#voice = new EchoStoneVoice(sampleRate, this.#params);
    if (opts.initialTrigger && typeof opts.initialTrigger === 'object') {
      this.#voice.trigger(
        opts.initialTrigger.timbre,
        opts.initialTrigger.cadence,
        opts.initialTrigger.seed,
        opts.initialTrigger.patina,
      );
    }
    this.port.onmessage = (ev: MessageEvent<EchoStoneWorkletIn>) => this.#onMessage(ev?.data);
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
    const out = outputs[0];
    const left = out?.[0];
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

registerProcessor(ECHO_STONE_PROCESSOR, EchoStoneProcessor);
