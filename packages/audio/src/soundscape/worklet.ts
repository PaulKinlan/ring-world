// AudioWorkletProcessor `'arcward-soundscape'`: reads shared view motion & lock-free SoundscapeParams
// every 4 render quanta (or via postMessage fallback) with zero allocations inside `process()`.
import { VIEW_SNAPSHOT_BYTES } from '@arcward/core';
import { SnapshotReader } from '@arcward/transport';
import { emptyMotion, FIXED_STRENGTH, readMotion } from '../wind-params.ts';
import {
  emptySoundscapeParams,
  mergeSoundscapeParams,
  sanitizeSoundscapeParams,
} from './params.ts';
import {
  SOUNDSCAPE_PROCESSOR,
  type SoundscapeIn,
  type SoundscapeOut,
  type SoundscapeWorkletOptions,
} from './protocol.ts';
import {
  readSoundscapeParams,
  readSoundscapeSeq,
  type SoundscapeViews,
  soundscapeViews,
} from './shared.ts';
import { SoundscapeVoice } from './voice.ts';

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

class SoundscapeProcessor extends AudioWorkletProcessor {
  readonly #voice: SoundscapeVoice;
  readonly #viewReader: SnapshotReader | null;
  readonly #paramViews: SoundscapeViews | null;
  readonly #motion = emptyMotion();
  readonly #params = emptySoundscapeParams();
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
    ) as Partial<SoundscapeWorkletOptions>;
    const rawFixed = opts.fixedStrength ?? FIXED_STRENGTH;
    this.#fixedStrength = Number.isFinite(rawFixed)
      ? Math.min(1, Math.max(0, rawFixed))
      : FIXED_STRENGTH;
    if (opts.initialParams) sanitizeSoundscapeParams(opts.initialParams, this.#params);
    let viewReader: SnapshotReader | null = null;
    if (opts.view) {
      try {
        viewReader = new SnapshotReader(opts.view, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });
      } catch {
        viewReader = null;
      }
    }
    this.#viewReader = viewReader;
    let paramViews: SoundscapeViews | null = null;
    if (opts.paramsBuffer) {
      try {
        paramViews = soundscapeViews(opts.paramsBuffer);
      } catch {
        paramViews = null;
      }
    }
    this.#paramViews = paramViews;
    const initH =
      opts.initialHeightM !== undefined && Number.isFinite(opts.initialHeightM)
        ? opts.initialHeightM
        : 0;
    const initS =
      opts.initialSpeedMps !== undefined && Number.isFinite(opts.initialSpeedMps)
        ? Math.max(0, opts.initialSpeedMps)
        : 0;
    if (opts.initialHeightM !== undefined || opts.initialSpeedMps !== undefined) {
      this.#heightM = initH;
      this.#speedMps = initS;
      this.#hasLiveMotion = true;
    }
    const safeSr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48_000;
    this.#voice = new SoundscapeVoice(
      safeSr,
      opts.seed ?? 0x9e37_79b9,
      this.#params,
      initH,
      initS,
      this.#hasLiveMotion ? -1 : this.#fixedStrength,
    );
    this.port.onmessage = (ev: MessageEvent<SoundscapeIn>) => {
      if (ev?.data) this.#onMessage(ev.data);
    };
  }

  #onMessage(m: SoundscapeIn): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'params':
        mergeSoundscapeParams(this.#params, m.params);
        break;
      case 'motion':
        if (Number.isFinite(m.heightM) && Number.isFinite(m.speedMps)) {
          this.#heightM = m.heightM;
          this.#speedMps = Math.max(0, m.speedMps);
          this.#hasLiveMotion = true;
        }
        break;
      case 'windOverride':
        this.#windOverride =
          m.strength === null || !Number.isFinite(m.strength)
            ? -1
            : Math.min(1, Math.max(0, m.strength));
        break;
      case 'stats': {
        if (typeof m.id !== 'number' || !Number.isFinite(m.id)) break;
        const out: SoundscapeOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          viewReads: this.#viewReads,
          failedViewReads: this.#failedViewReads,
          paramReads: this.#paramReads,
          failedParamReads: this.#failedParamReads,
          windLevel: this.#voice.windLevel,
          waterLevel: this.#voice.waterLevel,
          rimLevel: this.#voice.rimLevel,
          caveLevel: this.#voice.caveLevel,
          waterfallLevel: this.#voice.waterfallLevel,
          foliageLevel: this.#voice.foliageLevel,
          craftLevel: this.#voice.craftLevel,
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
        if (!readSoundscapeParams(this.#paramViews, this.#params)) {
          if (readSoundscapeSeq(this.#paramViews) !== 0) {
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

registerProcessor(SOUNDSCAPE_PROCESSOR, SoundscapeProcessor);
