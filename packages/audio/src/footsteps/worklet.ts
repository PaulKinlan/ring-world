// AudioWorkletProcessor `'arcward-footsteps'`: zero-allocation material-aware footsteps & landing
// impact synthesizer (`#1172`).
import {
  FOOTSTEP_PROCESSOR,
  type FootstepIn,
  type FootstepOut,
  type FootstepWorkletOptions,
} from './protocol.ts';
import {
  type FootstepViews,
  footstepViews,
  readFootstepParams,
  readFootstepSeq,
} from './shared.ts';
import { emptyFootstepParams, mergeFootstepParams, sanitizeFootstepParams } from './types.ts';
import { FootstepVoice } from './voice.ts';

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

class FootstepProcessor extends AudioWorkletProcessor {
  readonly #voice: FootstepVoice;
  readonly #paramViews: FootstepViews | null;
  readonly #params = emptyFootstepParams();
  #lastSeq = 0;
  #stopped = false;
  #blocks = 0;

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts = (
      rawOpts !== null && rawOpts !== undefined && typeof rawOpts === 'object' ? rawOpts : {}
    ) as Partial<FootstepWorkletOptions>;
    if (opts.initialParams) sanitizeFootstepParams(opts.initialParams, this.#params);
    let paramViews: FootstepViews | null = null;
    if (opts.paramsBuffer) {
      try {
        paramViews = footstepViews(opts.paramsBuffer);
        readFootstepParams(paramViews, this.#params);
        this.#lastSeq = readFootstepSeq(paramViews);
      } catch {
        paramViews = null;
      }
    }
    this.#paramViews = paramViews;
    const safeSr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48_000;
    this.#voice = new FootstepVoice(safeSr, opts.seed ?? 0x9e37_79b9, this.#params);
    this.port.onmessage = (ev: MessageEvent<FootstepIn>) => this.#onMessage(ev?.data);
  }

  #onMessage(m: FootstepIn | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'trigger':
        this.#voice.trigger(m.material, m.kind, m.intensity, m.pan);
        break;
      case 'params':
        mergeFootstepParams(this.#params, m.params);
        break;
      case 'stats': {
        if (typeof m.id !== 'number' || !Number.isFinite(m.id)) break;
        const out: FootstepOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeVoices: this.#voice.activeVoices,
          totalTriggered: this.#voice.totalTriggered,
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
      const seq = readFootstepSeq(this.#paramViews);
      if (seq !== 0 && (seq & 1) === 0 && seq !== this.#lastSeq) {
        if (readFootstepParams(this.#paramViews, this.#params)) {
          this.#lastSeq = seq;
        }
      }
    }
    const n = right ? Math.min(left.length, right.length) : left.length;
    this.#voice.render(left, right, n, this.#params);
    if (left.length > n) left.fill(0, n);
    if (right && right.length > n) right.fill(0, n);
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

registerProcessor(FOOTSTEP_PROCESSOR, FootstepProcessor);
