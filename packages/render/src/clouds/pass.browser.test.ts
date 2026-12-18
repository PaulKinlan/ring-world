// Browser WebGPU tests for render-clouds (docs/tasks/render-clouds.md):
// - pass discovery (`flag = 'render-clouds'`, `order = PASS_ORDER.clouds = 310`)
// - shader compilation and zero WebGPU validation errors on laptop & hero tiers, resize, setRing, destroy
// - baked 128^3 shape and 32^3 detail 3D noise textures are populated, non-constant, and tile seamlessly
// - GPU shadow map optical depth agrees with a fine 256-step GPU march of the same textures within 5%
// - `cloudShadowAtWgsl` defaults to neutral 1.0 and reads published shadow transmittance in bounds
// - depth ordering: clouds composite over sky and distant (25 km) geometry, never over near (200 m) geometry
// - temporal reprojection rejects disoccluded pixels on the very first unoccluded frame
// - vacuum ring and coverage = 0 leave scene pixels untouched
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  LIGHT_BLOCK_FLOATS,
  PASS_ORDER,
  type RingSpec,
  writeFrameUniforms,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { createAtmosphereHifiPass } from '../atmosphere-hifi/index.ts';
import { createGpu } from '../device/device.ts';
import { invert, mat4, NEAR_M, viewProjection } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { CLOUD_SHADOW_SAMPLES, type CloudLayer, marchOpticalDepth } from './model.ts';
import { CLOUD_DETAIL_SIZE, CLOUD_SHAPE_SIZE } from './noise.ts';
import * as localPassModule from './pass.ts';
import {
  CLOUD_COMPOSITE_F16_WGSL,
  CLOUD_COMPOSITE_WGSL,
  CLOUD_HDR_CAP,
  CLOUD_MARCH_F16_WGSL,
  CLOUD_MARCH_WGSL,
  CLOUD_REPROJECT_F16_WGSL,
  CLOUD_REPROJECT_WGSL,
  CloudsPass,
  flag as cloudsFlag,
} from './pass.ts';
import { CLOUD_SHADOW_COMPUTE_WGSL, CloudShadowResources, cloudShadowAtWgsl } from './shadowmap.ts';
import { ARCH_CLOUD_WGSL, CLOUD_MATH_WGSL } from './wgsl-common.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function getWebGpuTier(): Promise<{ available: boolean; software: boolean }> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { available: false, software: false };
  return { available: true, software: isSoftwareWebGpuAdapter(adapter) };
}

/** Converts an IEEE 754 binary16 bit pattern to a JavaScript float64 number. */
function f16ToF32(h: number): number {
  const s = (h & 0x8000) !== 0 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x03ff;
  if (e === 0) return m === 0 ? s * 0 : s * 2 ** -14 * (m / 1024);
  if (e === 31) return m === 0 ? s * Number.POSITIVE_INFINITY : Number.NaN;
  return s * 2 ** (e - 15) * (1 + m / 1024);
}

function align256(n: number): number {
  return (n + 255) & ~255;
}

async function readRgba16fTex(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bpp = 8;
  const bpr = align256(width * bpp);
  const staging = device.createBuffer({
    size: bpr * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow: bpr }, { width, height });
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const u16 = new Uint16Array(staging.getMappedRange());
  const out = new Float32Array(width * height * 4);
  const stride = bpr / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = y * stride + x * 4;
      const di = (y * width + x) * 4;
      out[di] = f16ToF32(u16[si] ?? 0);
      out[di + 1] = f16ToF32(u16[si + 1] ?? 0);
      out[di + 2] = f16ToF32(u16[si + 2] ?? 0);
      out[di + 3] = f16ToF32(u16[si + 3] ?? 0);
    }
  }
  staging.unmap();
  staging.destroy();
  return out;
}

async function readRgba8Slice(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
  z: number,
): Promise<Uint8Array> {
  const bpp = texture.format === 'r8unorm' ? 1 : 4;
  const bpr = align256(width * bpp);
  const staging = device.createBuffer({
    size: bpr * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture, origin: { x: 0, y: 0, z } },
    { buffer: staging, bytesPerRow: bpr, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const raw = new Uint8Array(staging.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  if (bpp === 1) {
    for (let y = 0; y < height; y++) {
      const srcRow = y * bpr;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        out[dstRow + x * 4] = raw[srcRow + x] ?? 0;
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      out.set(raw.subarray(y * bpr, y * bpr + width * 4), y * width * 4);
    }
  }
  staging.unmap();
  staging.destroy();
  return out;
}

const FILL_SCENE_WGSL = /* wgsl */ `
struct FillParams {
  bg: vec4<f32>,
  // x: splitLeftPx (near occluder x < splitLeftPx), y: splitRightPx (far geom x >= splitRightPx)
  // z: nearDepth, w: farDepth
  bands: vec4<f32>,
  // x: centerBoxHalfPx, y: centerBoxDepth, z: width, w: height
  box: vec4<f32>,
};

@group(0) @binding(0) var<uniform> fp: FillParams;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

struct FOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> FOut {
  var d: f32 = 0.0;
  let center = vec2<f32>(fp.box.z, fp.box.w) * 0.5;
  if (fp.box.x > 0.0 && abs(pos.x - center.x) < fp.box.x && abs(pos.y - center.y) < fp.box.x) {
    d = fp.box.y;
  } else if (pos.x < fp.bands.x) {
    d = fp.bands.z;
  } else if (pos.x >= fp.bands.y) {
    d = fp.bands.w;
  }
  return FOut(fp.bg, d);
}
`;

// Independent 256-step GPU reference optical depth integrator sampling the exact same baked 3D
// shape and 2D weather textures bound by CloudShadowMap.
const REF_SHADOW_MARCH_WGSL = /* wgsl */ `
${CLOUD_MATH_WGSL}

struct RefParams {
  sun: vec4<f32>,
  layer: vec4<f32>,   // baseZ, topZ, refZ, density
  bounds: vec4<f32>,  // centreX, centreY, extentM, shadowSize
  weather: vec4<f32>, // weatherCentreRel.xy, invWeatherExtentM, baseM
  offset: vec4<f32>,  // shapeOffsetU, shapeOffsetV, h0, count
};

@group(0) @binding(0) var<uniform> rp: RefParams;
@group(0) @binding(1) var shapeTex: texture_3d<f32>;
@group(0) @binding(2) var weatherTex: texture_2d<f32>;
@group(0) @binding(3) var repeatSampler: sampler;
@group(0) @binding(4) var clampSampler: sampler;
@group(0) @binding(5) var shadowTex: texture_2d<f32>;
@group(0) @binding(6) var<storage, read_write> outPairs: array<vec2<f32>>;

@compute @workgroup_size(16, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(rp.offset.w);
  let total = n * n;
  if (gid.x >= total) {
    return;
  }
  let gx = gid.x % n;
  let gy = gid.x / n;
  let sz = i32(rp.bounds.w);
  let ix = clamp(i32(((f32(gx) + 0.5) / f32(n)) * rp.bounds.w), 0, sz - 1);
  let iy = clamp(i32(((f32(gy) + 0.5) / f32(n)) * rp.bounds.w), 0, sz - 1);
  let uv = (vec2<f32>(f32(ix), f32(iy)) + vec2<f32>(0.5)) / rp.bounds.w;
  let x = rp.bounds.x + (uv.x - 0.5) * rp.bounds.z;
  let y = rp.bounds.y + (uv.y - 0.5) * rp.bounds.z;
  let baseZ = rp.layer.x;
  let topZ = rp.layer.y;
  let thickness = topZ - baseZ;
  let invSunZ = 1.0 / rp.sun.z;
  let steps: u32 = 256u;
  let slant = (thickness / f32(steps)) * invSunZ;
  var od: f32 = 0.0;
  for (var i: u32 = 0u; i < steps; i = i + 1u) {
    let fracH = (f32(i) + 0.5) / f32(steps);
    let z = baseZ + fracH * thickness;
    let t = (z - rp.layer.z) * invSunZ;
    let px = x + rp.sun.x * t;
    let py = y + rp.sun.y * t;
    let wUv = clamp(
      vec2<f32>(0.5) + (vec2<f32>(px, py) - rp.weather.xy) * rp.weather.z,
      vec2<f32>(0.0),
      vec2<f32>(1.0),
    );
    let weather = textureSampleLevel(weatherTex, clampSampler, wUv, 0.0);
    if (weather.x < 0.01) {
      continue;
    }
    let heightM = rp.offset.z + z;
    let hf = (heightM - rp.weather.w) / thickness;
    if (hf <= 0.0 || hf >= 1.0) {
      continue;
    }
    let sUv = vec3<f32>(
      px * CLOUD_SHAPE_INV_PERIOD + rp.offset.x,
      py * CLOUD_SHAPE_INV_PERIOD + rp.offset.y,
      heightM * CLOUD_SHAPE_INV_PERIOD,
    );
    let sv = textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x;
    let d = cloudCoverageRemap(sv * cloudHeightProfile(hf, weather.x), weather.x);
    od = od + d * rp.layer.w * weather.z * CLOUD_SIGMA_PER_M * slant;
  }
  let mapOd = textureLoad(shadowTex, vec2<i32>(ix, iy), 0).y;
  outPairs[gid.x] = vec2<f32>(mapOd, min(od, 20.0));
}
`;

function writeTestFrameUniforms(
  device: GPUDevice,
  buf: GPUBuffer,
  ring: RingSpec,
  width: number,
  height: number,
  pitch: number,
  sunDir: readonly [number, number, number],
  frameIndex: number,
  prevVpOverride?: Float64Array,
  overrides?: {
    sunVis?: number;
    sunColor?: readonly [number, number, number];
  },
): Float64Array {
  const vp = viewProjection(0, pitch, Math.PI / 3, width / height, mat4());
  const invVp = mat4();
  invert(vp, invVp);
  const f32 = new Float32Array(FRAME_UNIFORM_FLOATS);
  const sunVis = overrides?.sunVis ?? 1;
  const sc = overrides?.sunColor ?? [1, 0.9, 0.84];
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      prevViewProj: prevVpOverride ?? vp,
      originToCamera: [0, 0, 0, 50],
      ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
      cameraRing: [0, 0, 50, 0],
      sunDir: [sunDir[0], sunDir[1], sunDir[2], sunVis],
      sunColor: [sc[0], sc[1], sc[2], ring.star.angularRadiusRad],
      light: new Float32Array(LIGHT_BLOCK_FLOATS),
      viewport: [width, height, 1 / width, 1 / height],
      time: [43_200, 0.5, frameIndex, 1],
    },
    f32,
  );
  device.queue.writeBuffer(buf, 0, f32.buffer, f32.byteOffset, FRAME_UNIFORMS_BYTES);
  return vp;
}

function makeSceneHarness(device: GPUDevice, width: number, height: number) {
  const color = device.createTexture({
    size: { width, height },
    format: SCENE_COLOR_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const depth = device.createTexture({
    size: { width, height },
    format: SCENE_DEPTH_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const fillBuf = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const frameBuf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const mod = device.createShaderModule({ code: FILL_SCENE_WGSL });
  const pipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: true,
      depthCompare: 'always',
    },
  });
  const bg = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: fillBuf } }],
  });
  return {
    color,
    depth,
    colorView: color.createView(),
    depthView: depth.createView(),
    frameBuf,
    fill(
      encoder: GPUCommandEncoder,
      bgRgba: readonly [number, number, number, number],
      bands: readonly [number, number, number, number],
      box: readonly [number, number],
    ) {
      const data = new Float32Array([
        bgRgba[0],
        bgRgba[1],
        bgRgba[2],
        bgRgba[3],
        bands[0],
        bands[1],
        bands[2],
        bands[3],
        box[0],
        box[1],
        width,
        height,
      ]);
      device.queue.writeBuffer(fillBuf, 0, data);
      const rp = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: this.colorView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
        depthStencilAttachment: {
          view: this.depthView,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 0,
        },
      });
      rp.setPipeline(pipe);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
    },
    destroy() {
      color.destroy();
      depth.destroy();
      fillBuf.destroy();
      frameBuf.destroy();
    },
  };
}

function sampleMeanRgb(
  rgba: Float32Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      r += rgba[i] ?? 0;
      g += rgba[i + 1] ?? 0;
      b += rgba[i + 2] ?? 0;
      n++;
    }
  }
  return [r / n, g / n, b / n];
}

describe('CloudsPass (WebGPU)', () => {
  it('registers behind flag "render-clouds" at PASS_ORDER.clouds (310)', () => {
    expect(cloudsFlag).toBe('render-clouds');
    const found = ([{ id: 'clouds', module: localPassModule }] satisfies PassEntry[]).find(
      (p) => p.module.flag === 'render-clouds',
    );
    expect(found).toBeDefined();
    const instance = found?.module.default();
    expect(instance?.name).toBe('clouds');
    expect(instance?.order).toBe(PASS_ORDER.clouds);
    expect(PASS_ORDER.clouds).toBe(310);
  });

  it('compiles all cloud WGSL modules, bakes 128^3/32^3 tiling noise, matches shadow optical depth, enforces depth order, and rejects disocclusion', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const software = isSoftwareWebGpuAdapter(gpu);

    // 1. Validate shader module compilation including arch cloud helper and cloudShadowAtWgsl.
    const archSmoke = /* wgsl */ `
${ARCH_CLOUD_WGSL}
${cloudShadowAtWgsl(0)}
@compute @workgroup_size(1)
fn main() {
  let a = evalArchCloud(vec2<f32>(0.2, 0.3), 0.5, 1.0, 7u, 0.7, 1.0, vec3<f32>(1.0), vec3<f32>(0.2, 0.4, 1.0));
  let s = cloudShadowAt(vec3<f32>(0.0, 0.0, 0.0));
  _ = a.cover + s;
}
`;
    for (const [label, code] of [
      ['march', CLOUD_MARCH_WGSL],
      ['reproject', CLOUD_REPROJECT_WGSL],
      ['composite', CLOUD_COMPOSITE_WGSL],
      ['shadow', CLOUD_SHADOW_COMPUTE_WGSL],
      ['arch+shadowAt', archSmoke],
    ] as const) {
      const mod = device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
    }

    // 2. Neutral default cloudShadowAt returns 1.0 before any CloudsPass publishes.
    const shadowProbeMod = device.createShaderModule({
      code: /* wgsl */ `
${cloudShadowAtWgsl(0)}
@group(1) @binding(0) var<storage, read_write> outVals: array<f32>;
@compute @workgroup_size(1)
fn main() {
  outVals[0] = cloudShadowAt(vec3<f32>(0.0, 0.0, -50.0));
  outVals[1] = cloudShadowAt(vec3<f32>(900000.0, 0.0, -50.0));
}
`,
    });
    const probePipe = device.createComputePipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [
          CloudShadowResources.for(device).layout,
          device.createBindGroupLayout({
            entries: [
              { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
            ],
          }),
        ],
      }),
      compute: { module: shadowProbeMod, entryPoint: 'main' },
    });
    const probeBuf = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const probeRead = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const probeBg = device.createBindGroup({
      layout: probePipe.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: probeBuf } }],
    });
    cleanups.push(() => {
      probeBuf.destroy();
      probeRead.destroy();
    });
    const runShadowProbe = async (): Promise<[number, number]> => {
      const enc = device.createCommandEncoder();
      const cp = enc.beginComputePass();
      cp.setPipeline(probePipe);
      cp.setBindGroup(0, CloudShadowResources.for(device).bindGroup);
      cp.setBindGroup(1, probeBg);
      cp.dispatchWorkgroups(1);
      cp.end();
      enc.copyBufferToBuffer(probeBuf, 0, probeRead, 0, 8);
      device.queue.submit([enc.finish()]);
      await probeRead.mapAsync(GPUMapMode.READ);
      const v = new Float32Array(probeRead.getMappedRange().slice(0));
      probeRead.unmap();
      return [v[0] ?? 0, v[1] ?? 0];
    };
    const neutral = await runShadowProbe();
    expect(neutral[0]).toBeCloseTo(1, 5);
    expect(neutral[1]).toBeCloseTo(1, 5);

    // 3. Init CloudsPass on tuned preset inside a validation scope.
    device.pushErrorScope('validation');
    const ring = skyPresetById('tuned').spec;
    const pass = new CloudsPass({
      layer: { baseM: 1500, topM: 4000, coverage: 1.0, density: 1.0 },
    });
    pass.jitterEnabled = false;
    pass.typeModStrength = 0;
    pass.sunDirOverride = [0.25, 0.15, Math.sqrt(1 - 0.25 * 0.25 - 0.15 * 0.15)];
    await pass.init(device, ring);
    cleanups.push(() => pass.destroy());

    const noise = pass.noise;
    if (!noise) throw new Error('expected noise after init');
    expect(noise.shapeSize).toBe(CLOUD_SHAPE_SIZE);
    expect(noise.detailSize).toBe(CLOUD_DETAIL_SIZE);

    // 4. Verify baked 128^3 shape and 32^3 detail slices span a wide dynamic range and wrap smoothly.
    const shapeSlice0 = await readRgba8Slice(
      device,
      noise.shapeTexture,
      CLOUD_SHAPE_SIZE,
      CLOUD_SHAPE_SIZE,
      0,
    );
    const shapeSliceLast = await readRgba8Slice(
      device,
      noise.shapeTexture,
      CLOUD_SHAPE_SIZE,
      CLOUD_SHAPE_SIZE,
      CLOUD_SHAPE_SIZE - 1,
    );
    let sMin = 255;
    let sMax = 0;
    let seamDiff = 0;
    let interiorDiff = 0;
    for (let y = 0; y < CLOUD_SHAPE_SIZE; y++) {
      for (let x = 0; x < CLOUD_SHAPE_SIZE; x++) {
        const i = (y * CLOUD_SHAPE_SIZE + x) * 4;
        const v = shapeSlice0[i] ?? 0;
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
        seamDiff += Math.abs(v - (shapeSliceLast[i] ?? 0));
        const nx = (y * CLOUD_SHAPE_SIZE + ((x + 1) % CLOUD_SHAPE_SIZE)) * 4;
        interiorDiff += Math.abs(v - (shapeSlice0[nx] ?? 0));
      }
    }
    expect(sMax - sMin).toBeGreaterThan(150);
    // Adjacent wrapped slices along z should be comparable in continuity to adjacent x texels.
    expect(seamDiff / interiorDiff).toBeLessThan(2.0);

    const detailSlice = await readRgba8Slice(
      device,
      noise.detailTexture,
      CLOUD_DETAIL_SIZE,
      CLOUD_DETAIL_SIZE,
      0,
    );
    let dMin = 255;
    let dMax = 0;
    for (let i = 0; i < detailSlice.length; i += 4) {
      const v = detailSlice[i] ?? 0;
      if (v < dMin) dMin = v;
      if (v > dMax) dMax = v;
    }
    expect(dMax - dMin).toBeGreaterThan(100);

    // 5. Render overcast frame with left band = near occluder (200 m), middle = sky (depth 0),
    //    right band = far mountain (25 km, behind cloud shell at pitch = 0.25 rad where t0 ≈ 5.8 km).
    const scale = software ? 0.5 : 1;
    const W = Math.round(128 * scale);
    const H = Math.round(64 * scale);
    const nearBandEnd = Math.round(40 * scale);
    const farBandStart = Math.round(88 * scale);
    const boxHalfW = Math.round(24 * scale);
    const pitch = 0.25;
    const sunDir = pass.sunDirOverride;
    const harness = makeSceneHarness(device, W, H);
    cleanups.push(() => harness.destroy());
    const view = emptyViewState();
    view.h = 50;
    view.pitch = pitch;
    view.fovRad = Math.PI / 3;
    const bg: [number, number, number, number] = [0.08, 0.16, 0.42, 1];
    const nearDepth = NEAR_M / 200; // 200 m forward distance (< 1500 m base)
    const farDepth = NEAR_M / 25_000; // 25 km forward distance (well past ~5.8 km entry)

    const ctx: FrameContext = {
      device,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: harness.colorView,
      depthView: harness.depthView,
      frameUniforms: harness.frameBuf,
      view,
      origin: { absS: 0, u: 0, h: 50 },
      ring,
      timeS: 43_200,
      quality: 'low',
      width: W,
      height: H,
    };

    const renderOne = (
      frameIdx: number,
      bands: [number, number, number, number],
      box: [number, number],
    ) => {
      writeTestFrameUniforms(device, harness.frameBuf, ring, W, H, pitch, sunDir, frameIdx);
      const enc = device.createCommandEncoder();
      harness.fill(enc, bg, bands, box);
      ctx.encoder = enc;
      pass.encode(ctx);
      device.queue.submit([enc.finish()]);
    };

    renderOne(0, [nearBandEnd, farBandStart, nearDepth, farDepth], [0, 0]);
    const px = await readRgba16fTex(device, harness.color, W, H);
    const nearMean = sampleMeanRgb(
      px,
      W,
      Math.round(6 * scale),
      Math.round(16 * scale),
      Math.round(32 * scale),
      Math.round(48 * scale),
    );
    const skyMean = sampleMeanRgb(
      px,
      W,
      Math.round(48 * scale),
      Math.round(16 * scale),
      Math.round(80 * scale),
      Math.round(48 * scale),
    );
    const farMean = sampleMeanRgb(
      px,
      W,
      Math.round(96 * scale),
      Math.round(16 * scale),
      Math.round(122 * scale),
      Math.round(48 * scale),
    );

    // Near occluder (200 m) stays untouched (no cloud bleed over near trees).
    expect(Math.abs(nearMean[0] - bg[0])).toBeLessThan(0.002);
    expect(Math.abs(nearMean[1] - bg[1])).toBeLessThan(0.002);
    expect(Math.abs(nearMean[2] - bg[2])).toBeLessThan(0.002);
    // Open sky and distant 25 km surface are both visibly brightened by overcast sunlit clouds.
    expect(skyMean[0] - bg[0]).toBeGreaterThan(0.15);
    expect(farMean[0] - bg[0]).toBeGreaterThan(0.15);

    // Published cloudShadowAt drops strictly below 1.0 under overcast sky and stays 1.0 far outside map.
    const liveShadow = await runShadowProbe();
    expect(liveShadow[0]).toBeLessThan(0.9);
    expect(liveShadow[1]).toBeCloseTo(1, 5);

    // 6. GPU shadow map optical depth vs independent 256-step GPU march across an 8x8 texel grid.
    const gridN = 8;
    const pairCount = gridN * gridN;
    const refMod = device.createShaderModule({ code: REF_SHADOW_MARCH_WGSL });
    const refPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: refMod, entryPoint: 'main' },
    });
    const refUniform = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const refOut = device.createBuffer({
      size: pairCount * 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const refRead = device.createBuffer({
      size: pairCount * 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      refUniform.destroy();
      refOut.destroy();
      refRead.destroy();
    });
    const shadow = pass.shadowMap;
    const shadowView = shadow?.view;
    if (!shadow || !shadowView) throw new Error('expected shadow map after encode');
    // Wind offset in pass with timeS = 43_200 and default wind [10, 3].
    const shapeOffU = ((43_200 * 10) % 8800) / 8800;
    const shapeOffV = ((43_200 * 3) % 8800) / 8800;
    device.queue.writeBuffer(
      refUniform,
      0,
      new Float32Array([
        sunDir[0],
        sunDir[1],
        sunDir[2],
        1,
        1500 - 50,
        4000 - 50,
        -50,
        1,
        0,
        0,
        shadow.extentM,
        shadow.size,
        noise.centreRelS,
        noise.centreRelU,
        1 / noise.activeWeatherExtentM,
        1500,
        shapeOffU,
        shapeOffV,
        50,
        gridN,
      ]),
    );
    const refBg = device.createBindGroup({
      layout: refPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: refUniform } },
        { binding: 1, resource: noise.shapeView },
        { binding: 2, resource: noise.weatherView },
        { binding: 3, resource: noise.repeatSampler },
        { binding: 4, resource: noise.clampSampler },
        { binding: 5, resource: shadowView },
        { binding: 6, resource: { buffer: refOut } },
      ],
    });
    const refEnc = device.createCommandEncoder();
    const rcp = refEnc.beginComputePass();
    rcp.setPipeline(refPipe);
    rcp.setBindGroup(0, refBg);
    rcp.dispatchWorkgroups(Math.ceil(pairCount / 16));
    rcp.end();
    refEnc.copyBufferToBuffer(refOut, 0, refRead, 0, pairCount * 8);
    device.queue.submit([refEnc.finish()]);
    await refRead.mapAsync(GPUMapMode.READ);
    const pairs = new Float32Array(refRead.getMappedRange().slice(0));
    refRead.unmap();

    let sumAbsErr = 0;
    let sumRef = 0;
    for (let i = 0; i < pairCount; i++) {
      const mapOd = pairs[i * 2] ?? 0;
      const refOd = pairs[i * 2 + 1] ?? 0;
      sumAbsErr += Math.abs(mapOd - refOd);
      sumRef += refOd;
    }
    expect(sumRef).toBeGreaterThan(1);
    const relErr = sumAbsErr / sumRef;
    // Also cross-check the analytic uniform slab expectation for CLOUD_SHADOW_SAMPLES.
    const uniformLayer: CloudLayer = { baseM: 1500, topM: 4000, coverage: 1, density: 1 };
    expect(
      marchOpticalDepth(
        () => 1,
        sunDir,
        0,
        (uniformLayer.topM - uniformLayer.baseM) / sunDir[2],
        CLOUD_SHADOW_SAMPLES,
      ),
    ).toBeGreaterThan(0);
    expect(relErr).toBeLessThan(0.05);

    // 7. Temporal disocclusion rejection on GPU: fill history with a near center box for 6 frames,
    //    then lift it and verify the center recovers >= 90% of unoccluded radiance on frame 1 (not 1/16).
    pass.resetHistory();
    renderOne(10, [0, W, 0, 0], [0, 0]);
    const unoccluded = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(58 * scale),
      Math.round(26 * scale),
      Math.round(70 * scale),
      Math.round(38 * scale),
    );
    for (let f = 11; f < 17; f++) {
      renderOne(f, [0, W, 0, 0], [boxHalfW, nearDepth]);
    }
    const occluded = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(58 * scale),
      Math.round(26 * scale),
      Math.round(70 * scale),
      Math.round(38 * scale),
    );
    expect(Math.abs(occluded[0] - bg[0])).toBeLessThan(0.002);

    renderOne(17, [0, W, 0, 0], [0, 0]);
    const disoccluded = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(58 * scale),
      Math.round(26 * scale),
      Math.round(70 * scale),
      Math.round(38 * scale),
    );
    expect(disoccluded[0] - bg[0]).toBeGreaterThan((unoccluded[0] - bg[0]) * 0.9);

    // 8. Hero <-> laptop quality toggle while an earlier pass on the same CommandEncoder binds
    //    the previous frame's CloudShadowResources (regression guard for deferred texture retirement).
    const toggleEnc = device.createCommandEncoder();
    const preProbe = toggleEnc.beginComputePass();
    preProbe.setPipeline(probePipe);
    preProbe.setBindGroup(0, CloudShadowResources.for(device).bindGroup);
    preProbe.setBindGroup(1, probeBg);
    preProbe.dispatchWorkgroups(1);
    preProbe.end();
    ctx.quality = 'high';
    ctx.encoder = toggleEnc;
    pass.encode(ctx);
    device.queue.submit([toggleEnc.finish()]);

    const toggleBackEnc = device.createCommandEncoder();
    const preProbe2 = toggleBackEnc.beginComputePass();
    preProbe2.setPipeline(probePipe);
    preProbe2.setBindGroup(0, CloudShadowResources.for(device).bindGroup);
    preProbe2.setBindGroup(1, probeBg);
    preProbe2.dispatchWorkgroups(1);
    preProbe2.end();
    ctx.quality = 'low';
    ctx.encoder = toggleBackEnc;
    pass.encode(ctx);
    device.queue.submit([toggleBackEnc.finish()]);

    // Hero tier steady-state CPU encode time (real budget: 3 ms whole-frame renderCpu; CI limit 10x).
    ctx.quality = software ? 'low' : 'high';
    renderOne(18, [0, W, 0, 0], [0, 0]);
    await ctx.device.queue.onSubmittedWorkDone();
    let f = 19;
    const m = await measureBudget(
      () => {
        renderOne(f++, [0, W, 0, 0], [0, 0]);
      },
      software ? { rounds: 2, warmups: 1, pauseMs: 10 } : {},
    );
    await ctx.device.queue.onSubmittedWorkDone();
    console.log(
      `render-clouds browser test: shadowRelErr=${(relErr * 100).toFixed(2)}%, encodeMs=${m.normalisedMs.toFixed(3)} (raw=${m.ms.toFixed(3)}, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(m.normalisedMs).toBeLessThan(30);

    // 9. Live render-atmosphere-hifi (#154) zero-alloc discovery via HifiFrameContext.passes (#152)
    //    across hero (32-slice) -> laptop (16-slice) froxel reallocation, then explicit detachment
    //    back to the standalone fallback.
    const hifiAtmos = createAtmosphereHifiPass();
    await hifiAtmos.init(device, ring);
    cleanups.push(() => hifiAtmos.destroy());
    const hifiCtx = ctx as HifiFrameContext;
    hifiCtx.passes = [hifiAtmos, pass];
    const prevTimeS = ctx.timeS;
    ctx.timeS = timeForDayFraction(ring, 0, 0.5);
    const renderWithHifi = (frameIdx: number, q: 'high' | 'low') => {
      ctx.quality = q;
      writeTestFrameUniforms(device, harness.frameBuf, ring, W, H, pitch, sunDir, frameIdx);
      const enc = device.createCommandEncoder();
      harness.fill(enc, bg, [0, W, 0, 0], [0, 0]);
      ctx.encoder = enc;
      hifiAtmos.encode(ctx);
      pass.encode(ctx);
      device.queue.submit([enc.finish()]);
    };
    renderWithHifi(27, 'high');
    expect(pass.stats.usingHifiAtmosphere).toBe(true);
    const hifiHeroMean = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(48 * scale),
      Math.round(16 * scale),
      Math.round(80 * scale),
      Math.round(48 * scale),
    );
    expect(Number.isFinite(hifiHeroMean[0])).toBe(true);
    expect(Number.isFinite(hifiHeroMean[1])).toBe(true);
    expect(Number.isFinite(hifiHeroMean[2])).toBe(true);
    expect(hifiHeroMean[0] - bg[0]).toBeGreaterThan(0.15);

    pass.setAtmosphereSource(hifiAtmos);
    renderWithHifi(28, 'low');
    expect(pass.stats.usingHifiAtmosphere).toBe(true);
    const hifiLaptopMean = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(48 * scale),
      Math.round(16 * scale),
      Math.round(80 * scale),
      Math.round(48 * scale),
    );
    expect(Number.isFinite(hifiLaptopMean[0])).toBe(true);
    expect(hifiLaptopMean[0] - bg[0]).toBeGreaterThan(0.15);

    // 9b. High-altitude above-cloud top lighting (#1057): viewing sunlit midday cloud tops from
    //     above (h = 4,500 m, pitch = -0.45 rad) must stay bright neutral-white instead of dark
    //     bruised purple-grey.
    const prevCamH = ctx.view.h;
    const prevCamPitch = ctx.view.pitch;
    ctx.view.h = 4500;
    ctx.view.pitch = -0.45;
    ctx.quality = software ? 'low' : 'high';
    pass.resetHistory();
    writeTestFrameUniforms(device, harness.frameBuf, ring, W, H, -0.45, [0.2, 0.0, 0.98], 280);
    {
      const enc = device.createCommandEncoder();
      harness.fill(enc, bg, [0, W, 0, 0], [0, 0]);
      ctx.encoder = enc;
      hifiAtmos.encode(ctx);
      pass.encode(ctx);
      device.queue.submit([enc.finish()]);
    }
    const aboveTopMean = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(32 * scale),
      Math.round(16 * scale),
      Math.round(96 * scale),
      Math.round(56 * scale),
    );
    expect(aboveTopMean[0]).toBeGreaterThan(0.6);
    expect(aboveTopMean[0] / Math.max(aboveTopMean[2], 1e-4)).toBeGreaterThan(0.75);
    ctx.view.h = prevCamH;
    ctx.view.pitch = prevCamPitch;
    pass.resetHistory();

    // Explicit null pins standalone fallback even while atmosphere-hifi remains in ctx.passes.
    pass.setAtmosphereResources(null);
    ctx.quality = software ? 'low' : 'high';
    ctx.timeS = prevTimeS;
    renderOne(29, [0, W, 0, 0], [0, 0]);
    expect(pass.stats.usingHifiAtmosphere).toBe(false);
    hifiCtx.passes = undefined;

    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    pass.setRing(vacuumRing);
    ctx.ring = vacuumRing;
    renderOne(30, [0, W, 0, 0], [0, 0]);
    const vacMean = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(48 * scale),
      Math.round(16 * scale),
      Math.round(80 * scale),
      Math.round(48 * scale),
    );
    expect(Math.abs(vacMean[0] - bg[0])).toBeLessThan(0.002);

    pass.setRing(ring);
    ctx.ring = ring;
    pass.layer.coverage = 0;
    renderOne(31, [0, W, 0, 0], [0, 0]);
    const clearMean = sampleMeanRgb(
      await readRgba16fTex(device, harness.color, W, H),
      W,
      Math.round(48 * scale),
      Math.round(16 * scale),
      Math.round(80 * scale),
      Math.round(48 * scale),
    );
    expect(Math.abs(clearMean[0] - bg[0])).toBeLessThan(0.002);

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
  }, 60_000);

  it('wires CloudsPass cloud shadows into TerrainPass with zero frame lag, quality resize, and clean restore', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const ring = skyPresetById('tuned').spec;
    const rk = computeRingKey(ring);
    const timeS = timeForDayFraction(ring, 0, 0.5);
    const groundH = syntheticHeightAt(ring, 0, 12, 0);

    const terrain = new TerrainPass({ initialQuality: 'low' });
    const clouds = new CloudsPass({
      ...(tier.software ? { noise: { shapeSize: 32, detailSize: 16, weatherSize: 64 } } : {}),
      layer: { baseM: 1500, topM: 4000, coverage: 1, density: 1 },
    });
    clouds.enabled = false;

    const passes: PassEntry[] = [
      { id: 'terrain', module: { default: () => terrain } },
      { id: cloudsFlag, module: { default: () => clouds } },
    ];
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 12, u: 0, h: groundH + 25, yaw: 0.25, pitch: -0.55, fovRad: 1.2, timeS },
      true,
    );

    let device: GPUDevice | null = null;
    const r = new Renderer({
      size: tier.software ? { width: 64, height: 36 } : { width: 128, height: 72 },
      flags: new Set(['render-terrain', cloudsFlag]),
      quality: 'low',
      passes,
      view,
      input: null,
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });

    let shared: ShadowResources | null = null;
    try {
      await r.start();
      r.setRing(ring);
      const deadline = Date.now() + 10_000;
      while (r.stats.passes.length < passes.length) {
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting for passes: ${r.stats.passes.join(',')}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      for (let ts = -1; ts <= 2; ts++) {
        for (let tu = -2; tu <= 2; tu++) {
          terrain.preloadTile(generateSyntheticTile(ring, rk, { level: 0, ts, tu }));
        }
      }

      if (!device) throw new Error('device unavailable');
      const gpuDevice = device as GPUDevice;
      shared = ShadowResources.for(gpuDevice);
      expect(shared.destroyed).toBe(false);

      gpuDevice.pushErrorScope('validation');

      // Prime TerrainPass specialized async pipeline compilation before capturing baseline
      // so frame 1 and the restored frame render through the identical compiled pipeline (#3014).
      await captureFrame(r);
      await terrain.waitForPendingPipelines();

      const baseline = await captureFrame(r);

      // Enabling CloudsPass takes effect on the very next frame (0-frame lag) via
      // Renderer's pre-uniforms + pre-passes prepareShadows/prepareFrameUniforms hooks.
      clouds.enabled = true;
      const shadowed = await captureFrame(r);
      const lowShadowSize = clouds.stats.shadowMapSize;
      expect(lowShadowSize).toBeGreaterThan(0);

      // Lower half looks strictly down onto lit synthetic terrain, avoiding sky pixels.
      let litSum = 0;
      let shadowedSum = 0;
      const startRow = Math.floor(baseline.height / 2);
      for (let y = startRow; y < baseline.height; y++) {
        for (let x = 0; x < baseline.width; x++) {
          const i = (y * baseline.width + x) * 4;
          litSum +=
            (baseline.rgba[i] ?? 0) + (baseline.rgba[i + 1] ?? 0) + (baseline.rgba[i + 2] ?? 0);
          shadowedSum +=
            (shadowed.rgba[i] ?? 0) + (shadowed.rgba[i + 1] ?? 0) + (shadowed.rgba[i + 2] ?? 0);
        }
      }
      expect(litSum).toBeGreaterThan(0);
      expect(shadowedSum).toBeLessThan(litSum * 0.85);

      // Quality toggle reallocates CloudShadowMap and updates ShadowResources without GPU errors.
      r.setQuality('high');
      await captureFrame(r);
      expect(clouds.stats.shadowMapSize).toBeGreaterThan(lowShadowSize);

      r.setQuality('low');
      clouds.enabled = false;
      await terrain.waitForPendingPipelines();
      const restored = await captureFrame(r);

      let restoredDiffs = 0;
      for (let y = startRow; y < baseline.height; y++) {
        for (let x = 0; x < baseline.width; x++) {
          const i = (y * baseline.width + x) * 4;
          if (
            baseline.rgba[i] !== restored.rgba[i] ||
            baseline.rgba[i + 1] !== restored.rgba[i + 1] ||
            baseline.rgba[i + 2] !== restored.rgba[i + 2]
          ) {
            restoredDiffs++;
          }
        }
      }
      expect(restoredDiffs).toBe(0);

      await gpuDevice.queue.onSubmittedWorkDone();
      const validationErr = await gpuDevice.popErrorScope();
      expect(validationErr).toBeNull();
    } finally {
      r.destroy();
    }
    expect(shared?.destroyed).toBe(true);
  }, 120_000);

  it('renders cleanly into coalesced sharedColorPass under 2x TAA dynres and live internal-size transitions with 0 WebGPU validation errors (#1332)', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    const software = isSoftwareWebGpuAdapter(gpu);
    const { device } = gpu;
    const pass = new CloudsPass(
      software ? { noise: { shapeSize: 32, detailSize: 16, weatherSize: 64 } } : {},
    );
    const ring = skyPresetById('tuned').spec;
    const wA = software ? 64 : 128;
    const hA = software ? 36 : 72;
    const wB = software ? 80 : 160;
    const hB = software ? 45 : 90;
    const outW = software ? 128 : 256;
    const outH = software ? 72 : 144;
    const qualityTier = software ? ('low' as const) : ('high' as const);
    const internalA = makeSceneHarness(device, wA, hA);
    const internalB = makeSceneHarness(device, wB, hB);
    try {
      await pass.init(device, ring);
      pass.layer.coverage = 0.72;
      pass.layer.density = 1.1;

      device.pushErrorScope('validation');

      // Frame 1: internalA targets with 2x TAA dynres output viewport in sharedColorPass.
      writeTestFrameUniforms(
        device,
        internalA.frameBuf,
        ring,
        outW,
        outH,
        0.25,
        [0.3, 0.1, 0.95],
        1,
      );
      const enc1 = device.createCommandEncoder();
      internalA.fill(enc1, [0.08, 0.14, 0.3, 1], [0, 0, 0, 0], [0, 0]);
      const ctx1 = {
        encoder: enc1,
        colorView: internalA.colorView,
        depthView: internalA.depthView,
        frameUniforms: internalA.frameBuf,
        ring,
        view: { ...emptyViewState(), h: 50, pitch: 0.25, fovRad: Math.PI / 3 },
        origin: { absS: 0, u: 0, h: 50 },
        width: outW,
        height: outH,
        timeS: 43_200,
        quality: qualityTier,
        targets: {
          internalWidth: wA,
          internalHeight: hA,
          outputWidth: outW,
          outputHeight: outH,
          views: {},
        },
        frameSeq: 1,
      };
      pass.preparePreComposite(ctx1 as never);
      const rp1 = enc1.beginRenderPass({
        colorAttachments: [{ view: internalA.colorView, loadOp: 'load', storeOp: 'store' }],
      });
      pass.encode({ ...ctx1, sharedColorPass: { encoder: rp1, hasDepth: false } } as never);
      rp1.end();
      device.queue.submit([enc1.finish()]);

      expect(pass.stats.quarterWidth).toBe(Math.ceil(wA / 4));
      expect(pass.stats.quarterHeight).toBe(Math.ceil(hA / 4));

      // Frame 2: live dynres step to internalB targets with deferred retirement of internalA targets.
      writeTestFrameUniforms(
        device,
        internalB.frameBuf,
        ring,
        outW,
        outH,
        0.25,
        [0.3, 0.1, 0.95],
        2,
      );
      const enc2 = device.createCommandEncoder();
      internalB.fill(enc2, [0.08, 0.14, 0.3, 1], [0, 0, 0, 0], [0, 0]);
      const ctx2 = {
        ...ctx1,
        encoder: enc2,
        colorView: internalB.colorView,
        depthView: internalB.depthView,
        frameUniforms: internalB.frameBuf,
        targets: {
          internalWidth: wB,
          internalHeight: hB,
          outputWidth: outW,
          outputHeight: outH,
          views: {},
        },
        frameSeq: 2,
      };
      pass.preparePreComposite(ctx2 as never);
      const rp2 = enc2.beginRenderPass({
        colorAttachments: [{ view: internalB.colorView, loadOp: 'load', storeOp: 'store' }],
      });
      pass.encode({ ...ctx2, sharedColorPass: { encoder: rp2, hasDepth: false } } as never);
      rp2.end();
      device.queue.submit([enc2.finish()]);

      expect(pass.stats.quarterWidth).toBe(Math.ceil(wB / 4));
      expect(pass.stats.quarterHeight).toBe(Math.ceil(hB / 4));

      // Read back internalB to confirm clouds composited brightly over the dark blue sky fill.
      const rgba = await readRgba16fTex(device, internalB.color, wB, hB);
      const [meanR, meanG, meanB] = sampleMeanRgb(rgba, wB, 0, 0, wB, Math.floor(hB / 2));
      expect(meanR + meanG + meanB).toBeGreaterThan(0.55);

      await device.queue.onSubmittedWorkDone();
      const validationErr = await device.popErrorScope();
      expect(validationErr).toBeNull();
    } finally {
      pass.destroy();
      internalA.destroy();
      internalB.destroy();
      device.destroy();
    }
  }, 120_000);

  it('samples all 16 subcells above the deck without moving single-frame or ground rays (#7164)', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const { device } = await createGpu();
    try {
      const module = device.createShaderModule({
        code: `${CLOUD_MARCH_WGSL}
          @compute @workgroup_size(16)
          fn probe(@builtin(local_invocation_index) i: u32) {
            let px = vec2<u32>(13, 7);
            let offset = cloudRayOffset(px, i, 5800.0 - 3200.0, true);
            let ground = cloudRayOffset(px, i, 2.0 - 3200.0, true);
            let frozen = cloudRayOffset(px, i, 5800.0 - 3200.0, false);
            textureStore(outColor, vec2<i32>(i32(i), 0), vec4<f32>(offset, length(ground), length(frozen)));
          }`,
      });
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: 'probe' },
      });
      const output = device.createTexture({
        size: [16, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      const enc = device.createCommandEncoder();
      const probe = enc.beginComputePass();
      probe.setPipeline(pipeline);
      probe.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 8, resource: output.createView() }],
        }),
      );
      probe.dispatchWorkgroups(1);
      probe.end();
      device.queue.submit([enc.finish()]);
      const samples = await readRgba16fTex(device, output, 16, 1);
      const cells = new Set<number>();
      for (let i = 0; i < samples.length; i += 4) {
        const x = (samples[i] ?? NaN) * 4 + 1.5;
        const y = (samples[i + 1] ?? NaN) * 4 + 1.5;
        expect([0, 1, 2, 3]).toContain(x);
        expect([0, 1, 2, 3]).toContain(y);
        expect(samples[i + 2]).toBe(0);
        expect(samples[i + 3]).toBe(0);
        cells.add(x + 4 * y);
      }
      expect(cells.size).toBe(16);
    } finally {
      device.destroy();
    }
  });

  it('expands activeWeatherExtentM and renders horizon clouds cleanly at flying altitude (1,200 m) with zero validation errors', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    const software = isSoftwareWebGpuAdapter(gpu);
    const { device } = gpu;
    const width = software ? 96 : 160;
    const height = software ? 54 : 96;
    const qualityTier = software ? ('low' as const) : ('high' as const);
    const ring = skyPresetById('tuned').spec;
    const targets = makeSceneHarness(device, width, height);
    const pass = new CloudsPass({
      noise: { shapeSize: 32, detailSize: 16, weatherSize: 64 },
    });
    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.layer.coverage = 0.72;
      pass.layer.density = 1.05;

      // 1. Flying view at 1,200 m AGL looking gently upward toward the distant cloud deck.
      const flyPitch = (6 * Math.PI) / 180;
      writeTestFrameUniforms(
        device,
        targets.frameBuf,
        ring,
        width,
        height,
        flyPitch,
        [0.3, 0.1, 0.95],
        1,
      );
      const encFly = device.createCommandEncoder();
      targets.fill(encFly, [0.06, 0.12, 0.26, 1], [0, 0, 0, 0], [0, 0]);
      pass.encode({
        encoder: encFly,
        colorView: targets.colorView,
        depthView: targets.depthView,
        frameUniforms: targets.frameBuf,
        ring,
        view: { ...emptyViewState(), h: 1_200, pitch: flyPitch, fovRad: Math.PI / 3 },
        origin: { absS: 0, u: 0, h: 1_200 },
        width,
        height,
        timeS: 43_200,
        quality: qualityTier,
        frameSeq: 1,
      } as never);
      device.queue.submit([encFly.finish()]);

      const noise = pass.noise;
      expect(noise).not.toBeNull();
      expect(noise?.activeWeatherExtentM).toBeGreaterThan(noise?.weatherExtentM ?? 0);

      const rgba = await readRgba16fTex(device, targets.color, width, height);
      const [meanR, meanG, meanB] = sampleMeanRgb(rgba, width, 0, 0, width, Math.floor(height / 2));
      expect(meanR + meanG + meanB).toBeGreaterThan(0.5);

      // 2. Dropping back to eye level (1.7 m) restores exact base weatherExtentM cleanly.
      const walkPitch = (12 * Math.PI) / 180;
      writeTestFrameUniforms(
        device,
        targets.frameBuf,
        ring,
        width,
        height,
        walkPitch,
        [0.3, 0.1, 0.95],
        2,
      );
      const encWalk = device.createCommandEncoder();
      targets.fill(encWalk, [0.06, 0.12, 0.26, 1], [0, 0, 0, 0], [0, 0]);
      pass.encode({
        encoder: encWalk,
        colorView: targets.colorView,
        depthView: targets.depthView,
        frameUniforms: targets.frameBuf,
        ring,
        view: { ...emptyViewState(), h: 1.7, pitch: walkPitch, fovRad: Math.PI / 3 },
        origin: { absS: 0, u: 0, h: 1.7 },
        width,
        height,
        timeS: 43_200,
        quality: qualityTier,
        frameSeq: 2,
      } as never);
      device.queue.submit([encWalk.finish()]);
      expect(noise?.activeWeatherExtentM).toBe(noise?.weatherExtentM);

      await device.queue.onSubmittedWorkDone();
      const validationErr = await device.popErrorScope();
      expect(validationErr).toBeNull();
    } finally {
      pass.destroy();
      targets.destroy();
      device.destroy();
    }
  }, 120_000);

  it('compiles shader-f16 cloud shaders, preserves silver-lining HDR cap <= 6.0, freezes exact 0-px under reducedMotion, and settles waitForPendingPipelines() with 0 GPU validation errors', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const gpu = await createGpu();
    const software = isSoftwareWebGpuAdapter(gpu);
    const { device } = gpu;
    const supportsF16 = device.features.has('shader-f16');
    const width = software ? 96 : 160;
    const height = software ? 54 : 96;
    const qualityTier = software ? ('low' as const) : ('high' as const);
    const ring = skyPresetById('tuned').spec;
    const targets = makeSceneHarness(device, width, height);
    const pass = new CloudsPass({
      noise: { shapeSize: 32, detailSize: 16, weatherSize: 64 },
      layer: { baseM: 1500, topM: 4000, coverage: 0.62, density: 1.0 },
      reducedMotion: true,
    });
    try {
      if (supportsF16) {
        for (const [label, code] of [
          ['march-f16', CLOUD_MARCH_F16_WGSL],
          ['reproject-f16', CLOUD_REPROJECT_F16_WGSL],
          ['composite-f16', CLOUD_COMPOSITE_F16_WGSL],
        ] as const) {
          const mod = device.createShaderModule({ label, code });
          const info = await mod.getCompilationInfo();
          const errs = info.messages.filter((m) => m.type === 'error');
          expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
        }
      }

      device.pushErrorScope('validation');
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(supportsF16);
      expect(pass.lastUsedF16).toBe(supportsF16);
      expect(pass.reducedMotion).toBe(true);

      // Look directly toward the star through thin sunlit cloud rims (high forward scatter mu -> 1).
      const pitch = 0.28;
      const sunForward: [number, number, number] = [Math.cos(pitch), 0.04, Math.sin(pitch)];
      const invLen = 1 / Math.hypot(sunForward[0], sunForward[1], sunForward[2]);
      sunForward[0] *= invLen;
      sunForward[1] *= invLen;
      sunForward[2] *= invLen;
      pass.sunDirOverride = sunForward;

      const renderFrame = (timeS: number, frameSeq: number) => {
        writeTestFrameUniforms(
          device,
          targets.frameBuf,
          ring,
          width,
          height,
          pitch,
          sunForward,
          frameSeq,
        );
        const enc = device.createCommandEncoder();
        targets.fill(enc, [0.05, 0.1, 0.24, 1], [0, 0, 0, 0], [0, 0]);
        pass.encode({
          encoder: enc,
          colorView: targets.colorView,
          depthView: targets.depthView,
          frameUniforms: targets.frameBuf,
          ring,
          view: { ...emptyViewState(), h: 50, pitch, fovRad: Math.PI / 3 },
          origin: { absS: 0, u: 0, h: 50 },
          width,
          height,
          timeS,
          quality: qualityTier,
          frameSeq,
        } as never);
        device.queue.submit([enc.finish()]);
      };

      // Prime async specialized pipeline if triggered, then capture two frames +60 s apart under reducedMotion.
      renderFrame(43_200, 1);
      await pass.waitForPendingPipelines();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      renderFrame(43_200, 2);
      const frameA = await readRgba16fTex(device, targets.color, width, height);

      renderFrame(43_260, 3);
      const frameB = await readRgba16fTex(device, targets.color, width, height);

      // Steady-state reducedMotion frame skips uniform writeBuffer cleanly (0 bytes uploaded).
      renderFrame(43_260.016, 4);
      renderFrame(43_260.032, 5);
      expect(pass.lastUploadedBytes).toBe(0);

      // Extreme 1e6 star radiance + poisoned NaN/+Inf sunColor & sunDir.w must never produce NaN/Inf
      // or f16 +Inf * 0 black squares on Apple Metal 3 fast-math.
      for (const [label, overrides] of [
        ['extreme-1e6', { sunColor: [1e6, 8e5, 6e5] as const, sunVis: 1 }],
        [
          'poisoned-nan-inf',
          {
            sunColor: [Number.NaN, Number.POSITIVE_INFINITY, -10] as const,
            sunVis: Number.NaN,
          },
        ],
      ] as const) {
        writeTestFrameUniforms(
          device,
          targets.frameBuf,
          ring,
          width,
          height,
          pitch,
          sunForward,
          6,
          undefined,
          overrides,
        );
        const enc = device.createCommandEncoder();
        targets.fill(enc, [0.05, 0.1, 0.24, 1], [0, 0, 0, 0], [0, 0]);
        pass.encode({
          encoder: enc,
          colorView: targets.colorView,
          depthView: targets.depthView,
          frameUniforms: targets.frameBuf,
          ring,
          view: { ...emptyViewState(), h: 50, pitch, fovRad: Math.PI / 3 },
          origin: { absS: 0, u: 0, h: 50 },
          width,
          height,
          timeS: 43_260.048,
          quality: qualityTier,
          frameSeq: 6,
        } as never);
        device.queue.submit([enc.finish()]);
        const px = await readRgba16fTex(device, targets.color, width, height);
        let maxP = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i] ?? 0;
          const g = px[i + 1] ?? 0;
          const b = px[i + 2] ?? 0;
          expect(Number.isFinite(r) && r >= 0, `${label} r@${i}=${r}`).toBe(true);
          expect(Number.isFinite(g) && g >= 0, `${label} g@${i}=${g}`).toBe(true);
          expect(Number.isFinite(b) && b >= 0, `${label} b@${i}=${b}`).toBe(true);
          if (r > maxP) maxP = r;
          if (g > maxP) maxP = g;
          if (b > maxP) maxP = b;
        }
        expect(maxP, `${label} maxChan=${maxP}`).toBeLessThanOrEqual(CLOUD_HDR_CAP + 0.3);
        if (label === 'extreme-1e6') {
          expect(
            maxP,
            'extreme-1e6 must preserve sunlit HDR clouds rather than black-bleed',
          ).toBeGreaterThan(1.0);
        }
      }

      let frozenDiffs = 0;
      let maxChan = 0;
      let brightSum = 0;
      for (let i = 0; i < frameA.length; i += 4) {
        const r = frameA[i] ?? 0;
        const g = frameA[i + 1] ?? 0;
        const b = frameA[i + 2] ?? 0;
        expect(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)).toBe(true);
        if (r > maxChan) maxChan = r;
        if (g > maxChan) maxChan = g;
        if (b > maxChan) maxChan = b;
        brightSum += r + g + b;
        if (
          r !== frameB[i] ||
          g !== frameB[i + 1] ||
          b !== frameB[i + 2] ||
          frameA[i + 3] !== frameB[i + 3]
        ) {
          frozenDiffs++;
        }
      }
      expect(frozenDiffs).toBe(0);
      expect(brightSum).toBeGreaterThan(width * height * 0.4);
      // Background fill is <= 0.24; composited cloud output stays strictly finite and <= CLOUD_HDR_CAP + bg.
      expect(maxChan).toBeLessThanOrEqual(CLOUD_HDR_CAP + 0.3);

      // Steady-state encode timing (software-adapter guarded).
      pass.setReducedMotion(false);
      await device.queue.onSubmittedWorkDone();
      let seq = 10;
      const bench = await measureBudget(
        () => {
          renderFrame(43_200 + seq * 0.016, seq++);
        },
        software ? { rounds: 2, warmups: 1, pauseMs: 10 } : { rounds: 6, warmups: 2 },
      );
      await pass.waitForPendingPipelines();
      await device.queue.onSubmittedWorkDone();
      console.log(
        `render-clouds silver-lining polish: f16=${pass.usingF16}, sw=${software}, maxChan=${maxChan.toFixed(3)}, frozenDiffs=${frozenDiffs}, encodeMs=${bench.normalisedMs.toFixed(3)} (raw=${bench.ms.toFixed(3)})`,
      );
      expect(bench.normalisedMs).toBeLessThan(software ? 150 : 30);

      const validationErr = await device.popErrorScope();
      expect(validationErr).toBeNull();
    } finally {
      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      targets.destroy();
      device.destroy();
    }
  }, 120_000);
});
