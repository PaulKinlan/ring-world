// AudioWorkletProcessor 'arcward-ambience': zero-allocation procedural wind, shelter/submersion
// attenuation, and stereo-panned water proximity bed (docs/tasks/audio-ambience.md).
import { VIEW_SNAPSHOT_BYTES } from '@arcward/core';
import { SnapshotReader } from '@arcward/transport';
import { emptyMotion, FIXED_STRENGTH, readMotion } from '../wind-params.ts';
import { emptyAmbienceParams, mergeAmbienceParams, sanitizeAmbienceParams } from './params.ts';
import {
  AMBIENCE_PROCESSOR,
  type AmbienceIn,
  type AmbienceOut,
  type AmbienceWorkletOptions,
} from './protocol.ts';
import {
  type AmbienceViews,
  ambienceViews,
  readAmbienceParams,
  readAmbienceSeq,
} from './shared.ts';
import { AmbienceVoice } from './voice.ts';

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

/** Poll shared snapshots every 4 render quanta (512 frames, ~10.7 ms at 48 kHz). */
const READ_EVERY_BLOCKS = 4;

class AmbienceProcessor extends AudioWorkletProcessor {
  readonly #voice: AmbienceVoice;
  readonly #viewReader: SnapshotReader | null;
  readonly #paramViews: AmbienceViews | null;
  readonly #motion = emptyMotion();
  readonly #params = emptyAmbienceParams();
  readonly #fixedStrength: number;
  #heightM = 0;
  #speedMps = 0;
  #hasLiveMotion = false;
  #windOverride = -1;
  #stopped = false;
  #blocks = 0;
  #viewReads = 0;
  #failedViewReads = 0;
  #paramReads = 0;
  #failedParamReads = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts = (
      rawOpts !== null && rawOpts !== undefined && typeof rawOpts === 'object' ? rawOpts : {}
    ) as Partial<AmbienceWorkletOptions>;
    const rawFixed = opts.fixedStrength ?? FIXED_STRENGTH;
    this.#fixedStrength = Number.isFinite(rawFixed)
      ? Math.min(1, Math.max(0, rawFixed))
      : FIXED_STRENGTH;
    if (opts.initialParams) sanitizeAmbienceParams(opts.initialParams, this.#params);
    let viewReader: SnapshotReader | null = null;
    if (opts.view) {
      try {
        viewReader = new SnapshotReader(opts.view, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });
      } catch {
        viewReader = null;
      }
    }
    this.#viewReader = viewReader;
    let paramViews: AmbienceViews | null = null;
    if (opts.paramsBuffer) {
      try {
        paramViews = ambienceViews(opts.paramsBuffer);
      } catch {
        paramViews = null;
      }
    }
    this.#paramViews = paramViews;
    const safeSr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48_000;
    this.#voice = new AmbienceVoice(
      safeSr,
      opts.seed ?? 0x9e37_79b9,
      this.#params,
      0,
      0,
      this.#fixedStrength,
    );
    this.port.onmessage = (ev: MessageEvent<AmbienceIn>) => {
      if (ev?.data) this.#onMessage(ev.data);
    };
  }

  #onMessage(m: AmbienceIn): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeAmbienceParams(this.#params, m.params);
        break;
      case 'windOverride':
        this.#windOverride =
          m.strength === null || !Number.isFinite(m.strength)
            ? -1
            : Math.min(1, Math.max(0, m.strength));
        break;
      case 'stats': {
        if (typeof m.id !== 'number' || !Number.isFinite(m.id)) break;
        const out: AmbienceOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          viewReads: this.#viewReads,
          failedViewReads: this.#failedViewReads,
          paramReads: this.#paramReads,
          failedParamReads: this.#failedParamReads,
          windLevel: this.#voice.windLevel,
          waterLevel: this.#voice.waterLevel,
          sharedView: this.#viewReader !== null,
          sharedParams: this.#paramViews !== null,
        };
        try {
          this.port.postMessage(out);
        } catch {
          // Ignore closed port during teardown.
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
    const n = right ? Math.min(left.length, right.length) : left.length;

    if (this.#blocks % READ_EVERY_BLOCKS === 0) {
      if (this.#viewReader) {
        this.#viewReads++;
        const m = this.#motion;
        if (readMotion(this.#viewReader.views, m)) {
          // Sequence 0 means no snapshot has been committed yet; signed int32 wraps into negative even values.
          if (m.seq !== 0 && Number.isFinite(m.heightM) && Number.isFinite(m.speedMps)) {
            this.#heightM = m.heightM;
            this.#speedMps = Math.max(0, m.speedMps);
            this.#hasLiveMotion = true;
          }
        } else {
          this.#failedViewReads++;
        }
      }
      if (this.#paramViews) {
        this.#paramReads++;
        if (!readAmbienceParams(this.#paramViews, this.#params)) {
          // Sequence 0 before the first writer commit is expected; count only torn/contended reads.
          if (readAmbienceSeq(this.#paramViews) !== 0) {
            this.#failedParamReads++;
          }
        }
      }
    }

    const override =
      this.#windOverride >= 0 ? this.#windOverride : this.#hasLiveMotion ? -1 : this.#fixedStrength;
    this.#voice.render(left, right, n, this.#heightM, this.#speedMps, this.#params, override);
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

registerProcessor(AMBIENCE_PROCESSOR, AmbienceProcessor);
