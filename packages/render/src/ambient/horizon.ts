// 8-direction baked terrain horizon occlusion matching demos/proof-of-look MAP_DERIVE
// (docs/tasks/render-ambient.md, docs/design/34-rendering-pipeline.md).
//
// Exports both a pure CPU baker (unit-tested against flat planes and analytic bowls, ready to run
// beside terrain tile layer bakes) and a WebGPU compute baker (`HorizonOcclusionBaker`) targeting
// `r32float` storage textures matching tile height grids.
import horizonWgsl from './horizon.wgsl?raw';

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
  return v <= 0 ? 0 : Math.min(v, hi);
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
  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const safeTexel = Math.max(1e-4, texelSizeM);
  const cx = clampInt(ix, maxX);
  const cy = clampInt(iy, maxY);
  const h0 = heights[cy * width + cx] ?? 0;

  let occ = 0;
  for (let k = 0; k < HORIZON_DIRECTIONS; k++) {
    const dx = DIR_COS[k] ?? 1;
    const dy = DIR_SIN[k] ?? 0;
    let maxSlope = 0;
    let r = 1;
    for (let s = 0; s < steps; s++) {
      const sx = clampInt(cx + Math.round(dx * r), maxX);
      const sy = clampInt(cy + Math.round(dy * r), maxY);
      const dh = (heights[sy * width + sx] ?? h0) - h0;
      const slope = dh / (r * safeTexel);
      if (slope > maxSlope) maxSlope = slope;
      r *= 2;
    }
    occ += maxSlope / Math.sqrt(1 + maxSlope * maxSlope);
  }
  const ao = 1 - (occ / HORIZON_DIRECTIONS) * gain;
  return ao <= 0 ? 0 : Math.min(1, ao);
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
  const steps = Math.max(1, Math.floor(opts.steps ?? HORIZON_STEPS));
  const gain = opts.gain ?? HORIZON_DEFAULT_GAIN;
  const border = Math.max(0, Math.floor(opts.border ?? 0));
  const outW = Math.max(0, width - border * 2);
  const outH = Math.max(0, height - border * 2);
  const target = (out ?? new Float32Array(outW * outH)) as T;
  const isBytes = target instanceof Uint8Array;

  for (let oy = 0; oy < outH; oy++) {
    const sy = oy + border;
    const row = oy * outW;
    for (let ox = 0; ox < outW; ox++) {
      const ao = sampleHorizonOcclusionAt(
        heights,
        width,
        height,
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

const UNIFORM_BYTES = 16;

/** Reusable WebGPU compute baker that writes `MAP_DERIVE`-matched horizon occlusion to `r32float`. */
export class HorizonOcclusionBaker {
  readonly #device: GPUDevice;
  readonly #pipeline: GPUComputePipeline;
  readonly #bgl: GPUBindGroupLayout;
  readonly #uniformBuffer: GPUBuffer;
  readonly #f32 = new Float32Array(4);
  readonly #u32 = new Uint32Array(this.#f32.buffer);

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
    const bgl = device.createBindGroupLayout({
      label: 'ambient horizon bake',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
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
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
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
    this.#f32[0] = Math.max(1e-4, texelSizeM);
    this.#f32[1] = opts.gain ?? HORIZON_DEFAULT_GAIN;
    this.#u32[2] = Math.max(1, Math.floor(opts.steps ?? HORIZON_STEPS)) >>> 0;
    this.#u32[3] = Math.max(0, Math.floor(opts.border ?? 0)) >>> 0;
    this.#device.queue.writeBuffer(this.#uniformBuffer, 0, this.#f32);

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
    cpass.setPipeline(this.#pipeline);
    cpass.setBindGroup(0, bg);
    cpass.dispatchWorkgroups(Math.ceil(outWidth / 8), Math.ceil(outHeight / 8));
    cpass.end();
  }

  destroy(): void {
    this.#uniformBuffer.destroy();
  }
}
