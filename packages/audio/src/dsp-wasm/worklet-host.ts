// Shared AudioWorkletProcessor host factory eliminating per-voice boilerplate while preserving
// each `<voice>/worklet.ts` entry point for self-contained Vite/Rollup bundling.

interface WorkletPortLike {
  onmessage: ((ev: { readonly data?: unknown }) => void) | null;
  postMessage(data: unknown): void;
}

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: WorkletPortLike;
  constructor(options?: AudioWorkletNodeOptions);
  process(
    inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
    parameters?: Readonly<Record<string, Float32Array>>,
  ): boolean;
}

export interface AudioWorkletEngineAdapter<Msg = Record<string, unknown>> {
  handleMessage?(msg: Msg, postMessage: (data: unknown) => void): void;
  processStereo(outL: Float32Array, outR: Float32Array | null, frames: number): void;
  dispose?(): void;
}

export interface CreateStereoWorkletOptions<Msg = Record<string, unknown>> {
  /** Chunk cap for adapters that read `outL.length` (default 128). Pass `0` for direct pass-through. */
  readonly maxChunkFrames?: number;
  createAdapter(sampleRate: number, processorOptions: unknown): AudioWorkletEngineAdapter<Msg>;
}

export interface StereoWorkletProcessorInstance {
  readonly port: WorkletPortLike;
  process(
    inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
    parameters?: Readonly<Record<string, Float32Array>>,
  ): boolean;
}

export type StereoWorkletProcessorCtor = new (
  options?: AudioWorkletNodeOptions,
) => StereoWorkletProcessorInstance;

export function finiteWorkletNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function createStereoEngineWorklet<Msg = Record<string, unknown>>(
  opts: CreateStereoWorkletOptions<Msg>,
): StereoWorkletProcessorCtor {
  const BaseProcessor: typeof AudioWorkletProcessor =
    typeof AudioWorkletProcessor === 'function'
      ? AudioWorkletProcessor
      : (class {} as unknown as typeof AudioWorkletProcessor);
  const chunkCap = opts.maxChunkFrames ?? 128;

  return class SharedStereoWorkletProcessor extends BaseProcessor {
    readonly #adapter: AudioWorkletEngineAdapter<Msg>;
    readonly #scratchL: Float32Array | null;
    readonly #scratchR: Float32Array | null;
    #stopped = false;

    constructor(options?: AudioWorkletNodeOptions) {
      super(options);
      const sr =
        typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
          ? sampleRate
          : 48_000;
      this.#scratchL = chunkCap > 0 ? new Float32Array(chunkCap) : null;
      this.#scratchR = chunkCap > 0 ? new Float32Array(chunkCap) : null;
      const rawOpts = options?.processorOptions;
      const procOpts =
        rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts) ? rawOpts : undefined;
      this.#adapter = opts.createAdapter(sr, procOpts);

      if (this.port) {
        const post = (payload: unknown): void => {
          try {
            this.port.postMessage(payload);
          } catch {
            // Port may be closed during teardown.
          }
        };
        this.port.onmessage = (ev: { readonly data?: unknown }) => {
          if (!ev || typeof ev !== 'object') return;
          const data = ev.data as (Msg & { readonly type?: string }) | null | undefined;
          if (!data || typeof data !== 'object' || Array.isArray(data)) return;
          if (data.type === 'stop') {
            this.#stopped = true;
            this.#adapter.dispose?.();
            return;
          }
          this.#adapter.handleMessage?.(data, post);
        };
      }
    }

    override process(
      _inputs: readonly (readonly Float32Array[])[],
      outputs: readonly (readonly Float32Array[])[],
    ): boolean {
      if (this.#stopped) return false;
      if (!Array.isArray(outputs) || outputs.length === 0) return true;
      const bus = outputs[0];
      if (!Array.isArray(bus) || bus.length === 0) return true;
      const ch0 = bus[0];
      if (!(ch0 instanceof Float32Array) || ch0.length === 0) return true;
      const n = ch0.length;
      const ch1 =
        bus.length > 1 && bus[1] instanceof Float32Array && bus[1].length > 0 ? bus[1] : null;

      if (chunkCap <= 0 || (ch1 && ch1.length >= n)) {
        this.#adapter.processStereo(ch0, ch1, n);
      } else if (this.#scratchL && this.#scratchR) {
        const l = this.#scratchL;
        const r = this.#scratchR;
        let offset = 0;
        while (offset < n) {
          const take = Math.min(chunkCap, n - offset);
          const sL = take === chunkCap ? l : l.subarray(0, take);
          const sR = take === chunkCap ? r : r.subarray(0, take);
          this.#adapter.processStereo(sL, sR, take);
          const ch1Take = ch1 ? Math.min(take, Math.max(0, ch1.length - offset)) : 0;
          if (ch1 && ch1Take > 0) {
            for (let i = 0; i < take; i++) {
              ch0[offset + i] = sL[i] ?? 0;
            }
            for (let i = 0; i < ch1Take; i++) {
              ch1[offset + i] = sR[i] ?? 0;
            }
          } else {
            for (let i = 0; i < take; i++) {
              ch0[offset + i] = 0.5 * ((sL[i] ?? 0) + (sR[i] ?? 0));
            }
          }
          offset += take;
        }
      }

      for (let ch = 2; ch < bus.length; ch++) {
        const extra = bus[ch];
        if (!(extra instanceof Float32Array)) continue;
        const len = Math.min(extra.length, n);
        for (let i = 0; i < len; i++) {
          extra[i] = ch0[i] ?? 0;
        }
      }
      return true;
    }
  };
}
