// GPU time per pass from timestamp queries, into obs.hist(gpuPassMetric(pass)) (core
// metric-names.ts). There is no whole-frame GPU histogram: `gpu.frame` is reserved, and
// the HUD adds the passes up.
//
// RenderPass.encode opens its own passes, so the core cannot attach timestampWrites to
// them. Instead it puts a marker before every pass and one after the last: an empty
// compute pass that writes one timestamp at its start. Pass i's time is marker[i + 1] -
// marker[i]. The markers cost a few microseconds of GPU each.
//
// One frame in TIME_EVERY is timed. Readback uses a small ring of mappable buffers. If every buffer is still waiting to be
// mapped, that frame is not timed (counted as `gpu.timer.skipped`). Results arrive a frame
// or two late, which does not matter for histograms. Browsers may round timestamps (100 us
// in Chrome without the WebGPU developer features flag), so single small passes read as 0
// or 0.1 ms; the histograms are still right on average over many frames.
import { gpuPassMetric } from '@arcward/core';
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

/** Most timed segments per frame (passes plus tone map). */
export const MAX_SEGMENTS = 32;
const SLOTS = MAX_SEGMENTS + 1;
const RING = 3;
/** Frames between timed frames: 15 samples a second at 60 fps is plenty for 5 s histograms. */
export const TIME_EVERY = 4;

interface Readback {
  buffer: GPUBuffer;
  /** 0 free, 1 copied this frame, 2 mapping. */
  state: number;
  segments: number;
  hists: (Hist | undefined)[];
  onMapped: () => void;
  onFailed: () => void;
}

export class GpuTimer {
  readonly enabled: boolean;
  readonly #querySet: GPUQuerySet | null = null;
  readonly #resolve: GPUBuffer | null = null;
  readonly #ring: Readback[] = [];
  readonly #markers: GPUComputePassDescriptor[] = [];
  #current: Readback | null = null;
  #marks = 0;
  #frame = 0;
  #names: string[] = [];
  #hists: (Hist | undefined)[] = [];

  constructor(device: GPUDevice, timestamps: boolean) {
    this.enabled = timestamps;
    if (!timestamps) return;
    this.#querySet = device.createQuerySet({ type: 'timestamp', count: SLOTS, label: 'gpu-timer' });
    this.#resolve = device.createBuffer({
      size: SLOTS * 8,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      label: 'gpu-timer resolve',
    });
    for (let i = 0; i < SLOTS; i++) {
      this.#markers.push({
        label: 'gpu-timer marker',
        timestampWrites: { querySet: this.#querySet, beginningOfPassWriteIndex: i },
      });
    }
    for (let i = 0; i < RING; i++) {
      const rb: Readback = {
        buffer: device.createBuffer({
          size: SLOTS * 8,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          label: `gpu-timer readback ${i}`,
        }),
        state: 0,
        segments: 0,
        hists: [],
        onMapped: () => this.#read(rb),
        onFailed: () => {
          rb.state = 0;
        },
      };
      this.#ring.push(rb);
    }
  }

  /** Sets the names of the segments timed each frame, in order. Call when passes change. */
  setSegments(names: readonly string[]): void {
    const n = Math.min(names.length, MAX_SEGMENTS);
    this.#names = names.slice(0, n);
    this.#hists = this.#names.map(passHist);
  }

  /** Starts a frame. Returns false if this frame is not timed. */
  begin(): boolean {
    this.#current = null;
    this.#marks = 0;
    if (!this.enabled) return false;
    // Readback allocates (a promise and a mapped range), so time 1 frame in TIME_EVERY.
    if (++this.#frame % TIME_EVERY !== 0) return false;
    for (let i = 0; i < this.#ring.length; i++) {
      const rb = this.#ring[i] as Readback;
      if (rb.state === 0) {
        this.#current = rb;
        return true;
      }
    }
    obs.count('gpu.timer.skipped', 1);
    return false;
  }

  /** Writes the next marker. Call before each segment and once after the last. */
  mark(encoder: GPUCommandEncoder): void {
    if (!this.#current || this.#marks > this.#names.length) return;
    encoder.beginComputePass(this.#markers[this.#marks]).end();
    this.#marks++;
  }

  /** Resolves this frame's timestamps. Call after the last mark, before finish(). */
  resolve(encoder: GPUCommandEncoder): void {
    const rb = this.#current;
    if (!rb || !this.#querySet || !this.#resolve || this.#marks < 2) {
      this.#current = null;
      return;
    }
    encoder.resolveQuerySet(this.#querySet, 0, this.#marks, this.#resolve, 0);
    encoder.copyBufferToBuffer(this.#resolve, 0, rb.buffer, 0, this.#marks * 8);
    rb.segments = this.#marks - 1;
    rb.hists = this.#hists;
    rb.state = 1;
  }

  /** Forgets this frame (it will not be submitted). */
  abort(): void {
    if (this.#current?.state === 1) this.#current.state = 0;
    this.#current = null;
    this.#marks = 0;
  }

  /** Starts the readback. Call after queue.submit(). */
  afterSubmit(): void {
    const rb = this.#current;
    this.#current = null;
    if (rb?.state !== 1) return;
    rb.state = 2;
    rb.buffer.mapAsync(GPUMapMode.READ, 0, (rb.segments + 1) * 8).then(rb.onMapped, rb.onFailed);
  }

  #read(rb: Readback): void {
    // Read u64 nanoseconds as two u32 halves: no BigInt, so nothing is allocated per value.
    const words = new Uint32Array(rb.buffer.getMappedRange(0, (rb.segments + 1) * 8));
    let prev = (words[1] ?? 0) * 4294967296 + (words[0] ?? 0);
    for (let i = 0; i < rb.segments; i++) {
      const t = (words[2 * i + 3] ?? 0) * 4294967296 + (words[2 * i + 2] ?? 0);
      const ms = Math.max(0, t - prev) / 1e6;
      rb.hists[i]?.add(ms);
      prev = t;
    }
    rb.buffer.unmap();
    rb.state = 0;
  }

  destroy(): void {
    this.#querySet?.destroy();
    this.#resolve?.destroy();
    for (const rb of this.#ring) rb.buffer.destroy();
    this.#ring.length = 0;
  }
}
