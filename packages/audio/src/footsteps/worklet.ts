// AudioWorkletProcessor `'arcward-footsteps'`: zero-allocation material-aware footsteps & landing
// impact synthesizer (`#1172`).
import {
  FOOTSTEP_PROCESSOR,
  type FootstepIn,
  type FootstepOut,
  type FootstepWorkletOptions,
} from './protocol.ts';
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

class FootstepProcessor extends AudioWorkletProcessor {
  readonly #voice: FootstepVoice;
  readonly #params = emptyFootstepParams();
  #stopped = false;
  #blocks = 0;

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts = (
      rawOpts !== null && rawOpts !== undefined && typeof rawOpts === 'object' ? rawOpts : {}
    ) as Partial<FootstepWorkletOptions>;
    if (opts.initialParams) sanitizeFootstepParams(opts.initialParams, this.#params);
    this.#voice = new FootstepVoice(sampleRate, opts.seed ?? 0x9e37_79b9, this.#params);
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
        const out: FootstepOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          activeVoices: this.#voice.activeVoices,
          totalTriggered: this.#voice.totalTriggered,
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
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? null;
    this.#voice.render(left, right, left.length, this.#params);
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

registerProcessor(FOOTSTEP_PROCESSOR, FootstepProcessor);
