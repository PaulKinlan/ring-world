// Top-down cloud transmittance map updated each frame for surface and haze lighting
// (docs/tasks/render-clouds.md). Stores `(transmittance, opticalDepth)` in `rg16float` (`4 B/px`,
// `-50%` VRAM & bandwidth, bit-exact fp16 precision) on `texture-formats-tier1` GPUs, falling back
// to `rgba16float` (`8 B/px`) on baseline WebGPU adapters.
//
// Also publishes a per-device `CloudShadowResources` handle (mirroring ShadowResources) and
// `cloudShadowAtWgsl(group)` so `shadowAt` and aerial light shafts can sample cloud shadows
// safely even when `?flags=render-clouds` is switched off (defaults to neutral 1.0).
import type { QualityLevel } from '@arcward/core';
import { type RgFloatStorageFormat, selectRgFloatStorageFormat } from '../device/capabilities.ts';
import { CLOUD_SHADOW_MIN_SUN_Z, type CloudLayer, cloudShadowMatrix } from './model.ts';
import type { CloudNoise } from './noise.ts';
import { CLOUD_MATH_WGSL, SHAPE_PERIOD_M } from './wgsl-common.ts';

/** Shadow map resolution per tier (texels per side). Soft cumulus scale is ~2.2 km. */
export const CLOUD_SHADOW_SIZE: Readonly<Record<QualityLevel, number>> = {
  laptop: 128,
  hero: 256,
};
/** Side length of the camera-centered cloud shadow projection plane (metres). */
export const CLOUD_SHADOW_EXTENT_M = 40_000;
/** Smooth fade band width at the outer border of the shadow map (fraction of UV range). */
export const CLOUD_SHADOW_EDGE_FADE = 0.08;

/** Minimum cloud-shape drift (metres) before re-dispatching the top-down shadow map (~0.4 hero texel). */
const CLOUD_SHADOW_DRIFT_EPS_M = 64;
const CLOUD_SHADOW_SUN_EPS = 5e-4;
const CLOUD_SHADOW_ALT_EPS_M = 2;
const SHADOW_COMPUTE_UNIFORM_BYTES = 80; // 5 * vec4
const SHADOW_READ_UNIFORM_BYTES = 80; // mat4x4 + vec4

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

export const CLOUD_SHADOW_COMPUTE_WGSL = /* wgsl */ `
${CLOUD_MATH_WGSL}

struct CloudShadowUniforms {
  // xyz: unit direction toward star, w: enabled (1.0 active, 0.0 clear to full sun)
  sun: vec4<f32>,
  // x: baseZ (baseM - h0), y: topZ (topM - h0), z: refZ (-h0), w: densityDial
  layer: vec4<f32>,
  // x: centreX (cam-rel m), y: centreY (cam-rel m), z: extentM, w: invSize
  bounds: vec4<f32>,
  // xy: weatherCentreRel (cam-rel m), z: invWeatherExtentM, w: baseM
  weather: vec4<f32>,
  // xy: wrapped shape offset uv (s, u), z: h0 (m), w: typeModStrength (1.0 normal, 0.0 uniform top)
  offset: vec4<f32>,
};

@group(0) @binding(0) var<uniform> su: CloudShadowUniforms;
@group(0) @binding(1) var shapeTex: texture_3d<f32>;
@group(0) @binding(2) var weatherTex: texture_2d<f32>;
@group(0) @binding(3) var repeatSampler: sampler;
@group(0) @binding(4) var clampSampler: sampler;
@group(0) @binding(5) var outShadow: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outShadow);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }
  if (su.sun.w < 0.5 || su.sun.z < CLOUD_SHADOW_MIN_SUN_Z || su.layer.w <= 0.0) {
    textureStore(outShadow, vec2<i32>(gid.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * su.bounds.w;
  let x = su.bounds.x + (uv.x - 0.5) * su.bounds.z;
  let y = su.bounds.y + (uv.y - 0.5) * su.bounds.z;
  let baseZ = su.layer.x;
  let topZ = su.layer.y;
  let thickness = topZ - baseZ;
  if (thickness <= 0.0) {
    textureStore(outShadow, vec2<i32>(gid.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let refZ = su.layer.z;
  let invSunZ = 1.0 / su.sun.z;
  let stepZ = thickness / f32(CLOUD_SHADOW_SAMPLES);
  let slant = stepZ * invSunZ;
  let h0 = su.offset.z;
  let baseM = su.weather.w;
  let odScale = su.layer.w * CLOUD_SIGMA_PER_M * slant;
  let z0 = baseZ + 0.5 * stepZ;
  let t0 = (z0 - refZ) * invSunZ;
  let dt = stepZ * invSunZ;
  let dp = vec2<f32>(su.sun.x * dt, su.sun.y * dt);
  let dpLen = length(dp);
  // Weather texels are 1.25 km wide; re-sample weather only every ~300 m along the slant ray.
  let weatherStride = clamp(u32(300.0 / max(dpLen, 1.0)), 1u, 4u);
  let baseX = x + su.sun.x * t0;
  let baseY = y + su.sun.y * t0;
  let baseSUvX = baseX * CLOUD_SHAPE_INV_PERIOD + su.offset.x;
  let baseSUvY = baseY * CLOUD_SHAPE_INV_PERIOD + su.offset.y;
  let dSUvX = dp.x * CLOUD_SHAPE_INV_PERIOD;
  let dSUvY = dp.y * CLOUD_SHAPE_INV_PERIOD;
  var cachedCov: f32 = 0.0;
  var cachedThreshold: f32 = 1.0;
  var cachedInvCovRange: f32 = 0.0;
  var cachedCovScale: f32 = 0.6;
  var cachedInvEffThick: f32 = 0.0;
  var cachedOdFactor: f32 = 0.0;
  var od: f32 = 0.0;

  for (var i: u32 = 0u; i < CLOUD_SHADOW_SAMPLES; i = i + 1u) {
    let fi = f32(i);
    let z = z0 + fi * stepZ;
    if (i % weatherStride == 0u) {
      let px = baseX + dp.x * fi;
      let py = baseY + dp.y * fi;
      let wUv = clamp(
        vec2<f32>(0.5) + (vec2<f32>(px, py) - su.weather.xy) * su.weather.z,
        vec2<f32>(0.0),
        vec2<f32>(1.0),
      );
      let weather = textureSampleLevel(weatherTex, clampSampler, wUv, 0.0);
      cachedCov = weather.x;
      if (cachedCov >= 0.01) {
        let covC = clamp(cachedCov, 0.0, 1.0);
        let covReach = covC * CLOUD_COVERAGE_REACH;
        cachedThreshold = 1.0 - covReach;
        cachedInvCovRange = 1.0 / covReach;
        cachedCovScale = 0.6 + 0.4 * covC;
        let typeScale = mix(1.0, mix(0.74, 1.0, weather.y), su.offset.w);
        cachedInvEffThick = 1.0 / max(thickness * typeScale, 1.0);
        cachedOdFactor = weather.z * odScale;
      }
    }
    if (cachedCov < 0.01) {
      continue;
    }
    let heightM = h0 + z;
    let hf = (heightM - baseM) * cachedInvEffThick;
    if (hf <= 0.0 || hf >= 1.0) {
      continue;
    }
    // Bit-exact skip: shapeTex in [0, 1] => shapeVal * hp <= hp, so hp <= threshold guarantees 0 density.
    let r = min(hf * (1.0 / 0.12), 1.0);
    let hp = (r * r * (3.0 - 2.0 * r)) * (1.0 - smoothstep(0.35, 1.0, hf * cachedCovScale));
    if (hp <= cachedThreshold) {
      continue;
    }
    let sUv = vec3<f32>(
      baseSUvX + dSUvX * fi,
      baseSUvY + dSUvY * fi,
      heightM * CLOUD_SHAPE_INV_PERIOD,
    );
    let shapeVal = textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x;
    let d = clamp((shapeVal * hp - cachedThreshold) * cachedInvCovRange, 0.0, 1.0);
    if (d > 0.0) {
      od = od + d * cachedOdFactor;
      if (od > 20.0) {
        od = 20.0;
        break;
      }
    }
  }
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let edgeFade = smoothstep(min(su.bounds.w * 0.6, ${CLOUD_SHADOW_EDGE_FADE} * 0.5), ${CLOUD_SHADOW_EDGE_FADE}, edge);
  let transmittance = mix(1.0, exp2(-od * 1.44269504), edgeFade);
  textureStore(outShadow, vec2<i32>(gid.xy), vec4<f32>(transmittance, od, 0.0, 1.0));
}
`;

const CLOUD_SHADOW_STORAGE_DECL = 'var outShadow: texture_storage_2d<rgba16float, write>;';

/**
 * Builds the cloud transmittance shadowmap compute shader for `storageFormat`
 * (`rg16float` halves VRAM & sampling bandwidth on `texture-formats-tier1` GPUs with bit-exact fp16 `.rg`).
 */
export function buildCloudShadowComputeWgsl(
  storageFormat: RgFloatStorageFormat = 'rgba16float',
): string {
  if (storageFormat !== 'rg16float') return CLOUD_SHADOW_COMPUTE_WGSL;
  if (!CLOUD_SHADOW_COMPUTE_WGSL.includes(CLOUD_SHADOW_STORAGE_DECL)) {
    throw new Error('shadowmap.ts storage format anchor not found');
  }
  return CLOUD_SHADOW_COMPUTE_WGSL.replace(
    CLOUD_SHADOW_STORAGE_DECL,
    'var outShadow: texture_storage_2d<rg16float, write>;',
  );
}

/**
 * Self-contained WGSL snippet exposing `cloudShadowAt(camRelPos) -> f32` (transmittance in
 * `[0, 1]`, fading cleanly to `1.0` at the outer map edge and returning `1.0` when outside
 * the map or inactive). Pair with `CloudShadowResources.for(device).layout` and `.bindGroup`.
 */
export function cloudShadowAtWgsl(group: number): string {
  const g = Number.isFinite(group) ? Math.max(0, Math.floor(group)) : 0;
  return /* wgsl */ `
struct CloudShadowReadUniforms {
  matrix: mat4x4<f32>,
  // x: enabled (1 or 0), y: edgeFade, zw: unused
  params: vec4<f32>,
};

@group(${g}) @binding(0) var<uniform> cloudShadowRead: CloudShadowReadUniforms;
@group(${g}) @binding(1) var cloudShadowMapTex: texture_2d<f32>;
@group(${g}) @binding(2) var cloudShadowMapSampler: sampler;

fn cloudShadowAt(camRelPos: vec3<f32>) -> f32 {
  if (cloudShadowRead.params.x < 0.5) {
    return 1.0;
  }
  let p = cloudShadowRead.matrix * vec4<f32>(camRelPos, 1.0);
  let uv = p.xy;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 1.0;
  }
  let fadeW = max(cloudShadowRead.params.y, 1e-4);
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, fadeW, edge);
  let tr = textureSampleLevel(cloudShadowMapTex, cloudShadowMapSampler, uv, 0.0).x;
  return mix(1.0, tr, fade);
}
`;
}

/**
 * Per-device shared binding bundle for consumers of the cloud transmittance map (`shadowAt`,
 * aerial light shafts). Defaults to a 1x1 neutral white texture returning `1.0` until a live
 * `CloudShadowMap` publishes into it.
 */
export class CloudShadowResources {
  static readonly #instances = new WeakMap<GPUDevice, CloudShadowResources>();

  static for(device: GPUDevice): CloudShadowResources {
    let res = CloudShadowResources.#instances.get(device);
    if (!res) {
      res = new CloudShadowResources(device);
      CloudShadowResources.#instances.set(device, res);
    }
    return res;
  }

  readonly layout: GPUBindGroupLayout;
  readonly sampler: GPUSampler;
  readonly #device: GPUDevice;
  readonly #uniform: GPUBuffer;
  readonly #fallbackTex: GPUTexture;
  readonly #fallbackView: GPUTextureView;
  readonly #data = new Float32Array(SHADOW_READ_UNIFORM_BYTES / 4);
  readonly #lastPublished = new Float32Array(SHADOW_READ_UNIFORM_BYTES / 4);
  #hasPublished = false;
  #attachedView: GPUTextureView;
  #bindGroup: GPUBindGroup;

  private constructor(device: GPUDevice) {
    this.#device = device;
    this.layout = device.createBindGroupLayout({
      label: 'cloud shadow read layout',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_COMPUTE,
          sampler: { type: 'filtering' },
        },
      ],
    });
    this.sampler = device.createSampler({
      label: 'cloud shadow read sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.#uniform = device.createBuffer({
      label: 'cloud shadow read uniforms',
      size: SHADOW_READ_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    this.#fallbackTex = device.createTexture({
      label: 'cloud shadow neutral 1x1',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.#fallbackTex },
      new Uint8Array([255, 0, 0, 255]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
    this.#fallbackView = this.#fallbackTex.createView();
    this.#attachedView = this.#fallbackView;
    this.#bindGroup = this.#makeBindGroup(this.#fallbackView);
    this.reset();
  }

  get bindGroup(): GPUBindGroup {
    return this.#bindGroup;
  }

  #uploadIfChanged(): void {
    const data = this.#data;
    const prev = this.#lastPublished;
    let changed = !this.#hasPublished;
    if (!changed) {
      for (let i = 0; i < data.length; i++) {
        if (data[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    prev.set(data);
    this.#hasPublished = true;
    this.#device.queue.writeBuffer(
      this.#uniform,
      0,
      data.buffer,
      data.byteOffset,
      SHADOW_READ_UNIFORM_BYTES,
    );
  }

  publish(view: GPUTextureView, matrix: Float32Array, enabled: boolean): void {
    if (view !== this.#attachedView) {
      this.#attachedView = view;
      this.#bindGroup = this.#makeBindGroup(view);
    }
    this.#data.set(matrix, 0);
    this.#data[16] = enabled ? 1 : 0;
    this.#data[17] = CLOUD_SHADOW_EDGE_FADE;
    this.#data[18] = 0;
    this.#data[19] = 0;
    this.#uploadIfChanged();
  }

  reset(onlyIfView?: GPUTextureView): void {
    if (onlyIfView && this.#attachedView !== onlyIfView) return;
    if (this.#attachedView !== this.#fallbackView) {
      this.#attachedView = this.#fallbackView;
      this.#bindGroup = this.#makeBindGroup(this.#fallbackView);
    }
    this.#data.fill(0);
    this.#data[0] = 1;
    this.#data[5] = 1;
    this.#data[10] = 1;
    this.#data[15] = 1;
    this.#data[17] = CLOUD_SHADOW_EDGE_FADE;
    this.#uploadIfChanged();
  }

  #makeBindGroup(view: GPUTextureView): GPUBindGroup {
    return this.#device.createBindGroup({
      label: 'cloud shadow read bind group',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.#uniform } },
        { binding: 1, resource: view },
        { binding: 2, resource: this.sampler },
      ],
    });
  }
}

export interface CloudShadowEncodeInput {
  noise: CloudNoise;
  layer: CloudLayer;
  level: QualityLevel;
  sunDir: readonly [number, number, number];
  enabled: boolean;
  camAbsSM: number;
  camUM: number;
  camHM: number;
  shapeOffsetU: number;
  shapeOffsetV: number;
  /** 1 uses weather-modulated cloud top height; 0 holds flat topM for exact volume checks. */
  typeModStrength?: number;
}

/**
 * Generates the top-down cloud shadow transmittance texture each frame using the exact
 * 16-sample slant integration of `shadowOpticalDepth` in `model.ts`.
 */
export class CloudShadowMap {
  readonly extentM: number;
  readonly format: RgFloatStorageFormat;
  readonly matrix = new Float32Array(16);
  readonly #device: GPUDevice;
  readonly #uniform: GPUBuffer;
  readonly #data = new Float32Array(SHADOW_COMPUTE_UNIFORM_BYTES / 4);
  readonly #sunScratch: [number, number, number] = [0, 0, 1];
  readonly #passDesc: GPUComputePassDescriptor = { label: 'clouds shadow map' };
  readonly #layout: GPUBindGroupLayout;
  readonly #pipe: GPUComputePipeline;
  #texture: GPUTexture | null = null;
  #view: GPUTextureView | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundNoise: CloudNoise | null = null;
  #retirePrev: GPUTexture[] = [];
  #retireNow: GPUTexture[] = [];
  #size = 0;
  #sizeOverride: number | null;
  #destroyed = false;
  #lastActive = false;
  #lastSize = 0;
  #lastSnapX = Number.NaN;
  #lastSnapY = Number.NaN;
  #lastCamHM = Number.NaN;
  #lastBaseM = Number.NaN;
  #lastTopM = Number.NaN;
  #lastDensity = Number.NaN;
  #lastSunX = Number.NaN;
  #lastSunY = Number.NaN;
  #lastSunZ = Number.NaN;
  #lastShapeOffU = Number.NaN;
  #lastShapeOffV = Number.NaN;
  #lastTypeMod = Number.NaN;
  #lastWeatherUpdates = -1;
  #lastNoise: CloudNoise | null = null;
  #hasComputed = false;

  constructor(device: GPUDevice, opts: { extentM?: number; size?: number } = {}) {
    this.#device = device;
    this.extentM =
      opts.extentM !== undefined && Number.isFinite(opts.extentM) && opts.extentM > 0
        ? opts.extentM
        : CLOUD_SHADOW_EXTENT_M;
    this.#sizeOverride =
      opts.size !== undefined && Number.isFinite(opts.size) && opts.size >= 1
        ? Math.floor(opts.size)
        : null;
    this.matrix[0] = 1;
    this.matrix[5] = 1;
    this.matrix[10] = 1;
    this.matrix[15] = 1;

    let uniform: GPUBuffer | null = null;
    try {
      uniform = device.createBuffer({
        label: 'clouds shadow compute uniforms',
        size: SHADOW_COMPUTE_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#uniform = uniform;
      const buildShadowPipeline = (fmt: RgFloatStorageFormat) => {
        const module = device.createShaderModule({
          label: 'clouds shadow compute',
          code: buildCloudShadowComputeWgsl(fmt),
        });
        const layout = device.createBindGroupLayout({
          label: 'clouds shadow compute layout',
          entries: [
            { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
            { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
            { binding: 3, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
            { binding: 4, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
            {
              binding: 5,
              visibility: GPU_STAGE_COMPUTE,
              storageTexture: { access: 'write-only', format: fmt, viewDimension: '2d' },
            },
          ],
        });
        const pipe = device.createComputePipeline({
          label: 'clouds shadow compute pipe',
          layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
          compute: { module, entryPoint: 'main' },
        });
        return { fmt, layout, pipe };
      };
      const preferred = selectRgFloatStorageFormat(device);
      let built: ReturnType<typeof buildShadowPipeline>;
      if (preferred !== 'rgba16float') {
        try {
          built = buildShadowPipeline(preferred);
        } catch {
          built = buildShadowPipeline('rgba16float');
        }
      } else {
        built = buildShadowPipeline('rgba16float');
      }
      this.format = built.fmt;
      this.#layout = built.layout;
      this.#pipe = built.pipe;
    } catch (err) {
      uniform?.destroy();
      throw err;
    }
  }

  get size(): number {
    return this.#size;
  }

  /** Expected shadow map resolution for `level`, honoring any constructor `size` override. */
  targetSize(level: QualityLevel): number {
    return this.#sizeOverride ?? CLOUD_SHADOW_SIZE[level];
  }

  get texture(): GPUTexture | null {
    return this.#texture;
  }

  get view(): GPUTextureView | null {
    return this.#view;
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      const tmp = this.#retirePrev;
      this.#retirePrev = this.#retireNow;
      this.#retireNow = tmp;
    }
  }

  #ensure(noise: CloudNoise, size: number): void {
    if (this.#texture && this.#size === size && this.#boundNoise === noise && this.#bindGroup) {
      return;
    }
    if (!this.#texture || this.#size !== size) {
      const nextTex = this.#device.createTexture({
        label: `clouds shadow map ${size}`,
        size: { width: size, height: size },
        format: this.format,
        usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
      });
      let nextView: GPUTextureView;
      try {
        nextView = nextTex.createView();
      } catch (err) {
        nextTex.destroy();
        throw err;
      }
      this.#hasComputed = false;
      const oldView = this.#view ?? undefined;
      if (oldView) CloudShadowResources.for(this.#device).reset(oldView);
      // Defer destruction until after this frame's CommandEncoder is submitted: earlier passes
      // (e.g. opaque terrain sampling CloudShadowResources from the previous frame) may still
      // bind the replaced texture in the active command buffer.
      if (this.#texture) this.#retireNow.push(this.#texture);
      this.#size = size;
      this.#texture = nextTex;
      this.#view = nextView;
    }
    this.#boundNoise = noise;
    this.#bindGroup = this.#device.createBindGroup({
      label: 'clouds shadow compute bind group',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: this.#uniform } },
        { binding: 1, resource: noise.shapeView },
        { binding: 2, resource: noise.weatherView },
        { binding: 3, resource: noise.repeatSampler },
        { binding: 4, resource: noise.clampSampler },
        { binding: 5, resource: this.#view as GPUTextureView },
      ],
    });
  }

  encode(encoder: GPUCommandEncoder, input: CloudShadowEncodeInput): void {
    if (this.#destroyed) return;
    this.#flushRetired();
    const size = this.#sizeOverride ?? CLOUD_SHADOW_SIZE[input.level];
    this.#ensure(input.noise, size);

    const camAbsSM = Number.isFinite(input.camAbsSM) ? input.camAbsSM : 0;
    const camUM = Number.isFinite(input.camUM) ? input.camUM : 0;
    const camHM = Number.isFinite(input.camHM) ? input.camHM : 0;
    const sunX = Number.isFinite(input.sunDir[0]) ? input.sunDir[0] : 0;
    const sunY = Number.isFinite(input.sunDir[1]) ? input.sunDir[1] : 0;
    const sunZ = Number.isFinite(input.sunDir[2]) ? input.sunDir[2] : 1;
    const baseM = Number.isFinite(input.layer.baseM) ? input.layer.baseM : 0;
    const topM = Number.isFinite(input.layer.topM) ? input.layer.topM : 0;
    const coverage = Number.isFinite(input.layer.coverage) ? input.layer.coverage : 0;
    const density = Number.isFinite(input.layer.density) ? Math.max(0, input.layer.density) : 0;
    const shapeOffsetU = Number.isFinite(input.shapeOffsetU) ? input.shapeOffsetU : 0;
    const shapeOffsetV = Number.isFinite(input.shapeOffsetV) ? input.shapeOffsetV : 0;
    const typeModStrength =
      input.typeModStrength !== undefined && Number.isFinite(input.typeModStrength)
        ? Math.min(Math.max(input.typeModStrength, 0), 1)
        : 1;

    const texelM = this.extentM / size;
    const snapX = Math.round(camAbsSM / texelM);
    const snapY = Math.round(camUM / texelM);
    const centreX = snapX * texelM - camAbsSM;
    const centreY = snapY * texelM - camUM;
    const refZ = -camHM;
    const active =
      input.enabled &&
      coverage > 0 &&
      density > 0 &&
      topM > baseM &&
      sunZ >= CLOUD_SHADOW_MIN_SUN_Z;

    this.#sunScratch[0] = sunX;
    this.#sunScratch[1] = sunY;
    this.#sunScratch[2] = sunZ;
    cloudShadowMatrix(this.#sunScratch, refZ, centreX, centreY, this.extentM, this.matrix);

    let dU = Math.abs(shapeOffsetU - this.#lastShapeOffU);
    if (dU > 0.5) dU = 1 - dU;
    let dV = Math.abs(shapeOffsetV - this.#lastShapeOffV);
    if (dV > 0.5) dV = 1 - dV;
    const driftM = Math.hypot(dU, dV) * SHAPE_PERIOD_M;

    const dirty =
      !this.#hasComputed ||
      active !== this.#lastActive ||
      size !== this.#lastSize ||
      input.noise !== this.#lastNoise ||
      input.noise.weatherUpdates !== this.#lastWeatherUpdates ||
      snapX !== this.#lastSnapX ||
      snapY !== this.#lastSnapY ||
      typeModStrength !== this.#lastTypeMod ||
      baseM !== this.#lastBaseM ||
      topM !== this.#lastTopM ||
      density !== this.#lastDensity ||
      Math.abs(camHM - this.#lastCamHM) >= CLOUD_SHADOW_ALT_EPS_M ||
      Math.abs(sunX - this.#lastSunX) >= CLOUD_SHADOW_SUN_EPS ||
      Math.abs(sunY - this.#lastSunY) >= CLOUD_SHADOW_SUN_EPS ||
      Math.abs(sunZ - this.#lastSunZ) >= CLOUD_SHADOW_SUN_EPS ||
      driftM >= CLOUD_SHADOW_DRIFT_EPS_M;

    if (dirty) {
      const d = this.#data;
      d[0] = sunX;
      d[1] = sunY;
      d[2] = sunZ;
      d[3] = active ? 1 : 0;
      d[4] = baseM - camHM;
      d[5] = topM - camHM;
      d[6] = refZ;
      d[7] = density;
      d[8] = centreX;
      d[9] = centreY;
      d[10] = this.extentM;
      d[11] = 1 / size;
      d[12] = input.noise.centreRelS;
      d[13] = input.noise.centreRelU;
      const activeWeatherExtentM =
        input.noise.activeWeatherExtentM !== undefined &&
        Number.isFinite(input.noise.activeWeatherExtentM) &&
        input.noise.activeWeatherExtentM > 0
          ? input.noise.activeWeatherExtentM
          : input.noise.weatherExtentM;
      d[14] = 1 / activeWeatherExtentM;
      d[15] = baseM;
      d[16] = shapeOffsetU;
      d[17] = shapeOffsetV;
      d[18] = camHM;
      d[19] = typeModStrength;

      this.#device.queue.writeBuffer(
        this.#uniform,
        0,
        d.buffer,
        d.byteOffset,
        SHADOW_COMPUTE_UNIFORM_BYTES,
      );

      const wg = Math.ceil(size / 8);
      const passEnc = encoder.beginComputePass(this.#passDesc);
      try {
        passEnc.setPipeline(this.#pipe);
        passEnc.setBindGroup(0, this.#bindGroup as GPUBindGroup);
        passEnc.dispatchWorkgroups(wg, wg, 1);
      } finally {
        passEnc.end();
      }

      // Commit dirty-tracking state only after the uniform upload and compute pass succeed so a
      // transient throw does not permanently latch `#hasComputed = true` on an uncomputed map.
      this.#hasComputed = true;
      this.#lastActive = active;
      this.#lastSize = size;
      this.#lastNoise = input.noise;
      this.#lastWeatherUpdates = input.noise.weatherUpdates;
      this.#lastSnapX = snapX;
      this.#lastSnapY = snapY;
      this.#lastCamHM = camHM;
      this.#lastBaseM = baseM;
      this.#lastTopM = topM;
      this.#lastDensity = density;
      this.#lastSunX = sunX;
      this.#lastSunY = sunY;
      this.#lastSunZ = sunZ;
      this.#lastShapeOffU = shapeOffsetU;
      this.#lastShapeOffV = shapeOffsetV;
      this.#lastTypeMod = typeModStrength;
    }

    CloudShadowResources.for(this.#device).publish(
      this.#view as GPUTextureView,
      this.matrix,
      active,
    );
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    const view = this.#view;
    this.#view = null;
    if (view) {
      try {
        CloudShadowResources.for(this.#device).reset(view);
      } catch {}
    }
    try {
      this.#texture?.destroy();
    } catch {}
    this.#texture = null;
    for (const tex of this.#retirePrev) {
      try {
        tex.destroy();
      } catch {}
    }
    for (const tex of this.#retireNow) {
      try {
        tex.destroy();
      } catch {}
    }
    this.#retirePrev.length = 0;
    this.#retireNow.length = 0;
    try {
      this.#uniform.destroy();
    } catch {}
    this.#bindGroup = null;
    this.#hasComputed = false;
    this.#lastNoise = null;
  }
}
