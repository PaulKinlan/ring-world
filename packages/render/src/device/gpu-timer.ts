// GPU time per pass from timestamp queries, into obs.hist(gpuPassMetric(pass)) (core
// metric-names.ts), plus whole-frame GPU pass-sum (`gpu.frame`) and GPU wall-clock span
// (`render.gpu_span`, maxEnd - minBegin across timed passes to expose inter-pass bubbles/stalls).
//
// On timed frames, GpuTimer wraps the GPUCommandEncoder passed to each RenderPass and
// ToneMap so every actual beginRenderPass / beginComputePass attaches `timestampWrites`
// (`beginningOfPassWriteIndex`, `endOfPassWriteIndex`) directly onto the real GPU pass.
// Attaching timestamps to real passes (rather than standalone empty compute-pass markers)
// prevents Apple Metal 3's command-buffer optimizer from eliding them (#209), requires no
// changes to RenderPass / FrameContext, and sums multi-pass segments (e.g. LUT compute +
// render pass) into one histogram sample per segment. Segments that begin no timed GPU pass
// in a frame are omitted from their per-pass histogram rather than recording a 0 ms sample
// (#5608), while `gpu.frame` still records the full frame sum.
//
// One frame in TIME_EVERY is timed. Readback uses a small ring of mappable buffers. If
// every buffer is still waiting to be mapped, that frame is not timed (counted as
// `gpu.timer.skipped`). Results arrive a frame or two late, which does not matter for
// histograms. Browsers may round timestamps (100 us in Chrome without the WebGPU
// developer features flag), so single small passes read as 0 or 0.1 ms; the histograms
// are still right on average over many frames.
import { GPU_FRAME_METRIC, GPU_SPAN_METRIC, gpuPassMetric } from '@arcward/core';
import { type Hist, obs } from '@arcward/obs';

/**
 * The histogram for a pass, or undefined for a reserved name (`frame`, `tick`): such a
 * pass is reported once as an error and not timed, so no two passes share a histogram.
 */
function passHist(name: string): Hist | undefined {
  try {
    return obs.hist(gpuPassMetric(name));
  } catch (e) {
    obs.error(e, { kind: 'render.pass', phase: 'timing', pass: name });
    return undefined;
  }
}

/** Most timed segments per frame (passes plus tone map; covers 52+ High scenery passes + tail resolve/post). */
export const MAX_SEGMENTS = 128;
/** Most WebGPU render/compute passes timed in one frame (2 timestamp slots each; <= 4096 WebGPU query limit). */
export const MAX_PASS_WRITES = 256;
const SLOTS = MAX_PASS_WRITES * 2;
const RING = 3;
/** Frames between timed frames: 15 samples a second at 60 fps is plenty for 5 s histograms. */
export const TIME_EVERY = 4;

interface Readback {
  buffer: GPUBuffer;
  /** 0 free, 1 copied this frame, 2 mapping. */
  state: number;
  writeCount: number;
  segmentCount: number;
  segmentIds: Uint8Array;
  segmentWrites: Uint16Array;
  totals: Float64Array;
  hists: (Hist | undefined)[];
  onMapped: () => void;
  onFailed: () => void;
}

export class GpuTimer {
  readonly enabled: boolean;
  #querySet: GPUQuerySet | null = null;
  #resolve: GPUBuffer | null = null;
  readonly #ring: Readback[] = [];
  readonly #writes: GPURenderPassTimestampWrites[] = [];
  readonly #proxy: GPUCommandEncoder;
  #current: Readback | null = null;
  #encoder: GPUCommandEncoder | null = null;
  #activeSegment = -1;
  #writeCount = 0;
  #frame = 0;
  #names: string[] = [];
  #hists: (Hist | undefined)[] = [];
  #frameHist: Hist | null = null;
  #spanHist: Hist | null = null;
  #onFrameTotal: ((totalMs: number) => void) | null = null;
  #destroyed = false;

  readonly #beginRenderPass = (descriptor: GPURenderPassDescriptor): GPURenderPassEncoder => {
    const encoder = this.#encoder;
    if (!encoder) throw new Error('GpuTimer encoder wrapper used outside a timed frame');
    const rb = this.#current;
    const seg = this.#activeSegment;
    if (
      rb &&
      seg >= 0 &&
      descriptor.timestampWrites == null &&
      this.#writeCount < MAX_PASS_WRITES
    ) {
      const slot = this.#writeCount;
      const pass = encoder.beginRenderPass({ ...descriptor, timestampWrites: this.#writes[slot] });
      rb.segmentIds[slot] = seg;
      rb.segmentWrites[seg] = (rb.segmentWrites[seg] ?? 0) + 1;
      this.#writeCount = slot + 1;
      return pass;
    }
    return encoder.beginRenderPass(descriptor);
  };

  readonly #beginComputePass = (descriptor?: GPUComputePassDescriptor): GPUComputePassEncoder => {
    const encoder = this.#encoder;
    if (!encoder) throw new Error('GpuTimer encoder wrapper used outside a timed frame');
    const rb = this.#current;
    const seg = this.#activeSegment;
    if (
      rb &&
      seg >= 0 &&
      descriptor?.timestampWrites == null &&
      this.#writeCount < MAX_PASS_WRITES
    ) {
      const slot = this.#writeCount;
      const tw = this.#writes[slot];
      const desc = descriptor ? { ...descriptor, timestampWrites: tw } : { timestampWrites: tw };
      const pass = encoder.beginComputePass(desc);
      rb.segmentIds[slot] = seg;
      rb.segmentWrites[seg] = (rb.segmentWrites[seg] ?? 0) + 1;
      this.#writeCount = slot + 1;
      return pass;
    }
    return encoder.beginComputePass(descriptor);
  };

  constructor(
    device: GPUDevice,
    timestamps: boolean,
    onFrameTotal: ((totalMs: number) => void) | null = null,
  ) {
    this.enabled = timestamps;
    this.#onFrameTotal = onFrameTotal;
    this.#proxy = new Proxy({} as GPUCommandEncoder, {
      get: (_target, prop) => {
        if (prop === 'beginRenderPass') return this.#beginRenderPass;
        if (prop === 'beginComputePass') return this.#beginComputePass;
        const encoder = this.#encoder;
        if (!encoder) throw new Error('GpuTimer encoder wrapper used outside a timed frame');
        const value: unknown = Reflect.get(encoder, prop, encoder);
        return typeof value === 'function' ? value.bind(encoder) : value;
      },
      set: (_target, prop, value) => {
        const encoder = this.#encoder;
        if (!encoder) return false;
        return Reflect.set(encoder, prop, value, encoder);
      },
    });
    if (!timestamps) return;
    try {
      const bufQueryResolve =
        typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.QUERY_RESOLVE : 0x0200;
      const bufCopySrc = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
      const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
      const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
      this.#querySet = device.createQuerySet({
        type: 'timestamp',
        count: SLOTS,
        label: 'gpu-timer',
      });
      this.#resolve = device.createBuffer({
        size: SLOTS * 8,
        usage: bufQueryResolve | bufCopySrc,
        label: 'gpu-timer resolve',
      });
      for (let i = 0; i < MAX_PASS_WRITES; i++) {
        this.#writes.push({
          querySet: this.#querySet,
          beginningOfPassWriteIndex: i * 2,
          endOfPassWriteIndex: i * 2 + 1,
        });
      }
      for (let i = 0; i < RING; i++) {
        const rb: Readback = {
          buffer: device.createBuffer({
            size: SLOTS * 8,
            usage: bufMapRead | bufCopyDst,
            label: `gpu-timer readback ${i}`,
          }),
          state: 0,
          writeCount: 0,
          segmentCount: 0,
          segmentIds: new Uint8Array(MAX_PASS_WRITES),
          segmentWrites: new Uint16Array(MAX_SEGMENTS),
          totals: new Float64Array(MAX_SEGMENTS),
          hists: [],
          onMapped: () => this.#read(rb),
          onFailed: () => {
            rb.state = 0;
          },
        };
        this.#ring.push(rb);
      }
      this.#frameHist = obs.hist(GPU_FRAME_METRIC);
      this.#spanHist = obs.hist(GPU_SPAN_METRIC);
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  /**
   * Registers a callback invoked with the exact summed GPU duration (ms) across all timed
   * segments whenever a timestamp readback completes (for dynamic resolution scaling). Pass
   * `null` to clear.
   */
  setOnFrameTotal(cb: ((totalMs: number) => void) | null): void {
    this.#onFrameTotal = cb;
  }

  /** Sets the names of the segments timed each frame, in order. Call when passes change. */
  setSegments(names: readonly string[]): void {
    const n = Math.min(names.length, MAX_SEGMENTS);
    this.#names = names.slice(0, n);
    this.#hists = this.#names.map(passHist);
    if (this.enabled && !this.#destroyed) {
      this.#frameHist = obs.hist(GPU_FRAME_METRIC);
      this.#spanHist = obs.hist(GPU_SPAN_METRIC);
    }
  }

  /**
   * Starts a frame. Returns a wrapped encoder that attaches timestampWrites to render and
   * compute passes when this frame is timed, or the original `encoder` otherwise.
   */
  begin(encoder: GPUCommandEncoder): GPUCommandEncoder {
    this.#current = null;
    this.#encoder = null;
    this.#activeSegment = -1;
    this.#writeCount = 0;
    if (!this.enabled || this.#destroyed) return encoder;
    // Readback allocates (a promise and a mapped range), so time 1 frame in TIME_EVERY.
    if (++this.#frame % TIME_EVERY !== 0) return encoder;
    for (let i = 0; i < this.#ring.length; i++) {
      const rb = this.#ring[i] as Readback;
      if (rb.state === 0) {
        rb.segmentWrites.fill(0);
        this.#current = rb;
        this.#encoder = encoder;
        return this.#proxy;
      }
    }
    obs.count('gpu.timer.skipped', 1);
    return encoder;
  }

  /** Routes subsequent render/compute passes on the wrapped encoder to segment `index`. */
  beginSegment(index: number): void {
    this.#activeSegment = this.#current && index >= 0 && index < this.#names.length ? index : -1;
  }

  /** Stops attaching timestamps until the next `beginSegment` call. */
  endSegment(): void {
    this.#activeSegment = -1;
  }

  /** Resolves this frame's timestamps. Call after the last segment, before finish(). */
  resolve(encoder: GPUCommandEncoder): void {
    const rb = this.#current;
    this.#encoder = null;
    this.#activeSegment = -1;
    if (!rb || !this.#querySet || !this.#resolve || this.#writeCount === 0) {
      this.#current = null;
      return;
    }
    const queryCount = this.#writeCount * 2;
    encoder.resolveQuerySet(this.#querySet, 0, queryCount, this.#resolve, 0);
    encoder.copyBufferToBuffer(this.#resolve, 0, rb.buffer, 0, queryCount * 8);
    rb.writeCount = this.#writeCount;
    rb.segmentCount = this.#names.length;
    rb.hists = this.#hists;
    rb.state = 1;
  }

  /** Forgets this frame (it will not be submitted). */
  abort(): void {
    if (this.#current?.state === 1) this.#current.state = 0;
    this.#current = null;
    this.#encoder = null;
    this.#activeSegment = -1;
    this.#writeCount = 0;
  }

  /** Starts the readback. Call after queue.submit(). */
  afterSubmit(): void {
    const rb = this.#current;
    this.#current = null;
    if (rb?.state !== 1) return;
    rb.state = 2;
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
    try {
      rb.buffer.mapAsync(mapRead, 0, rb.writeCount * 16).then(rb.onMapped, rb.onFailed);
    } catch {
      rb.state = 0;
    }
  }

  #read(rb: Readback): void {
    if (this.#destroyed) return;
    let frameTotalMs = 0;
    let ok = false;
    try {
      // Subtract u64 nanosecond pairs via 32-bit halves: no BigInt allocation and exact
      // even when the monotonic GPU counter exceeds 2^53 ns (~104 days).
      const words = new Uint32Array(rb.buffer.getMappedRange(0, rb.writeCount * 16));
      rb.totals.fill(0, 0, rb.segmentCount);
      let hasSpan = false;
      let minBeginHi = 0;
      let minBeginLo = 0;
      let maxEndHi = 0;
      let maxEndLo = 0;
      for (let k = 0; k < rb.writeCount; k++) {
        const base = k * 4;
        const bLo = words[base] ?? 0;
        const bHi = words[base + 1] ?? 0;
        const eLo = words[base + 2] ?? 0;
        const eHi = words[base + 3] ?? 0;
        const dHi = eHi - bHi;
        const dLo = eLo - bLo;
        const ms = Math.max(0, dHi * 4294967296 + dLo) / 1e6;
        const seg = rb.segmentIds[k] ?? 0;
        if (seg < rb.segmentCount) rb.totals[seg] = (rb.totals[seg] ?? 0) + ms;
        if (bLo !== 0 || bHi !== 0 || eLo !== 0 || eHi !== 0) {
          if (!hasSpan) {
            hasSpan = true;
            minBeginHi = bHi;
            minBeginLo = bLo;
            maxEndHi = eHi;
            maxEndLo = eLo;
          } else {
            if (bHi < minBeginHi || (bHi === minBeginHi && bLo < minBeginLo)) {
              minBeginHi = bHi;
              minBeginLo = bLo;
            }
            if (eHi > maxEndHi || (eHi === maxEndHi && eLo > maxEndLo)) {
              maxEndHi = eHi;
              maxEndLo = eLo;
            }
          }
        }
      }
      for (let s = 0; s < rb.segmentCount; s++) {
        if ((rb.segmentWrites[s] ?? 0) === 0) continue;
        const segMs = rb.totals[s] ?? 0;
        rb.hists[s]?.add(segMs);
        frameTotalMs += segMs;
      }
      const frameWallMs = hasSpan
        ? Math.max(0, (maxEndHi - minBeginHi) * 4294967296 + (maxEndLo - minBeginLo)) / 1e6
        : 0;
      this.#frameHist?.add(frameTotalMs);
      this.#spanHist?.add(frameWallMs);
      obs.gauge('render.gpu_passes', rb.writeCount);
      ok = true;
    } catch {
      // Device loss or unmapped buffer after mapAsync settled: drop this sample and free the slot.
    } finally {
      try {
        rb.buffer.unmap();
      } catch {
        // Buffer may already be unmapped or destroyed on device loss.
      }
      rb.state = 0;
    }
    if (ok && !this.#destroyed) {
      try {
        this.#onFrameTotal?.(frameTotalMs);
      } catch {
        // Isolate user callback errors from the mapAsync microtask chain.
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#onFrameTotal = null;
    this.#frameHist = null;
    this.#spanHist = null;
    this.#current = null;
    this.#encoder = null;
    this.#activeSegment = -1;
    this.#writeCount = 0;
    try {
      this.#querySet?.destroy();
    } catch {
      // Already destroyed on device loss.
    }
    this.#querySet = null;
    try {
      this.#resolve?.destroy();
    } catch {
      // Already destroyed on device loss.
    }
    this.#resolve = null;
    for (const rb of this.#ring) {
      try {
        rb.buffer.destroy();
      } catch {
        // Already destroyed on device loss.
      }
    }
    this.#ring.length = 0;
    this.#writes.length = 0;
  }
}
