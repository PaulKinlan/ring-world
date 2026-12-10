// The height-field terrain shadow on WebGPU, checked against its TypeScript mirror
// (heightfield-math.ts) on ground of a known shape: a smooth ridge on a plain.
import {
  absS,
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RingSpec,
  writeFrameUniforms,
} from '@arcward/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu, type Gpu } from '../device/device.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';
import { FunctionTerrainSource, type GroundFn } from './function-source.ts';
import { HeightfieldPart, type ShadowTerrainSource } from './heightfield.ts';
import {
  HF_TEXELS,
  type HfMarchParams,
  type HfVisibility,
  hfHalfM,
  hfTexelM,
  hfTileLevel,
  hfVisibility,
} from './heightfield-math.ts';
import { SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowResources } from './resources.ts';
import { shadowAtWgsl } from './shadow-at.ts';
import type { Star } from './star.ts';

function f16ToF32(h: number): number {
  const s = (h >> 15) & 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  let val: number;
  if (e === 0) val = (m / 1024) * 2 ** -14;
  else if (e === 31) val = m === 0 ? Number.POSITIVE_INFINITY : Number.NaN;
  else val = (1 + m / 1024) * 2 ** (e - 15);
  return s ? -val : val;
}

interface SharedGpu {
  gpu: Gpu;
  isSoftware: boolean;
}

let sharedGpuPromise: Promise<SharedGpu> | null = null;
let activeGpuErrors: string[] | null = null;

async function getSharedGpu(): Promise<SharedGpu> {
  if (!sharedGpuPromise) {
    sharedGpuPromise = createGpu().then((gpu) => {
      gpu.device.addEventListener('uncapturederror', (ev) => {
        activeGpuErrors?.push((ev as GPUUncapturedErrorEvent).error.message);
      });
      return { gpu, isSoftware: isSoftwareWebGpuAdapter(gpu.adapter) };
    });
  }
  return sharedGpuPromise;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  activeGpuErrors = null;
});

afterAll(async () => {
  if (!sharedGpuPromise) return;
  const { gpu } = await sharedGpuPromise.catch(() => ({ gpu: null }));
  sharedGpuPromise = null;
  gpu?.device.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

const CAM_S = 4096;
const RIDGE_AT = CAM_S + 150;
/** A smooth ridge along u, 60 m high and 240 m wide, on flat ground. */
const ridge: GroundFn = (s) => {
  const x = (s - RIDGE_AT) / 120;
  return Math.abs(x) >= 1 ? 0 : 30 * (1 + Math.cos(Math.PI * x));
};

interface Harness {
  device: GPUDevice;
  isSoftware: boolean;
  ring: RingSpec;
  part: HeightfieldPart;
  resources: ShadowResources;
  source: FunctionTerrainSource;
  ctx: FrameContext;
  star: Star;
  frame(): void;
  /** Runs frames until `n` more level updates have finished. */
  runUpdates(n: number): void;
  readShadow(level: number): Promise<Float32Array>;
}

async function harness(ground: GroundFn, sunElevationDeg: number): Promise<Harness> {
  const { gpu, isSoftware } = await getSharedGpu();
  const device = gpu.device;
  // WebGPU reports a bad pipeline or bind group out of band: collect it, fail on it.
  if (!activeGpuErrors) activeGpuErrors = [];
  const gpuErrors = activeGpuErrors;
  const ring = debugRing();
  const e = (sunElevationDeg * Math.PI) / 180;
  const star: Star = { x: Math.cos(e), y: 0, z: Math.sin(e), visible: 1, angularRadius: 0.0047 };
  const part = new HeightfieldPart((_ctx, out) => Object.assign(out, star));
  const resources = ShadowResources.for(device);
  part.init(device, ring, resources);
  const source = new FunctionTerrainSource(device, ground, ring.circumferenceM);
  // Tiles whose samples match levels 0 to 2, round the camera.
  for (const level of [0, 1, 2])
    source.addSquare(hfTileLevel(level), CAM_S, 0, hfHalfM(level) * 1.5);
  part.setTerrainSource(source);
  const view = emptyViewState();
  view.ts0 = CAM_S / 64;
  view.s = 0;
  view.u = 0;
  view.h = 1.7;
  const ctx = {
    device,
    encoder: undefined as unknown as GPUCommandEncoder,
    view,
    ring,
    quality: 'low',
    timeS: 0,
    width: 64,
    height: 64,
  } as unknown as FrameContext;
  cleanups.push(() => {
    expect(gpuErrors, 'WebGPU errors').toEqual([]);
    part.destroy();
    source.destroy();
    resources.destroy();
  });
  const frame = () => {
    const encoder = device.createCommandEncoder();
    ctx.encoder = encoder;
    part.encode(ctx, resources);
    resources.flush();
    device.queue.submit([encoder.finish()]);
  };
  return {
    device,
    isSoftware,
    ring,
    part,
    resources,
    source,
    ctx,
    star,
    frame,
    runUpdates(n) {
      const want = part.stats.updates + n;
      for (let i = 0; i < 400 && part.stats.updates < want; i++) frame();
      expect(part.stats.updates, 'level updates finished').toBeGreaterThanOrEqual(want);
    },
    async readShadow(level) {
      // rgba16float is 8 bytes per texel.
      const buffer = device.createBuffer({
        size: HF_TEXELS * HF_TEXELS * 8,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture: part.shadowTexture as GPUTexture, origin: { x: 0, y: 0, z: level } },
        { buffer, bytesPerRow: HF_TEXELS * 8 },
        { width: HF_TEXELS, height: HF_TEXELS },
      );
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const raw = new Uint16Array(buffer.getMappedRange());
      const out = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = f16ToF32(raw[i] ?? 0);
      buffer.unmap();
      buffer.destroy();
      return out;
    },
  };
}

const marchParams = (star: Star): HfMarchParams => ({
  sunX: star.x,
  sunY: star.y,
  sunZ: star.z,
  sunAngularRadius: star.angularRadius,
});

describe('HeightfieldPart (WebGPU)', () => {
  it('builds its levels coarsest first and reports them in the shadow uniforms', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const h = await harness(ridge, 20);
    h.frame();
    // Levels 5 and 4 have no terrain resident and are passed over. Level 3 is the
    // coarsest that can be filled (from the tiles that match level 2), so it goes first.
    expect(h.part.stats.activeLevel).toBe(3);
    h.runUpdates(4);
    h.frame();
    const u = h.resources.uniformData;
    const O = SHADOW_UNIFORM_OFFSETS;
    expect(u[O.hfInfo]).toBe(6); // the laptop tier's level count
    expect(u[O.hfInfo + 1]).toBe(HF_TEXELS);
    expect(u[O.hfInfo + 2]).toBeCloseTo(h.ring.radiusM, -1);
    expect(u[O.hfInfo + 3]).toBeCloseTo(1.7, 5);
    for (const level of [0, 1, 2]) {
      const at = O.hfLevel + level * 4;
      // The camera is on a snap point of every level, so each is centred on it.
      expect([u[at], u[at + 1], u[at + 2], u[at + 3]], `level ${level}`).toEqual([
        0,
        0,
        hfHalfM(level),
        1,
      ]);
    }
    expect(h.part.stats.validLevels).toBe(4);
  });

  it('casts the shadow of a ridge where the mirror and exact geometry put it', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const h = await harness(ridge, 20);
    // Levels 3, 2, 1, then 0: level 0 is marched with every level above it in place.
    h.runUpdates(4);
    const shadow = await h.readShadow(0);
    const texel = hfTexelM(0);
    const vis: HfVisibility = { full: 0, far: 0 };
    const row = HF_TEXELS / 2; // u = 0
    const groundRel = (dS: number) => ridge(CAM_S + dS, 0);
    let worst = 0;
    let within = 0;
    let gpuEdge = Number.NaN;
    let mirrorEdge = Number.NaN;
    const gpuAt = (x: number) => shadow[(row * HF_TEXELS + x) * 4] ?? 0;
    const mirrorAt = (x: number) => {
      const dS = (x - HF_TEXELS / 2) * texel;
      return hfVisibility(groundRel, 0, 3, dS, 0, groundRel(dS), marchParams(h.star), vis);
    };
    for (let x = 4; x < HF_TEXELS - 4; x++) {
      const d = Math.abs(gpuAt(x) - mirrorAt(x));
      worst = Math.max(worst, d);
      if (d <= 0.1) within++;
      // Walking towards the star: the first texel in shadow is the far end of the shadow.
      if (Number.isNaN(gpuEdge) && gpuAt(x) < 0.5 && gpuAt(x - 1) >= 0.5) gpuEdge = x;
      if (Number.isNaN(mirrorEdge) && mirrorAt(x) < 0.5 && mirrorAt(x - 1) >= 0.5) mirrorEdge = x;
    }
    const total = HF_TEXELS - 8;
    console.log(
      `[hf shadow] row u=0: ${within}/${total} texels within 0.1 of the mirror, worst ${worst.toFixed(3)}; ` +
        `shadow edge at texel ${gpuEdge} (GPU) and ${mirrorEdge} (mirror)`,
    );
    expect(Number.isNaN(gpuEdge)).toBe(false);
    expect(Math.abs(gpuEdge - mirrorEdge)).toBeLessThanOrEqual(1);
    expect(within / total).toBeGreaterThan(0.97);
    // Lit well behind the shadow, dark in the middle of it, lit on the crest.
    expect(gpuAt(8)).toBeGreaterThan(0.95);
    expect(gpuAt(Math.round(gpuEdge + 20))).toBeLessThan(0.05);
    expect(gpuAt(HF_TEXELS / 2 + Math.round(150 / texel))).toBeGreaterThan(0.95);
    // The shadow runs along u: every row agrees with the middle one.
    for (const y of [40, 100, 200]) {
      for (const x of [8, Math.round(gpuEdge + 20), 150]) {
        expect(
          Math.abs((shadow[(y * HF_TEXELS + x) * 4] ?? 0) - gpuAt(x)),
          `row ${y} texel ${x}`,
        ).toBeLessThan(0.05);
      }
    }
  });

  it('carries a distant shadow down from the coarse levels to the fine one', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    // A mesa 300 m high whose edge is 600 m ahead: beyond the reach of levels 0 and 1.
    const mesa: GroundFn = (s) => {
      const x = (s - (CAM_S + 600)) / 80;
      return x <= 0 ? 0 : x >= 1 ? 300 : 300 * x * x * (3 - 2 * x);
    };
    const low = await harness(mesa, 8);
    low.runUpdates(4);
    const dark = await low.readShadow(0);
    const centre = ((HF_TEXELS / 2) * HF_TEXELS + HF_TEXELS / 2) * 4;
    expect(dark[centre] ?? 1, 'star at 8 degrees: the camera is in the mesa shadow').toBeLessThan(
      0.05,
    );

    const high = await harness(mesa, 50);
    high.runUpdates(4);
    const lit = await high.readShadow(0);
    expect(lit[centre] ?? 0, 'star at 50 degrees: the camera is lit').toBeGreaterThan(0.95);
  });

  it('moves a level when the camera walks off its centre, and marches again when the star moves', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const h = await harness(ridge, 20);
    const settleFrames = h.isSoftware ? 12 : 40;
    h.runUpdates(4);
    for (let i = 0; i < settleFrames; i++) h.frame();
    const settled = h.part.stats.updates;
    for (let i = 0; i < settleFrames; i++) h.frame();
    expect(h.part.stats.updates, 'nothing to do while nothing changes').toBe(settled);

    // 100 m along s: past level 0's limit of 48 m and level 1's of 96 m, inside level 2's.
    h.ctx.view.ts0 += 1;
    h.ctx.view.s = 36;
    expect(absS(h.ctx.view)).toBe(CAM_S + 100);
    h.runUpdates(2);
    for (let i = 0; i < settleFrames; i++) h.frame();
    const u = h.resources.uniformData;
    const O = SHADOW_UNIFORM_OFFSETS;
    // Level 0 snaps to 64 m: the nearest snap point to +100 m is +128 m, 28 m ahead.
    expect(u[O.hfLevel]).toBe(28);
    expect(u[O.hfLevel + 3]).toBe(1);
    const afterMove = h.part.stats.updates;

    // The star climbs two degrees: every level is marched again.
    const e = (22 * Math.PI) / 180;
    h.star.x = Math.cos(e);
    h.star.z = Math.sin(e);
    h.runUpdates(4);
    expect(h.part.stats.updates).toBeGreaterThanOrEqual(afterMove + 4);
  });

  it('answers shadowAt from a shader the same as the map it reads', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const h = await harness(ridge, 20);
    const settleFrames = h.isSoftware ? 8 : 80;
    h.runUpdates(4);
    for (let i = 0; i < settleFrames; i++) h.frame();
    const shadow = await h.readShadow(0);
    const texel = hfTexelM(0);
    // Ground points along s at u = 0, placed as the terrain shader places them.
    const offsets = [-200, -150, -100, -60, -20, 20, 60, 100, 150, 200];
    const points = new Float32Array(offsets.length * 4);
    offsets.forEach((dS, i) => {
      const ground = ridge(CAM_S + dS, 0);
      const p = cylinderCamRelPos(dS, 0, ground, 1.7, h.ring.radiusM);
      points.set([p[0], p[1], p[2], 0], i * 4);
    });
    const { device } = h;
    const module = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1)}
@group(0) @binding(1) var<storage, read> points: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> results: array<f32>;
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  results[id.x] = shadowAt(points[id.x].xyz, vec3<f32>(0.0, 0.0, 1.0));
}`,
    });
    const info = await module.getCompilationInfo();
    expect(info.messages.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([]);
    const io = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [io, h.resources.layout] }),
      compute: { module, entryPoint: 'main' },
    });
    const inBuf = device.createBuffer({
      size: points.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(inBuf, 0, points);
    // Frame uniforms as a pass with no cloud pass has them: the cloud shadow transform
    // is the identity, and the shadow resources hold one white texel for the map.
    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    writeFrameUniforms(
      {
        viewProj: identity,
        invViewProj: identity,
        originToCamera: [0, 0, 0, 1.7],
        ring: [h.ring.radiusM, h.ring.widthM, h.ring.rimWallHeightM, h.ring.gravityG],
        cameraRing: [0, 0, 1.7, 0],
        sunDir: [h.star.x, h.star.y, h.star.z, 1],
        sunColor: [1, 1, 1, h.star.angularRadius],
        light: new Float32Array(16),
        viewport: [64, 64, 1 / 64, 1 / 64],
        time: [0, 0, 0, 1],
      },
      frameData,
    );
    const frameBuf = device.createBuffer({
      size: frameData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(frameBuf, 0, frameData);
    const outBuf = device.createBuffer({
      size: offsets.length * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: offsets.length * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: io,
        entries: [
          { binding: 0, resource: { buffer: frameBuf } },
          { binding: 1, resource: { buffer: inBuf } },
          { binding: 2, resource: { buffer: outBuf } },
        ],
      }),
    );
    pass.setBindGroup(1, h.resources.bindGroup);
    pass.dispatchWorkgroups(offsets.length);
    pass.end();
    encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, offsets.length * 4);
    device.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const got = Array.from(new Float32Array(readBuf.getMappedRange()));
    readBuf.unmap();
    const row = HF_TEXELS / 2;
    const want = offsets.map(
      (dS) => shadow[(row * HF_TEXELS + HF_TEXELS / 2 + dS / texel) * 4] ?? 0,
    );
    console.log(
      `[shadowAt] at ${offsets.join(', ')} m: got ${got.map((v) => v.toFixed(2)).join(', ')}; map ${want.map((v) => v.toFixed(2)).join(', ')}`,
    );
    got.forEach((v, i) => {
      expect(Math.abs(v - (want[i] as number)), `shadowAt at ${offsets[i]} m`).toBeLessThan(0.03);
    });
    // Both sides of the answer are exercised: some of these points are lit and some are not.
    expect(Math.min(...got)).toBeLessThan(0.05);
    expect(Math.max(...got)).toBeGreaterThan(0.95);

    // A receiver elevated above the 60 m ridge's shadow at dS = 20 m sees the star, while
    // ground/low points at the same (s, u) remain shadowed.
    const elevPoints = new Float32Array(3 * 4);
    for (const [idx, recH] of [0, 10, 100].entries()) {
      const p = cylinderCamRelPos(20, 0, recH, 1.7, h.ring.radiusM);
      elevPoints.set([p[0], p[1], p[2], 0], idx * 4);
    }
    const elevInBuf = device.createBuffer({
      size: elevPoints.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const elevOutBuf = device.createBuffer({
      size: 3 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const elevReadBuf = device.createBuffer({
      size: 3 * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    device.queue.writeBuffer(elevInBuf, 0, elevPoints);
    const enc2 = device.createCommandEncoder();
    const pass2 = enc2.beginComputePass();
    pass2.setPipeline(pipeline);
    pass2.setBindGroup(
      0,
      device.createBindGroup({
        layout: io,
        entries: [
          { binding: 0, resource: { buffer: frameBuf } },
          { binding: 1, resource: { buffer: elevInBuf } },
          { binding: 2, resource: { buffer: elevOutBuf } },
        ],
      }),
    );
    pass2.setBindGroup(1, h.resources.bindGroup);
    pass2.dispatchWorkgroups(3);
    pass2.end();
    enc2.copyBufferToBuffer(elevOutBuf, 0, elevReadBuf, 0, 3 * 4);
    device.queue.submit([enc2.finish()]);
    await elevReadBuf.mapAsync(GPUMapMode.READ);
    const elevGot = Array.from(new Float32Array(elevReadBuf.getMappedRange()));
    elevReadBuf.unmap();
    expect(elevGot[0], 'ground (0 m) at 20 m stays in 60 m ridge shadow').toBeLessThan(0.05);
    expect(elevGot[1], 'low height (10 m) at 20 m stays in 60 m ridge shadow').toBeLessThan(0.05);
    expect(elevGot[2], 'elevated height (100 m) clears 60 m ridge shadow').toBeGreaterThan(0.95);
    elevInBuf.destroy();
    elevOutBuf.destroy();
    elevReadBuf.destroy();
    inBuf.destroy();
    frameBuf.destroy();
    outBuf.destroy();
    readBuf.destroy();
  });

  it('snapshots terrain tile heights before same-frame queue.writeTexture evictions overwrite the layer', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const {
      gpu: { device },
    } = await getSharedGpu();
    const gpuErrors: string[] = [];
    activeGpuErrors = gpuErrors;
    const ring = debugRing();
    const e = (12 * Math.PI) / 180;
    const star: Star = { x: Math.cos(e), y: 0, z: Math.sin(e), visible: 1, angularRadius: 0.0047 };
    const part = new HeightfieldPart((_ctx, out) => Object.assign(out, star));
    const resources = ShadowResources.for(device);
    part.init(device, ring, resources);

    const tileTex = device.createTexture({
      size: { width: 67, height: 67, depthOrArrayLayers: 1 },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const ridgeData = new Float32Array(67 * 67);
    const flatData = new Float32Array(67 * 67);
    // Bake a 60 m ridge along s for all tiles mapped to layer 0.
    for (let y = 0; y < 67; y++) {
      for (let x = 0; x < 67; x++) {
        const sLocal = (x - 1) * 2; // level-1 tile (edge 128 m)
        const dist = Math.abs(sLocal - 96) / 32;
        ridgeData[y * 67 + x] = dist < 1 ? 30 * (1 + Math.cos(Math.PI * dist)) : 0;
      }
    }
    device.queue.writeTexture(
      { texture: tileTex, origin: { x: 0, y: 0, z: 0 } },
      ridgeData,
      { bytesPerRow: 67 * 4 },
      { width: 67, height: 67, depthOrArrayLayers: 1 },
    );

    const source: ShadowTerrainSource = {
      heightView: tileTex.createView({ dimension: '2d-array' }),
      generation: 1,
      layerOf: (tl) => (tl === hfTileLevel(0) ? 0 : -1),
    };
    part.setTerrainSource(source);

    const view = emptyViewState();
    view.ts0 = CAM_S / 64;
    view.s = 0;
    view.u = 0;
    view.h = 1.7;
    const ctx = {
      device,
      encoder: undefined as unknown as GPUCommandEncoder,
      view,
      ring,
      quality: 'low',
      timeS: 0,
      width: 64,
      height: 64,
    } as unknown as FrameContext;

    cleanups.push(() => {
      expect(gpuErrors, 'WebGPU errors').toEqual([]);
      part.destroy();
      tileTex.destroy();
      resources.destroy();
    });

    // Frame 0: HeightfieldPart runs at order 50 (#startJob blits layer 0), then BEFORE ctx.encoder
    // submits, TerrainPass (order 150/200) evicts layer 0 and overwrites it with flat terrain.
    const enc0 = device.createCommandEncoder();
    ctx.encoder = enc0;
    part.encode(ctx, resources);
    const builtLevel = part.stats.activeLevel;
    expect(builtLevel).toBeGreaterThanOrEqual(0);
    resources.flush();
    device.queue.writeTexture(
      { texture: tileTex, origin: { x: 0, y: 0, z: 0 } },
      flatData,
      { bytesPerRow: 67 * 4 },
      { width: 67, height: 67, depthOrArrayLayers: 1 },
    );
    device.queue.submit([enc0.finish()]);

    // Finish marching the remaining 7 slices of builtLevel using the snapshot in #newHeights.
    for (let i = 0; i < 16 && part.stats.updates < 1; i++) {
      const enc = device.createCommandEncoder();
      ctx.encoder = enc;
      part.encode(ctx, resources);
      resources.flush();
      device.queue.submit([enc.finish()]);
    }
    expect(part.stats.updates).toBe(1);

    const readBuf = device.createBuffer({
      size: HF_TEXELS * HF_TEXELS * 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const readEnc = device.createCommandEncoder();
    readEnc.copyTextureToBuffer(
      { texture: part.shadowTexture as GPUTexture, origin: { x: 0, y: 0, z: builtLevel } },
      { buffer: readBuf, bytesPerRow: HF_TEXELS * 8 },
      { width: HF_TEXELS, height: HF_TEXELS },
    );
    device.queue.submit([readEnc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const raw = new Uint16Array(readBuf.getMappedRange());
    // Sample behind the ridge crest at dS = 32 m within the [0..128] m tile.
    const dx = Math.round(32 / hfTexelM(builtLevel));
    const visShadowed = f16ToF32(raw[((HF_TEXELS / 2) * HF_TEXELS + HF_TEXELS / 2 + dx) * 4] ?? 0);
    readBuf.unmap();
    readBuf.destroy();
    expect(visShadowed, 'ridge shadow survives same-frame layer-0 eviction').toBeLessThan(0.15);
  });

  it('reports usingF16 matching adapter shader-f16 support and resets cleanly on destroy', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { gpu } = await getSharedGpu();
    const { device } = gpu;
    const gpuErrors: string[] = [];
    activeGpuErrors = gpuErrors;
    const ring = debugRing();
    const resources = ShadowResources.for(device);
    const part = new HeightfieldPart();
    cleanups.push(() => {
      part.destroy();
      resources.destroy();
    });
    expect(part.usingF16).toBe(false);
    expect(part.lastUsedF16).toBe(false);
    part.init(device, ring, resources);
    expect(part.usingF16).toBe(device.features.has('shader-f16'));
    expect(part.lastUsedF16).toBe(part.usingF16);
    await device.queue.onSubmittedWorkDone();
    expect(gpuErrors).toEqual([]);
    part.destroy();
    expect(part.usingF16).toBe(false);
    expect(part.lastUsedF16).toBe(false);
  });
});
