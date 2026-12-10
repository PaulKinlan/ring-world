// AudioWorklet processor 'arcward-wind': wind whose strength follows the player's height
// and speed, read from the sim's view snapshot in shared memory (docs/design/14). With no
// shared memory it plays at a fixed strength.
//
// Loaded by `startAudio` with `audioWorklet.addModule`. Runs on the audio thread:
// `process` allocates nothing.
import { VIEW_SNAPSHOT_BYTES } from '@arcward/core';
import { SnapshotReader } from '@arcward/transport';
import { emptyMotion, FIXED_STRENGTH, readMotion, windStrength } from '../wind-params.ts';
import { WIND_PROCESSOR, type WindIn, type WindOptions, type WindOut } from './protocol.ts';
import { WindVoice } from './wind-voice.ts';

interface WorkletPortLike {
  onmessage: ((ev: { readonly data?: unknown }) => void) | null;
  postMessage(data: unknown): void;
}

// The AudioWorkletGlobalScope is not in TypeScript's DOM lib.
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options?: AudioWorkletNodeOptions) => unknown,
): void;
declare class AudioWorkletProcessor {
  readonly port: WorkletPortLike;
  constructor(options?: AudioWorkletNodeOptions);
}

const BaseProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {} as unknown as typeof AudioWorkletProcessor);

/** Read the snapshot every this many blocks (128 frames each): about 12 ms at 44.1 kHz. */
const READ_EVERY_BLOCKS = 4;

export class WindProcessor extends BaseProcessor {
  readonly #voice: WindVoice;
  readonly #reader: SnapshotReader | null;
  readonly #motion = emptyMotion();
  #fixed: number;
  #override = -1;
  #target: number;
  #stopped = false;
  #blocks = 0;
  #reads = 0;
  #failedReads = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawOpts = options?.processorOptions;
    const opts = (
      rawOpts !== null &&
      rawOpts !== undefined &&
      typeof rawOpts === 'object' &&
      !Array.isArray(rawOpts)
        ? rawOpts
        : {}
    ) as Partial<WindOptions>;
    const rawFixed = opts.fixedStrength ?? FIXED_STRENGTH;
    this.#fixed =
      typeof rawFixed === 'number' && Number.isFinite(rawFixed)
        ? Math.min(1, Math.max(0, rawFixed))
        : FIXED_STRENGTH;
    this.#target = this.#fixed;
    let reader: SnapshotReader | null = null;
    if (opts.view) {
      try {
        reader = new SnapshotReader(opts.view, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });
      } catch {
        reader = null;
      }
    }
    this.#reader = reader;
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#voice = new WindVoice(sr, this.#target);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) =>
        this.#onMessage(ev?.data as WindIn | null | undefined);
    }
  }

  #onMessage(m: WindIn | null | undefined): void {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    switch (m.type) {
      case 'override':
        this.#override =
          m.strength === null || typeof m.strength !== 'number' || !Number.isFinite(m.strength)
            ? -1
            : Math.min(1, Math.max(0, m.strength));
        // Back to the fixed strength until the next snapshot read (none without shared memory).
        if (this.#override < 0) this.#target = this.#fixed;
        break;
      case 'stats': {
        const out: WindOut = {
          type: 'stats',
          id: m.id,
          blocks: this.#blocks,
          reads: this.#reads,
          failedReads: this.#failedReads,
          strength: this.#voice.strength,
          shared: this.#reader !== null,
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

  process(
    _inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
  ): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    if (!Array.isArray(out) || out.length === 0) return true;
    const left = out[0];
    if (!(left instanceof Float32Array) || left.length === 0) return true;
    const right =
      out.length > 1 && out[1] instanceof Float32Array && out[1].length >= left.length
        ? out[1]
        : null;
    if (this.#override >= 0) {
      this.#target = this.#override;
    } else if (this.#reader && this.#blocks % READ_EVERY_BLOCKS === 0) {
      this.#reads++;
      const m = this.#motion;
      if (readMotion(this.#reader.views, m)) {
        // Sequence 0: the sim has not written yet, so keep the fixed strength.
        if (m.seq === 0) {
          this.#target = this.#fixed;
        } else if (Number.isFinite(m.heightM) && Number.isFinite(m.speedMps)) {
          this.#target = windStrength(m.heightM, Math.max(0, m.speedMps));
        }
      } else {
        this.#failedReads++;
      }
    }
    this.#voice.render(left, right, left.length, this.#target);
    // Any further output channels copy the left one (length-clamped, zero allocations).
    for (let c = 2; c < out.length; c++) {
      const extra = out[c];
      if (!(extra instanceof Float32Array)) continue;
      const len = Math.min(extra.length, left.length);
      for (let i = 0; i < len; i++) {
        extra[i] = left[i] ?? 0;
      }
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(WIND_PROCESSOR, WindProcessor);
  } catch {
    // Processor may already be registered in hot-reload or test harnesses.
  }
}
