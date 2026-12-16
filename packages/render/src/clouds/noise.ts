// Precomputed 3D cloud noise volumes and rolling 2D weather map (docs/tasks/render-clouds.md).
//
// - Shape 3D texture (default 128^3): baked once in compute per device.
//     Uses compact `r8unorm` (`1 B/voxel`, `-75%` VRAM & 4x denser 3D trilinear cache lines) on
//     `texture-formats-tier1` GPUs (Apple Metal 3) since every cloud shader samples only `.x`,
//     falling back cleanly to `rgba8unorm` (`4 B/voxel`) on baseline WebGPU adapters.
//     r: pre-combined Perlin-Worley base billow shape in [0, 1] for single-fetch marching
// - Detail 3D texture (default 32^3): baked once in compute per device (`r8unorm` on tier-1,
//   `rgba8unorm` fallback).
//     r: 3-octave inverted Worley erosion noise in [0, 1]
// - Weather 2D map (default 128^2, rgba8unorm): centered on the camera snapped to whole
//   texels in float64 to stop swimming, updated in compute when origin, wind, coverage, or
//   seed moves past threshold.
import {
  acquireBakedVolumes,
  GPU_STAGE_COMPUTE,
  GPU_TEX_BINDING,
  GPU_TEX_COPY_SRC,
  GPU_TEX_STORAGE,
  releaseBakedVolumes,
} from './noise-volumes.ts';
import {
  buildCloudNoiseBakeWgsl,
  CLOUD_DETAIL_SIZE,
  CLOUD_NOISE_BAKE_WGSL,
  CLOUD_SHAPE_SIZE,
  CLOUD_WEATHER_SIZE,
  CLOUD_WEATHER_WGSL,
  type CloudNoiseVolumeFormat,
} from './noise-wgsl.ts';
import { WEATHER_EXTENT_M, WEATHER_PERIOD_M, wrapPeriod } from './wgsl-common.ts';

export {
  buildCloudNoiseBakeWgsl,
  CLOUD_DETAIL_SIZE,
  CLOUD_NOISE_BAKE_WGSL,
  CLOUD_SHAPE_SIZE,
  CLOUD_WEATHER_SIZE,
  CLOUD_WEATHER_WGSL,
  type CloudNoiseVolumeFormat,
};

const WEATHER_UNIFORM_BYTES = 32; // 2 * vec4
// Weather texels span 1.25 km; 200 m (< 1/6 texel) skips redundant 128^2 FBM rebuilds on moving wind.
const WEATHER_WIND_EPS_M = 200;
const WEATHER_COV_EPS = 1e-4;

const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;

export interface CloudNoiseOptions {
  shapeSize?: number;
  detailSize?: number;
  weatherSize?: number;
  weatherExtentM?: number;
}

export interface WeatherUpdateInput {
  /** Camera absolute s coordinate (metres, float64). */
  camAbsSM: number;
  /** Camera across-ring u coordinate (metres, float64). */
  camUM: number;
  /** Accumulated wind drift along +s and +u (metres, float64). */
  windOffsetSM: number;
  /** Accumulated wind drift across-ring u (metres, float64). */
  windOffsetUM: number;
  /** Layer coverage dial in [0, 1]. */
  coverage: number;
  /** 32-bit unsigned ring weather seed. */
  seed: number;
  /** Optional expanded world span (metres) for high-altitude flying cloud horizon reach. */
  weatherExtentM?: number;
}

/**
 * Owns references to the baked 3D Perlin-Worley shape and detail textures plus the rolling
 * camera-centered 2D weather map. Steady-state `updateWeather()` allocates nothing.
 */
export class CloudNoise {
  readonly shapeSize: number;
  readonly detailSize: number;
  readonly weatherSize: number;
  readonly weatherExtentM: number;
  readonly volumeFormat: CloudNoiseVolumeFormat;
  readonly shapeTexture: GPUTexture;
  readonly detailTexture: GPUTexture;
  readonly shapeView: GPUTextureView;
  readonly detailView: GPUTextureView;
  readonly weatherTexture: GPUTexture;
  readonly weatherView: GPUTextureView;
  readonly repeatSampler: GPUSampler;
  readonly clampSampler: GPUSampler;

  /** Last weather map centre relative to the current frame's camera, metres (s, u). */
  centreRelS = 0;
  centreRelU = 0;
  /** Active weather map world span used by the last `updateWeather()` dispatch, metres. */
  activeWeatherExtentM: number;
  /** Number of weather map compute dispatches issued since construction. */
  weatherUpdates = 0;

  readonly #device: GPUDevice;
  readonly #weatherUniform: GPUBuffer;
  readonly #weatherF32 = new Float32Array(WEATHER_UNIFORM_BYTES / 4);
  readonly #weatherU32: Uint32Array;
  readonly #weatherPipe: GPUComputePipeline;
  readonly #weatherBg: GPUBindGroup;
  readonly #weatherPassDesc: GPUComputePassDescriptor = { label: 'clouds weather update' };
  #lastSnapS = Number.NaN;
  #lastSnapU = Number.NaN;
  #lastWindS = Number.NaN;
  #lastWindU = Number.NaN;
  #lastCov = Number.NaN;
  #lastExtentM = Number.NaN;
  #lastSeed = -1;
  #destroyed = false;

  constructor(device: GPUDevice, opts: CloudNoiseOptions = {}) {
    this.#device = device;
    const positiveInt = (v: number | undefined, fallback: number): number =>
      v !== undefined && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
    this.shapeSize = positiveInt(opts.shapeSize, CLOUD_SHAPE_SIZE);
    this.detailSize = positiveInt(opts.detailSize, CLOUD_DETAIL_SIZE);
    this.weatherSize = positiveInt(opts.weatherSize, CLOUD_WEATHER_SIZE);
    this.weatherExtentM =
      opts.weatherExtentM !== undefined &&
      Number.isFinite(opts.weatherExtentM) &&
      opts.weatherExtentM > 0
        ? opts.weatherExtentM
        : WEATHER_EXTENT_M;
    this.activeWeatherExtentM = this.weatherExtentM;

    const volumes = acquireBakedVolumes(device, this.shapeSize, this.detailSize);
    let weatherTexture: GPUTexture | null = null;
    let weatherUniform: GPUBuffer | null = null;
    try {
      this.volumeFormat = volumes.volumeFormat;
      this.shapeTexture = volumes.shape;
      this.detailTexture = volumes.detail;
      this.shapeView = volumes.shapeView;
      this.detailView = volumes.detailView;

      weatherTexture = device.createTexture({
        label: 'clouds weather 2d',
        size: { width: this.weatherSize, height: this.weatherSize },
        format: 'rgba8unorm',
        usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
      });
      this.weatherTexture = weatherTexture;
      this.weatherView = weatherTexture.createView();

      this.repeatSampler = device.createSampler({
        label: 'clouds linear repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'nearest',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        addressModeW: 'repeat',
      });
      this.clampSampler = device.createSampler({
        label: 'clouds linear clamp',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

      this.#weatherU32 = new Uint32Array(this.#weatherF32.buffer);
      weatherUniform = device.createBuffer({
        label: 'clouds weather uniforms',
        size: WEATHER_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#weatherUniform = weatherUniform;
      const module = device.createShaderModule({
        label: 'clouds weather compute',
        code: CLOUD_WEATHER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'clouds weather layout',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d' },
          },
        ],
      });
      this.#weatherPipe = device.createComputePipeline({
        label: 'clouds weather pipe',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module, entryPoint: 'main' },
      });
      this.#weatherBg = device.createBindGroup({
        label: 'clouds weather bind group',
        layout,
        entries: [
          { binding: 0, resource: { buffer: weatherUniform } },
          { binding: 1, resource: this.weatherView },
        ],
      });
    } catch (err) {
      weatherUniform?.destroy();
      weatherTexture?.destroy();
      releaseBakedVolumes(device, this.shapeSize, this.detailSize, volumes.volumeFormat);
      throw err;
    }
  }

  /** Forces the weather map to recompute on the next `updateWeather()` call. */
  invalidateWeather(): void {
    this.#lastSeed = -1;
  }

  /**
   * Snaps the weather window to whole texels around the camera and dispatches the 2D weather
   * compute pass if inputs moved past threshold. Returns true when a dispatch was encoded.
   */
  updateWeather(encoder: GPUCommandEncoder, input: WeatherUpdateInput): boolean {
    if (this.#destroyed) return false;
    const camAbsSM = Number.isFinite(input.camAbsSM) ? input.camAbsSM : 0;
    const camUM = Number.isFinite(input.camUM) ? input.camUM : 0;
    const rawWindS = Number.isFinite(input.windOffsetSM) ? input.windOffsetSM : 0;
    const rawWindU = Number.isFinite(input.windOffsetUM) ? input.windOffsetUM : 0;
    const coverage = Number.isFinite(input.coverage) ? Math.min(Math.max(input.coverage, 0), 1) : 0;

    const extentM =
      input.weatherExtentM !== undefined &&
      Number.isFinite(input.weatherExtentM) &&
      input.weatherExtentM > 0
        ? input.weatherExtentM
        : this.weatherExtentM;
    const texelM = extentM / this.weatherSize;
    const snapS = Math.round(camAbsSM / texelM);
    const snapU = Math.round(camUM / texelM);
    const centreAbsS = snapS * texelM;
    const centreAbsU = snapU * texelM;
    this.centreRelS = centreAbsS - camAbsSM;
    this.centreRelU = centreAbsU - camUM;
    this.activeWeatherExtentM = extentM;

    const windS = wrapPeriod(rawWindS, WEATHER_PERIOD_M);
    const windU = wrapPeriod(rawWindU, WEATHER_PERIOD_M);
    const seed = input.seed >>> 0;

    const dirty =
      seed !== this.#lastSeed ||
      snapS !== this.#lastSnapS ||
      snapU !== this.#lastSnapU ||
      Math.abs(extentM - this.#lastExtentM) > 1 ||
      Math.abs(coverage - this.#lastCov) > WEATHER_COV_EPS ||
      Math.abs(windS - this.#lastWindS) >= WEATHER_WIND_EPS_M ||
      Math.abs(windU - this.#lastWindU) >= WEATHER_WIND_EPS_M;
    if (!dirty) return false;

    this.#lastSnapS = snapS;
    this.#lastSnapU = snapU;
    this.#lastWindS = windS;
    this.#lastWindU = windU;
    this.#lastCov = coverage;
    this.#lastExtentM = extentM;
    this.#lastSeed = seed;

    const half = extentM * 0.5;
    const cornerModS = wrapPeriod(
      wrapPeriod(centreAbsS - half, WEATHER_PERIOD_M) + windS,
      WEATHER_PERIOD_M,
    );
    const cornerModU = wrapPeriod(
      wrapPeriod(centreAbsU - half, WEATHER_PERIOD_M) + windU,
      WEATHER_PERIOD_M,
    );

    const f32 = this.#weatherF32;
    f32[0] = cornerModS / WEATHER_PERIOD_M;
    f32[1] = cornerModU / WEATHER_PERIOD_M;
    f32[2] = extentM / WEATHER_PERIOD_M;
    f32[3] = coverage;
    this.#weatherU32[4] = seed;
    f32[5] = 1 / this.weatherSize;
    f32[6] = 0;
    f32[7] = 0;
    this.#device.queue.writeBuffer(
      this.#weatherUniform,
      0,
      f32.buffer,
      f32.byteOffset,
      WEATHER_UNIFORM_BYTES,
    );

    const wg = Math.ceil(this.weatherSize / 8);
    const passEnc = encoder.beginComputePass(this.#weatherPassDesc);
    try {
      passEnc.setPipeline(this.#weatherPipe);
      passEnc.setBindGroup(0, this.#weatherBg);
      passEnc.dispatchWorkgroups(wg, wg, 1);
    } finally {
      passEnc.end();
    }
    this.weatherUpdates++;
    return true;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.weatherTexture.destroy();
    this.#weatherUniform.destroy();
    releaseBakedVolumes(this.#device, this.shapeSize, this.detailSize, this.volumeFormat);
  }
}
