// Top-down cloud transmittance map updated each frame for surface and haze lighting
// (docs/tasks/render-clouds.md). Stores `vec4(transmittance, opticalDepth, 0, 1)` in
// `rgba16float` (core storage-binding and linearly filterable on every WebGPU adapter).
//
// Also publishes a per-device `CloudShadowResources` handle (mirroring ShadowResources) and
// `cloudShadowAtWgsl(group)` so `shadowAt` and aerial light shafts can sample cloud shadows
// safely even when `?flags=render-clouds` is switched off (defaults to neutral 1.0).
import type { QualityLevel } from '@arcward/core';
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

/** Minimum cloud-shape drift (metres) before re-dispatching the top-down shadow map (~0.1 hero texel). */
const CLOUD_SHADOW_DRIFT_EPS_M = 16;
const CLOUD_SHADOW_SUN_EPS = 5e-4;
const CLOUD_SHADOW_ALT_EPS_M = 2;
const SHADOW_COMPUTE_UNIFORM_BYTES = 80; // 5 * vec4
const SHADOW_READ_UNIFORM_BYTES = 80; // mat4x4 + vec4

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
  var weather = vec4<f32>(0.0);
  var od: f32 = 0.0;

  for (var i: u32 = 0u; i < CLOUD_SHADOW_SAMPLES; i = i + 1u) {
    let fi = f32(i);
    let z = z0 + fi * stepZ;
    let px = x + su.sun.x * t0 + dp.x * fi;
    let py = y + su.sun.y * t0 + dp.y * fi;
    if (i % weatherStride == 0u) {
      let wUv = clamp(
        vec2<f32>(0.5) + (vec2<f32>(px, py) - su.weather.xy) * su.weather.z,
        vec2<f32>(0.0),
        vec2<f32>(1.0),
      );
      weather = textureSampleLevel(weatherTex, clampSampler, wUv, 0.0);
    }
    let cov = weather.x;
    if (cov < 0.01) {
      continue;
    }
    let typeScale = mix(1.0, mix(0.74, 1.0, weather.y), su.offset.w);
    let heightM = h0 + z;
    let hf = (heightM - baseM) / max(thickness * typeScale, 1.0);
    if (hf <= 0.0 || hf >= 1.0) {
      continue;
    }
    // Bit-exact skip: shapeTex in [0, 1] => shapeVal * hp <= hp, so hp <= threshold guarantees 0 density.
    let threshold = 1.0 - clamp(cov, 0.0, 1.0) * CLOUD_COVERAGE_REACH;
    let hp = cloudHeightProfile(hf, cov);
    if (hp <= threshold) {
      continue;
    }
    let sUv = vec3<f32>(
      px * CLOUD_SHAPE_INV_PERIOD + su.offset.x,
      py * CLOUD_SHAPE_INV_PERIOD + su.offset.y,
      heightM * CLOUD_SHAPE_INV_PERIOD,
    );
    let shapeVal = textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x;
    let d = clamp((shapeVal * hp - threshold) / (1.0 - threshold), 0.0, 1.0);
    if (d > 0.0) {
      od = od + d * weather.z * odScale;
      if (od > 20.0) {
        od = 20.0;
        break;
      }
    }
  }
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let edgeFade = smoothstep(su.bounds.w * 0.6, ${CLOUD_SHADOW_EDGE_FADE}, edge);
  let transmittance = mix(1.0, exp(-od), edgeFade);
  textureStore(outShadow, vec2<i32>(gid.xy), vec4<f32>(transmittance, od, 0.0, 1.0));
}
`;

/**
 * Self-contained WGSL snippet exposing `cloudShadowAt(camRelPos) -> f32` (transmittance in
 * `[0, 1]`, fading cleanly to `1.0` at the outer map edge and returning `1.0` when outside
 * the map or inactive). Pair with `CloudShadowResources.for(device).layout` and `.bindGroup`.
 */
export function cloudShadowAtWgsl(group: number): string {
  return /* wgsl */ `
struct CloudShadowReadUniforms {
  matrix: mat4x4<f32>,
  // x: enabled (1 or 0), y: edgeFade, zw: unused
  params: vec4<f32>,
};

@group(${group}) @binding(0) var<uniform> cloudShadowRead: CloudShadowReadUniforms;
@group(${group}) @binding(1) var cloudShadowMapTex: texture_2d<f32>;
@group(${group}) @binding(2) var cloudShadowMapSampler: sampler;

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
  #attachedView: GPUTextureView;
  #bindGroup: GPUBindGroup;

  private constructor(device: GPUDevice) {
    this.#device = device;
    this.layout = device.createBindGroupLayout({
      label: 'cloud shadow read layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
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
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#fallbackTex = device.createTexture({
      label: 'cloud shadow neutral 1x1',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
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
    this.#device.queue.writeBuffer(
      this.#uniform,
      0,
      this.#data.buffer,
      this.#data.byteOffset,
      SHADOW_READ_UNIFORM_BYTES,
    );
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
    this.#device.queue.writeBuffer(
      this.#uniform,
      0,
      this.#data.buffer,
      this.#data.byteOffset,
      SHADOW_READ_UNIFORM_BYTES,
    );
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
  readonly matrix = new Float32Array(16);
  readonly #device: GPUDevice;
  readonly #uniform: GPUBuffer;
  readonly #data = new Float32Array(SHADOW_COMPUTE_UNIFORM_BYTES / 4);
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
    this.extentM = opts.extentM ?? CLOUD_SHADOW_EXTENT_M;
    this.#sizeOverride = opts.size ?? null;
    this.matrix[0] = 1;
    this.matrix[5] = 1;
    this.matrix[10] = 1;
    this.matrix[15] = 1;

    this.#uniform = device.createBuffer({
      label: 'clouds shadow compute uniforms',
      size: SHADOW_COMPUTE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const module = device.createShaderModule({
      label: 'clouds shadow compute',
      code: CLOUD_SHADOW_COMPUTE_WGSL,
    });
    this.#layout = device.createBindGroupLayout({
      label: 'clouds shadow compute layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 5,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
        },
      ],
    });
    this.#pipe = device.createComputePipeline({
      label: 'clouds shadow compute pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      compute: { module, entryPoint: 'main' },
    });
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
      this.#hasComputed = false;
      const oldView = this.#view ?? undefined;
      if (oldView) CloudShadowResources.for(this.#device).reset(oldView);
      // Defer destruction until after this frame's CommandEncoder is submitted: earlier passes
      // (e.g. opaque terrain sampling CloudShadowResources from the previous frame) may still
      // bind the replaced texture in the active command buffer.
      if (this.#texture) this.#retireNow.push(this.#texture);
      this.#size = size;
      this.#texture = this.#device.createTexture({
        label: `clouds shadow map ${size}`,
        size: { width: size, height: size },
        format: 'rgba16float',
        usage:
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });
      this.#view = this.#texture.createView();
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

    const texelM = this.extentM / size;
    const snapX = Math.round(input.camAbsSM / texelM);
    const snapY = Math.round(input.camUM / texelM);
    const centreX = snapX * texelM - input.camAbsSM;
    const centreY = snapY * texelM - input.camUM;
    const refZ = -input.camHM;
    const active =
      input.enabled &&
      input.layer.coverage > 0 &&
      input.layer.density > 0 &&
      input.layer.topM > input.layer.baseM &&
      input.sunDir[2] >= CLOUD_SHADOW_MIN_SUN_Z;

    cloudShadowMatrix(input.sunDir, refZ, centreX, centreY, this.extentM, this.matrix);

    const typeMod = input.typeModStrength ?? 1;
    let dU = Math.abs(input.shapeOffsetU - this.#lastShapeOffU);
    if (dU > 0.5) dU = 1 - dU;
    let dV = Math.abs(input.shapeOffsetV - this.#lastShapeOffV);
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
      typeMod !== this.#lastTypeMod ||
      input.layer.baseM !== this.#lastBaseM ||
      input.layer.topM !== this.#lastTopM ||
      input.layer.density !== this.#lastDensity ||
      Math.abs(input.camHM - this.#lastCamHM) >= CLOUD_SHADOW_ALT_EPS_M ||
      Math.abs(input.sunDir[0] - this.#lastSunX) >= CLOUD_SHADOW_SUN_EPS ||
      Math.abs(input.sunDir[1] - this.#lastSunY) >= CLOUD_SHADOW_SUN_EPS ||
      Math.abs(input.sunDir[2] - this.#lastSunZ) >= CLOUD_SHADOW_SUN_EPS ||
      driftM >= CLOUD_SHADOW_DRIFT_EPS_M;

    if (dirty) {
      this.#hasComputed = true;
      this.#lastActive = active;
      this.#lastSize = size;
      this.#lastNoise = input.noise;
      this.#lastWeatherUpdates = input.noise.weatherUpdates;
      this.#lastSnapX = snapX;
      this.#lastSnapY = snapY;
      this.#lastCamHM = input.camHM;
      this.#lastBaseM = input.layer.baseM;
      this.#lastTopM = input.layer.topM;
      this.#lastDensity = input.layer.density;
      this.#lastSunX = input.sunDir[0];
      this.#lastSunY = input.sunDir[1];
      this.#lastSunZ = input.sunDir[2];
      this.#lastShapeOffU = input.shapeOffsetU;
      this.#lastShapeOffV = input.shapeOffsetV;
      this.#lastTypeMod = typeMod;

      const d = this.#data;
      d[0] = input.sunDir[0];
      d[1] = input.sunDir[1];
      d[2] = input.sunDir[2];
      d[3] = active ? 1 : 0;
      d[4] = input.layer.baseM - input.camHM;
      d[5] = input.layer.topM - input.camHM;
      d[6] = refZ;
      d[7] = input.layer.density;
      d[8] = centreX;
      d[9] = centreY;
      d[10] = this.extentM;
      d[11] = 1 / size;
      d[12] = input.noise.centreRelS;
      d[13] = input.noise.centreRelU;
      d[14] = 1 / input.noise.weatherExtentM;
      d[15] = input.layer.baseM;
      d[16] = input.shapeOffsetU;
      d[17] = input.shapeOffsetV;
      d[18] = input.camHM;
      d[19] = typeMod;

      this.#device.queue.writeBuffer(
        this.#uniform,
        0,
        d.buffer,
        d.byteOffset,
        SHADOW_COMPUTE_UNIFORM_BYTES,
      );

      const wg = Math.ceil(size / 8);
      const passEnc = encoder.beginComputePass({ label: 'clouds shadow map' });
      passEnc.setPipeline(this.#pipe);
      passEnc.setBindGroup(0, this.#bindGroup as GPUBindGroup);
      passEnc.dispatchWorkgroups(wg, wg, 1);
      passEnc.end();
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
    if (this.#view) CloudShadowResources.for(this.#device).reset(this.#view);
    this.#texture?.destroy();
    for (const tex of this.#retirePrev) tex.destroy();
    for (const tex of this.#retireNow) tex.destroy();
    this.#retirePrev.length = 0;
    this.#retireNow.length = 0;
    this.#uniform.destroy();
    this.#texture = null;
    this.#view = null;
    this.#bindGroup = null;
    this.#hasComputed = false;
    this.#lastNoise = null;
  }
}
