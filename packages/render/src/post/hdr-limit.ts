// GPU glue for the HDR gain limit (docs/design/42-hdr-sky.md): reads the exposure
// histogram back from the GPU every few frames, without blocking, and feeds it to the pure
// state in hdr-gain.ts. Only ever created and used while the output is extended, so the
// standard picture pays nothing for it.
import { HISTOGRAM_BINS, HISTOGRAM_BUFFER_BYTES } from './exposure.ts';
import {
  createHdrGainState,
  type HdrGainState,
  type HdrHistogram,
  hdrGainState,
} from './hdr-gain.ts';

const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_MAP_READ = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
/** Bytes of the exposure state copied after the histogram: its first float is the exposure. */
const STATE_BYTES = 16;
const STAGING_BYTES = HISTOGRAM_BUFFER_BYTES + STATE_BYTES;
/** Frames between read-backs. The limit moves over half a second, so 4 frames is plenty. */
export const HDR_HISTOGRAM_EVERY_FRAMES = 4;

export class HdrLimitTracker {
  readonly state: HdrGainState = createHdrGainState();
  readonly #device: GPUDevice;
  readonly #bins = new Uint32Array(HISTOGRAM_BINS);
  readonly #histogram: {
    bins: Uint32Array;
    minLog2Lum: number;
    maxLog2Lum: number;
    exposure: number;
  };
  #staging: GPUBuffer | null = null;
  #busy = false;
  #have = false;
  #autoExposure = 1;
  #frames = 0;
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    this.#histogram = { bins: this.#bins, minLog2Lum: -8, maxLog2Lum: 8, exposure: 1 };
  }

  /** The exposure the auto exposure pass last reported (1 until the first read-back). */
  get autoExposure(): number {
    return this.#autoExposure;
  }

  /** True once a histogram has come back from the GPU. */
  get hasHistogram(): boolean {
    return this.#have;
  }

  /**
   * Queues a copy of the histogram snapshot and exposure state, if none is in flight.
   * Call while encoding, after the exposure stage has written them this frame.
   */
  sample(encoder: GPUCommandEncoder, histogramSnapshot: GPUBuffer, exposureState: GPUBuffer): void {
    if (this.#destroyed || this.#busy) return;
    if (this.#frames++ % HDR_HISTOGRAM_EVERY_FRAMES !== 0) return;
    let staging = this.#staging;
    if (!staging) {
      staging = this.#device.createBuffer({
        label: 'post.hdr.histogram-readback',
        size: STAGING_BYTES,
        usage: GPU_BUF_COPY_DST | GPU_BUF_MAP_READ,
      });
      this.#staging = staging;
    }
    encoder.copyBufferToBuffer(histogramSnapshot, 0, staging, 0, HISTOGRAM_BUFFER_BYTES);
    encoder.copyBufferToBuffer(exposureState, 0, staging, HISTOGRAM_BUFFER_BYTES, STATE_BYTES);
    this.#busy = true;
    const target = staging;
    // The frame is encoded and submitted synchronously, so this continuation runs after
    // the submit that carries the copies: mapping can never race the command buffer.
    this.#device.queue
      .onSubmittedWorkDone()
      .then(() => target.mapAsync(GPU_MAP_READ))
      .then(() => {
        if (this.#destroyed) return;
        const data = target.getMappedRange();
        this.#bins.set(new Uint32Array(data, 0, HISTOGRAM_BINS));
        const exposure = new Float32Array(data, HISTOGRAM_BUFFER_BYTES, 1)[0] ?? 1;
        if (Number.isFinite(exposure) && exposure > 0) this.#autoExposure = exposure;
        target.unmap();
        this.#have = true;
      })
      .catch(() => {
        // Device lost or buffer destroyed: the limit keeps its last value.
      })
      .finally(() => {
        this.#busy = false;
      });
  }

  /**
   * Advances the limit one frame and returns it (0..1).
   * `exposureScale` is everything the tone map multiplies scene light by apart from the
   * auto exposure itself (manual exposure, compensation, the pre-curve scale).
   */
  update(
    dtS: number,
    minLog2Lum: number,
    maxLog2Lum: number,
    exposureScale: number,
    usesAutoExposure: boolean,
    flashActive: boolean,
    softenFlashes: boolean,
  ): number {
    let histogram: HdrHistogram | null = null;
    if (this.#have) {
      const h = this.#histogram;
      h.minLog2Lum = minLog2Lum;
      h.maxLog2Lum = maxLog2Lum;
      h.exposure = exposureScale * (usesAutoExposure ? this.#autoExposure : 1);
      histogram = h;
    }
    this.#softenScratch.softenFlashes = softenFlashes;
    return hdrGainState(this.state, histogram, flashActive, dtS, this.#softenScratch).limit;
  }

  readonly #softenScratch = { softenFlashes: false };

  /** Back to 0, so the gain fades in the next time the output becomes extended. */
  rest(): void {
    this.state.limit = 0;
    this.state.flashHoldS = 0;
  }

  destroy(): void {
    this.#destroyed = true;
    try {
      this.#staging?.destroy();
    } catch {
      // gone with the device
    }
    this.#staging = null;
  }
}
