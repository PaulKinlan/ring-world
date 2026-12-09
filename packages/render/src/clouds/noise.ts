// Precomputed 3D cloud noise volumes and rolling 2D weather map (docs/tasks/render-clouds.md).
//
// - Shape 3D texture (default 128^3, rgba8unorm): baked once in compute per device.
//     r: pre-combined Perlin-Worley base billow shape in [0, 1] for single-fetch marching
//     g: tileable inverted Worley noise (period 4)
//     b: tileable inverted Worley noise (period 8)
//     a: tileable inverted Worley noise (period 16)
// - Detail 3D texture (default 32^3, rgba8unorm): baked once in compute per device.
//     r: 3-octave inverted Worley erosion noise in [0, 1]
//     g, b, a: individual Worley octaves (periods 4, 8, 16)
// - Weather 2D map (default 256^2, rgba8unorm): centered on the camera snapped to whole
//   texels in float64 to stop swimming, updated in compute when origin, wind, coverage, or
//   seed moves past threshold.
import {
  WEATHER_EXTENT_M,
  WEATHER_FIELD_WGSL,
  WEATHER_PERIOD_M,
  wrapPeriod,
} from './wgsl-common.ts';

/** Side resolution of the baked 3D Perlin-Worley shape noise texture. */
export const CLOUD_SHAPE_SIZE = 128;
/** Side resolution of the baked 3D Worley detail noise texture. */
export const CLOUD_DETAIL_SIZE = 32;
/** Side resolution of the rolling 2D weather map around the camera (1.25 km/texel over 160 km). */
export const CLOUD_WEATHER_SIZE = 128;

const WEATHER_UNIFORM_BYTES = 32; // 2 * vec4
// Weather texels span 1.25 km; 200 m (< 1/6 texel) skips redundant 128^2 FBM rebuilds on moving wind.
const WEATHER_WIND_EPS_M = 200;
const WEATHER_COV_EPS = 1e-4;

export const CLOUD_NOISE_BAKE_WGSL = /* wgsl */ `
fn hash3u(p: vec3<u32>, seed: u32) -> vec3<f32> {
  var v = p * vec3<u32>(1664525u, 1013904223u, 374761393u) + vec3<u32>(seed * 668265263u);
  v.x = v.x + v.y * v.z;
  v.y = v.y + v.z * v.x;
  v.z = v.z + v.x * v.y;
  v = v ^ (v >> vec3<u32>(16u));
  v.x = v.x + v.y * v.z;
  v.y = v.y + v.z * v.x;
  v.z = v.z + v.x * v.y;
  return vec3<f32>(v & vec3<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
}

fn hash1u3(p: vec3<u32>, seed: u32) -> f32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u + seed * 1274126177u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn periodicGrad3(uvw: vec3<f32>, period: u32, seed: u32) -> f32 {
  let pf = f32(period);
  let g = fract(uvw) * pf;
  let i0 = vec3<u32>(floor(g)) % vec3<u32>(period);
  let i1 = (i0 + vec3<u32>(1u)) % vec3<u32>(period);
  let f = fract(g);
  let u = f * f * (3.0 - 2.0 * f);

  let n000 = hash1u3(vec3<u32>(i0.x, i0.y, i0.z), seed);
  let n100 = hash1u3(vec3<u32>(i1.x, i0.y, i0.z), seed);
  let n010 = hash1u3(vec3<u32>(i0.x, i1.y, i0.z), seed);
  let n110 = hash1u3(vec3<u32>(i1.x, i1.y, i0.z), seed);
  let n001 = hash1u3(vec3<u32>(i0.x, i0.y, i1.z), seed);
  let n101 = hash1u3(vec3<u32>(i1.x, i0.y, i1.z), seed);
  let n011 = hash1u3(vec3<u32>(i0.x, i1.y, i1.z), seed);
  let n111 = hash1u3(vec3<u32>(i1.x, i1.y, i1.z), seed);

  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

// Tileable inverted Worley cellular noise in [0, 1] (bright billowing lobe centers = 1).
fn periodicWorley3(uvw: vec3<f32>, period: u32, seed: u32) -> f32 {
  let pf = f32(period);
  let pi = i32(period);
  let g = fract(uvw) * pf;
  let cell = vec3<i32>(floor(g));
  let fracP = fract(g);
  var minD2: f32 = 4.0;
  for (var dz: i32 = -1; dz <= 1; dz = dz + 1) {
    let cz = u32((cell.z + dz + pi) % pi);
    for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
      let cy = u32((cell.y + dy + pi) % pi);
      for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
        let cx = u32((cell.x + dx + pi) % pi);
        let jitter = hash3u(vec3<u32>(cx, cy, cz), seed);
        let diff = vec3<f32>(f32(dx), f32(dy), f32(dz)) + jitter - fracP;
        minD2 = min(minD2, dot(diff, diff));
      }
    }
  }
  return clamp(1.0 - sqrt(minD2), 0.0, 1.0);
}

fn remap01(v: f32, lo: f32, hi: f32) -> f32 {
  return clamp((v - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
}

@group(0) @binding(0) var outTex: texture_storage_3d<rgba8unorm, write>;

@compute @workgroup_size(4, 4, 4)
fn bakeShape(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outTex);
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  let pFbm =
    periodicGrad3(uvw, 4u, 11u) * 0.5333 +
    periodicGrad3(uvw, 8u, 37u) * 0.2667 +
    periodicGrad3(uvw, 16u, 73u) * 0.1333 +
    periodicGrad3(uvw, 32u, 131u) * 0.0667;
  let w4 = periodicWorley3(uvw, 4u, 211u);
  let w8 = periodicWorley3(uvw, 8u, 389u);
  let w16 = periodicWorley3(uvw, 16u, 617u);
  let wFbm = w4 * 0.5 + w8 * 0.32 + w16 * 0.18;
  // Classic Perlin-Worley dilation giving crisp rounded cauliflower lobes with clean sky gaps.
  let pw = remap01(pFbm, (1.0 - wFbm) * 0.5, 1.0 - (1.0 - wFbm) * 0.06);
  let combined = remap01(pw, (1.0 - wFbm) * 0.28, 0.92);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(combined, w4, w8, w16));
}

@compute @workgroup_size(4, 4, 4)
fn bakeDetail(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outTex);
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  let w4 = periodicWorley3(uvw, 4u, 907u);
  let w8 = periodicWorley3(uvw, 8u, 1223u);
  let w16 = periodicWorley3(uvw, 16u, 1601u);
  let fbm = clamp(1.0 - (w4 * 0.625 + w8 * 0.25 + w16 * 0.125), 0.0, 1.0);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(fbm, w4, w8, w16));
}
`;

export const CLOUD_WEATHER_WGSL = /* wgsl */ `
${WEATHER_FIELD_WGSL}

struct WeatherUniforms {
  // xy: wrapped world+wind uv at map south-west corner (in [0, 1)), z: extentOverPeriod, w: baseCoverage
  origin: vec4<f32>,
  // x: seed (bitcast to u32), y: invSize, zw: unused
  extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> weatherU: WeatherUniforms;
@group(0) @binding(1) var outWeather: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outWeather);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }
  let fracUv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * weatherU.extra.y;
  let uv = weatherU.origin.xy + fracUv * weatherU.origin.z;
  let seed = bitcast<u32>(weatherU.extra.x);
  let w = evalWeatherField(uv, weatherU.origin.w, seed);
  textureStore(outWeather, vec2<i32>(gid.xy), vec4<f32>(w, 1.0));
}
`;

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
  windOffsetUM: number;
  /** Layer coverage dial in [0, 1]. */
  coverage: number;
  /** 32-bit unsigned ring weather seed. */
  seed: number;
}

interface SharedVolumeCache {
  shape: GPUTexture;
  detail: GPUTexture;
  shapeView: GPUTextureView;
  detailView: GPUTextureView;
  refs: number;
}

// Immutable baked noise tiles cached per GPUDevice + dimensions so multiple passes or tests
// sharing one device pay the one-time 3D compute bake only once.
const deviceCache = new WeakMap<GPUDevice, Map<string, SharedVolumeCache>>();

function acquireBakedVolumes(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
): SharedVolumeCache {
  let byKey = deviceCache.get(device);
  if (!byKey) {
    byKey = new Map();
    deviceCache.set(device, byKey);
  }
  const key = `${shapeSize}:${detailSize}`;
  const existing = byKey.get(key);
  if (existing) {
    existing.refs++;
    return existing;
  }

  let shape: GPUTexture | null = null;
  let detail: GPUTexture | null = null;
  try {
    shape = device.createTexture({
      label: 'clouds shape 3d',
      size: { width: shapeSize, height: shapeSize, depthOrArrayLayers: shapeSize },
      dimension: '3d',
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    detail = device.createTexture({
      label: 'clouds detail 3d',
      size: { width: detailSize, height: detailSize, depthOrArrayLayers: detailSize },
      dimension: '3d',
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    const shapeView = shape.createView({ dimension: '3d' });
    const detailView = detail.createView({ dimension: '3d' });

    const module = device.createShaderModule({
      label: 'clouds noise bake',
      code: CLOUD_NOISE_BAKE_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'clouds noise bake layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '3d' },
        },
      ],
    });
    const pipeLayout = device.createPipelineLayout({
      label: 'clouds noise bake pipe layout',
      bindGroupLayouts: [layout],
    });
    const shapePipe = device.createComputePipeline({
      label: 'clouds bake shape',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeShape' },
    });
    const detailPipe = device.createComputePipeline({
      label: 'clouds bake detail',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeDetail' },
    });
    const shapeBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: shapeView }],
    });
    const detailBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: detailView }],
    });

    const enc = device.createCommandEncoder({ label: 'clouds noise bake encoder' });
    const wgShape = Math.ceil(shapeSize / 4);
    const sp = enc.beginComputePass({ label: 'clouds bake shape pass' });
    sp.setPipeline(shapePipe);
    sp.setBindGroup(0, shapeBg);
    sp.dispatchWorkgroups(wgShape, wgShape, wgShape);
    sp.end();

    const wgDetail = Math.ceil(detailSize / 4);
    const dp = enc.beginComputePass({ label: 'clouds bake detail pass' });
    dp.setPipeline(detailPipe);
    dp.setBindGroup(0, detailBg);
    dp.dispatchWorkgroups(wgDetail, wgDetail, wgDetail);
    dp.end();

    device.queue.submit([enc.finish()]);

    const entry: SharedVolumeCache = { shape, detail, shapeView, detailView, refs: 1 };
    byKey.set(key, entry);
    return entry;
  } catch (err) {
    detail?.destroy();
    shape?.destroy();
    throw err;
  }
}

function releaseBakedVolumes(device: GPUDevice, shapeSize: number, detailSize: number): void {
  const byKey = deviceCache.get(device);
  const key = `${shapeSize}:${detailSize}`;
  const entry = byKey?.get(key);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    entry.shape.destroy();
    entry.detail.destroy();
    byKey?.delete(key);
  }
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

    const volumes = acquireBakedVolumes(device, this.shapeSize, this.detailSize);
    let weatherTexture: GPUTexture | null = null;
    let weatherUniform: GPUBuffer | null = null;
    try {
      this.shapeTexture = volumes.shape;
      this.detailTexture = volumes.detail;
      this.shapeView = volumes.shapeView;
      this.detailView = volumes.detailView;

      weatherTexture = device.createTexture({
        label: 'clouds weather 2d',
        size: { width: this.weatherSize, height: this.weatherSize },
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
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
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#weatherUniform = weatherUniform;
      const module = device.createShaderModule({
        label: 'clouds weather compute',
        code: CLOUD_WEATHER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'clouds weather layout',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPUShaderStage.COMPUTE,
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
      releaseBakedVolumes(device, this.shapeSize, this.detailSize);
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

    const texelM = this.weatherExtentM / this.weatherSize;
    const snapS = Math.round(camAbsSM / texelM);
    const snapU = Math.round(camUM / texelM);
    const centreAbsS = snapS * texelM;
    const centreAbsU = snapU * texelM;
    this.centreRelS = centreAbsS - camAbsSM;
    this.centreRelU = centreAbsU - camUM;

    const windS = wrapPeriod(rawWindS, WEATHER_PERIOD_M);
    const windU = wrapPeriod(rawWindU, WEATHER_PERIOD_M);
    const seed = input.seed >>> 0;

    const dirty =
      seed !== this.#lastSeed ||
      snapS !== this.#lastSnapS ||
      snapU !== this.#lastSnapU ||
      Math.abs(coverage - this.#lastCov) > WEATHER_COV_EPS ||
      Math.abs(windS - this.#lastWindS) >= WEATHER_WIND_EPS_M ||
      Math.abs(windU - this.#lastWindU) >= WEATHER_WIND_EPS_M;
    if (!dirty) return false;

    this.#lastSnapS = snapS;
    this.#lastSnapU = snapU;
    this.#lastWindS = windS;
    this.#lastWindU = windU;
    this.#lastCov = coverage;
    this.#lastSeed = seed;

    const half = this.weatherExtentM * 0.5;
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
    f32[2] = this.weatherExtentM / WEATHER_PERIOD_M;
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
    releaseBakedVolumes(this.#device, this.shapeSize, this.detailSize);
  }
}
