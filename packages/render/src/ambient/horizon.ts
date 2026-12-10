// 8-direction baked terrain horizon occlusion matching demos/proof-of-look MAP_DERIVE
// (docs/tasks/render-ambient.md, docs/design/34-rendering-pipeline.md).
//
// Exports both a pure CPU baker (unit-tested against flat planes and analytic bowls, ready to run
// beside terrain tile layer bakes) and a WebGPU compute baker (`HorizonOcclusionBaker`) targeting
// `r32float` storage textures matching tile height grids.
import horizonWgsl from './horizon.wgsl?raw';
import { bakeHorizonOcclusionWasm } from './wasm/index.ts';

/** Azimuth directions marched per height texel (matches MAP_DERIVE). */
export const HORIZON_DIRECTIONS = 8;
/** Exponential radius doublings per direction: 1, 2, 4, 8, 16, 32, 64 texels. */
export const HORIZON_STEPS = 7;
/** Angular phase jitter matching MAP_DERIVE (`k * 0.785398 + 0.3`) to break grid alignment. */
export const HORIZON_ANGLE_OFFSET_RAD = 0.3;
export const HORIZON_ANGLE_STEP_RAD = 0.7853981633974483; // pi / 4
/** Occlusion strength scalar matching MAP_DERIVE (`clamp(1 - occ / 8 * 1.1, 0, 1)`). */
export const HORIZON_DEFAULT_GAIN = 1.1;

export const HORIZON_OCCLUSION_WGSL = horizonWgsl;

const DIR_COS = new Float64Array(HORIZON_DIRECTIONS);
const DIR_SIN = new Float64Array(HORIZON_DIRECTIONS);
for (let k = 0; k < HORIZON_DIRECTIONS; k++) {
  const a = k * HORIZON_ANGLE_STEP_RAD + HORIZON_ANGLE_OFFSET_RAD;
  DIR_COS[k] = Math.cos(a);
  DIR_SIN[k] = Math.sin(a);
}

export interface HorizonBakeOptions {
  /** Number of exponential radius doublings per ray (default `HORIZON_STEPS = 7`). */
  steps?: number;
  /** Multiplier applied to mean sin(horizonAngle) (default `HORIZON_DEFAULT_GAIN = 1.1`). */
  gain?: number;
  /**
   * Symmetric border texels omitted on each side of the output grid (e.g. `1` when baking a
   * `65 x 65` output aligned to the interior of a `67 x 67` terrain `TileData.heights`).
   */
  border?: number;
}

function clampInt(v: number, hi: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(Math.floor(v), hi);
}

const MAX_HORIZON_STEPS = 30;

function safeSteps(steps: number | undefined): number {
  if (steps === undefined || !Number.isFinite(steps)) return HORIZON_STEPS;
  return Math.max(1, Math.min(MAX_HORIZON_STEPS, Math.floor(steps)));
}

function safeGain(gain: number | undefined): number {
  if (gain === undefined || !Number.isFinite(gain)) return HORIZON_DEFAULT_GAIN;
  return Math.max(0, gain);
}

function safeTexelSize(texelSizeM: number): number {
  return Number.isFinite(texelSizeM) ? Math.max(1e-4, texelSizeM) : 1;
}

/**
 * Evaluates 8-direction horizon visibility in `[0, 1]` (`1` = unobstructed sky hemisphere) at
 * texel `(ix, iy)` of a row-major `width x height` height field spaced `texelSizeM` apart.
 */
export function sampleHorizonOcclusionAt(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  ix: number,
  iy: number,
  texelSizeM: number,
  steps = HORIZON_STEPS,
  gain = HORIZON_DEFAULT_GAIN,
): number {
  const safeW = Number.isFinite(width) && width > 0 ? Math.floor(width) : 0;
  const safeH = Number.isFinite(height) && height > 0 ? Math.floor(height) : 0;
  if (safeW === 0 || safeH === 0 || !heights || typeof heights.length !== 'number') return 1;
  const maxX = safeW - 1;
  const maxY = safeH - 1;
  const safeTexel = safeTexelSize(texelSizeM);
  const stepCount = safeSteps(steps);
  const safeGainVal = safeGain(gain);
  const cx = clampInt(ix, maxX);
  const cy = clampInt(iy, maxY);
  const rawH0 = heights[cy * safeW + cx];
  const h0 = rawH0 !== undefined && Number.isFinite(rawH0) ? rawH0 : 0;

  let occ = 0;
  for (let k = 0; k < HORIZON_DIRECTIONS; k++) {
    const dx = DIR_COS[k] ?? 1;
    const dy = DIR_SIN[k] ?? 0;
    let maxSlope = 0;
    let r = 1;
    for (let s = 0; s < stepCount; s++) {
      const sx = clampInt(cx + Math.round(dx * r), maxX);
      const sy = clampInt(cy + Math.round(dy * r), maxY);
      const rawH = heights[sy * safeW + sx];
      const hs = rawH !== undefined && Number.isFinite(rawH) ? rawH : h0;
      const slope = (hs - h0) / (r * safeTexel);
      if (slope > maxSlope) maxSlope = slope;
      r *= 2;
    }
    occ += maxSlope >= 1e8 ? 1 : maxSlope / Math.sqrt(1 + maxSlope * maxSlope);
  }
  const ao = 1 - (occ / HORIZON_DIRECTIONS) * safeGainVal;
  return ao <= 0 ? 0 : Math.min(1, ao);
}

/**
 * Bakes 8-direction horizon occlusion across a `width x height` height grid (or its interior
 * `(width - 2*border) x (height - 2*border)`). Accepts either a `Float32Array` (writes `[0, 1]`)
 * or a `Uint8Array` (writes quantized `r8unorm` bytes `0..255`).
 */
export function bakeHorizonOcclusionCpuTs<T extends Float32Array | Uint8Array = Float32Array>(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  texelSizeM: number,
  out?: T,
  opts: HorizonBakeOptions = {},
): T {
  const safeW = Number.isFinite(width) && width > 0 ? Math.floor(width) : 0;
  const safeH = Number.isFinite(height) && height > 0 ? Math.floor(height) : 0;
  const steps = safeSteps(opts.steps);
  const gain = safeGain(opts.gain);
  const border =
    opts.border !== undefined && Number.isFinite(opts.border)
      ? Math.max(0, Math.floor(opts.border))
      : 0;
  const outW = Math.max(0, safeW - border * 2);
  const outH = Math.max(0, safeH - border * 2);
  const target = (out ?? new Float32Array(outW * outH)) as T;
  const isBytes = target instanceof Uint8Array;

  for (let oy = 0; oy < outH; oy++) {
    const sy = oy + border;
    const row = oy * outW;
    for (let ox = 0; ox < outW; ox++) {
      const ao = sampleHorizonOcclusionAt(
        heights,
        safeW,
        safeH,
        ox + border,
        sy,
        texelSizeM,
        steps,
        gain,
      );
      target[row + ox] = isBytes ? Math.round(ao * 255) : ao;
    }
  }
  return target;
}

/**
 * Bakes 8-direction horizon occlusion across a `width x height` height grid (or its interior
 * `(width - 2*border) x (height - 2*border)`). Accepts either a `Float32Array` (writes `[0, 1]`)
 * or a `Uint8Array` (writes quantized `r8unorm` bytes `0..255`).
 */
export function bakeHorizonOcclusionCpu<T extends Float32Array | Uint8Array = Float32Array>(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  texelSizeM: number,
  out?: T,
  opts: HorizonBakeOptions = {},
): T {
  const safeW = Number.isFinite(width) && width > 0 ? Math.floor(width) : 0;
  const safeH = Number.isFinite(height) && height > 0 ? Math.floor(height) : 0;
  const steps = safeSteps(opts.steps);
  const gain = safeGain(opts.gain);
  const border =
    opts.border !== undefined && Number.isFinite(opts.border)
      ? Math.max(0, Math.floor(opts.border))
      : 0;
  const outW = Math.max(0, safeW - border * 2);
  const outH = Math.max(0, safeH - border * 2);
  const target = (out ?? new Float32Array(outW * outH)) as T;
  const safeTexel = safeTexelSize(texelSizeM);

  if (
    bakeHorizonOcclusionWasm(
      heights,
      safeW,
      safeH,
      safeTexel,
      steps,
      gain,
      border,
      outW,
      outH,
      DIR_COS,
      DIR_SIN,
      target,
    )
  ) {
    return target;
  }

  return bakeHorizonOcclusionCpuTs(heights, width, height, texelSizeM, target, opts);
}

const UNIFORM_BYTES = 16;
const STAGE_COMPUTE = 0x4;
const BUF_UNIFORM_COPY_DST = 0x0040 | 0x0008;

/** Reusable WebGPU compute baker that writes `MAP_DERIVE`-matched horizon occlusion to `r32float`. */
export class HorizonOcclusionBaker {
  readonly #device: GPUDevice;
  readonly #pipeline: GPUComputePipeline;
  readonly #bgl: GPUBindGroupLayout;
  readonly #uniformBuffer: GPUBuffer;
  readonly #f32 = new Float32Array(4);
  readonly #u32 = new Uint32Array(this.#f32.buffer);
  readonly #lastUploadedU32 = new Uint32Array(4);
  #hasUploaded = false;
  #lastUploadedBytes = 0;
  #destroyed = false;

  /** Byte count uploaded by the most recent `encode()` call (`0` when uniform params are bit-identical). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  private constructor(
    device: GPUDevice,
    pipeline: GPUComputePipeline,
    bgl: GPUBindGroupLayout,
    uniformBuffer: GPUBuffer,
  ) {
    this.#device = device;
    this.#pipeline = pipeline;
    this.#bgl = bgl;
    this.#uniformBuffer = uniformBuffer;
  }

  static async create(device: GPUDevice): Promise<HorizonOcclusionBaker> {
    const computeVisibility =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : STAGE_COMPUTE;
    const uniformUsage =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : BUF_UNIFORM_COPY_DST;
    const bgl = device.createBindGroupLayout({
      label: 'ambient horizon bake',
      entries: [
        { binding: 0, visibility: computeVisibility, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: computeVisibility,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
        {
          binding: 2,
          visibility: computeVisibility,
          storageTexture: { access: 'write-only', format: 'r32float', viewDimension: '2d' },
        },
      ],
    });
    const module = device.createShaderModule({
      label: 'ambient horizon bake',
      code: HORIZON_OCCLUSION_WGSL,
    });
    const pipeline = await device.createComputePipelineAsync({
      label: 'ambient horizon bake',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      compute: { module, entryPoint: 'csHorizon' },
    });
    const uniformBuffer = device.createBuffer({
      label: 'ambient horizon params',
      size: UNIFORM_BYTES,
      usage: uniformUsage,
    });
    return new HorizonOcclusionBaker(device, pipeline, bgl, uniformBuffer);
  }

  /** Encodes a horizon occlusion bake from `heightView` (`r32float` 2D) into `outAoView` (`r32float` storage). */
  encode(
    encoder: GPUCommandEncoder,
    heightView: GPUTextureView,
    outAoView: GPUTextureView,
    outWidth: number,
    outHeight: number,
    texelSizeM: number,
    opts: HorizonBakeOptions = {},
  ): void {
    if (this.#destroyed || !encoder || !heightView || !outAoView) return;
    if (!Number.isFinite(outWidth) || !Number.isFinite(outHeight)) return;
    const w = Math.floor(outWidth);
    const h = Math.floor(outHeight);
    if (w <= 0 || h <= 0) return;
    const safeBorder =
      opts.border !== undefined && Number.isFinite(opts.border)
        ? Math.max(0, Math.floor(opts.border))
        : 0;
    this.#f32[0] = safeTexelSize(texelSizeM);
    this.#f32[1] = safeGain(opts.gain);
    this.#u32[2] = safeSteps(opts.steps) >>> 0;
    this.#u32[3] = safeBorder >>> 0;
    let changed = !this.#hasUploaded;
    if (!changed) {
      for (let i = 0; i < 4; i++) {
        if (this.#u32[i] !== this.#lastUploadedU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#lastUploadedU32.set(this.#u32);
      this.#hasUploaded = true;
      this.#lastUploadedBytes = UNIFORM_BYTES;
      this.#device.queue.writeBuffer(this.#uniformBuffer, 0, this.#f32);
    } else {
      this.#lastUploadedBytes = 0;
    }

    const bg = this.#device.createBindGroup({
      label: 'ambient horizon bake',
      layout: this.#bgl,
      entries: [
        { binding: 0, resource: { buffer: this.#uniformBuffer } },
        { binding: 1, resource: heightView },
        { binding: 2, resource: outAoView },
      ],
    });
    const cpass = encoder.beginComputePass({ label: 'ambient horizon bake' });
    try {
      cpass.setPipeline(this.#pipeline);
      cpass.setBindGroup(0, bg);
      cpass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    } finally {
      cpass.end();
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#hasUploaded = false;
    this.#lastUploadedBytes = 0;
    this.#uniformBuffer.destroy();
  }
}
