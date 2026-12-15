// Node unit & determinism tests for `SkyFlocksPass` (`?flags=sky-flocks`, order 238).
import {
  emptyViewState,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildSkyBirdMesh } from './mesh.ts';
import * as localPassModule from './pass.ts';
import createSkyFlocksPass, {
  buildSkyFlocksShaderWgsl,
  deviceHasShaderF16,
  flag,
  SKY_FLOCKS_HDR_CAP,
  SKY_FLOCKS_SHADER_F16_WGSL,
  SKY_FLOCKS_SHADER_WGSL,
  SkyFlocksPass,
} from './pass.ts';
import {
  createSkyFlocksPackScratch,
  isSkyFlockInOneillWindow,
  isSkyFlockPosInOneillWindow,
  packSkyFlocksInto,
  SKY_BIRD_INSTANCE_BYTES,
  SKY_BIRD_INSTANCE_FLOATS,
  SKY_BIRD_VERTEX_FLOATS,
  SKY_FLOCK_DEFAULT_DRAW_DIST_M,
  SKY_FLOCK_MAX_BIRDS,
  SKY_FLOCKS_FLAG,
  SKY_FLOCKS_PASS_ORDER,
  skyFlocksOneillBandPairCount,
  skyFlocksSkipReason,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-flocks',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice() {
  const draws: Array<{ indexCount: number; instanceCount: number }> = [];
  let beginPassCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport() {},
    setScissorRect() {},
    drawIndexed(indexCount: number, instanceCount: number) {
      draws.push({ indexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: () => false },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      beginPassCount++;
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    draws,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
  };
}

describe('SkyFlocksPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=sky-flocks at order 238 (between trees and groundcover)', () => {
    expect(flag).toBe(SKY_FLOCKS_FLAG);
    expect(SKY_FLOCKS_PASS_ORDER).toBe(PASS_ORDER.trees + 18);
    expect(SKY_FLOCKS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.trees);
    expect(SKY_FLOCKS_PASS_ORDER).toBeLessThan(PASS_ORDER.groundcover);

    const all = [{ id: 'sky-flocks', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'sky-flocks');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('sky-flocks');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sky-flocks')).toBe(false);
    expect(enabledPasses(all, new Set([SKY_FLOCKS_FLAG])).some((e) => e.id === 'sky-flocks')).toBe(
      true,
    );

    const pass = createSkyFlocksPass();
    expect(pass).toBeInstanceOf(SkyFlocksPass);
    expect(pass.order).toBe(SKY_FLOCKS_PASS_ORDER);
  });

  it('builds a sculpted SmoothMeshBuilder articulated bird within tight VRAM budget', () => {
    const mesh = buildSkyBirdMesh();
    const mesh2 = buildSkyBirdMesh();
    expect(mesh.vertices).toEqual(mesh2.vertices);
    expect(mesh.indices).toEqual(mesh2.indices);
    expect(mesh.indices.length % 3).toBe(0);
    const triCount = mesh.indices.length / 3;
    const vertCount = mesh.vertices.length / SKY_BIRD_VERTEX_FLOATS;
    expect(triCount).toBeGreaterThanOrEqual(120);
    expect(triCount).toBeLessThanOrEqual(600);
    expect(vertCount / triCount).toBeLessThan(1.2);

    const totalVram =
      mesh.vertices.byteLength +
      mesh.indices.byteLength +
      SKY_FLOCK_MAX_BIRDS * SKY_BIRD_INSTANCE_BYTES;
    expect(totalVram).toBeLessThan(32 * 1024);

    for (let i = 0; i < vertCount; i++) {
      const off = i * SKY_BIRD_VERTEX_FLOATS;
      expect(Number.isFinite(mesh.vertices[off])).toBe(true);
      expect(Number.isFinite(mesh.vertices[off + 1])).toBe(true);
      expect(Number.isFinite(mesh.vertices[off + 2])).toBe(true);
      expect(Number.isFinite(mesh.vertices[off + 3])).toBe(true);
      expect(Number.isFinite(mesh.vertices[off + 7])).toBe(true);
      expect(
        Math.hypot(
          mesh.vertices[off + 4] ?? 0,
          mesh.vertices[off + 5] ?? 0,
          mesh.vertices[off + 6] ?? 0,
        ),
      ).toBeCloseTo(1, 3);
    }

    let maxWingMask = 0;
    let minDot = 1;
    let minArea = Number.POSITIVE_INFINITY;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const i0 = mesh.indices[i] ?? 0;
      const i1 = mesh.indices[i + 1] ?? 0;
      const i2 = mesh.indices[i + 2] ?? 0;
      const o0 = i0 * SKY_BIRD_VERTEX_FLOATS;
      const o1 = i1 * SKY_BIRD_VERTEX_FLOATS;
      const o2 = i2 * SKY_BIRD_VERTEX_FLOATS;

      const ax = mesh.vertices[o0] ?? 0;
      const ay = mesh.vertices[o0 + 1] ?? 0;
      const az = mesh.vertices[o0 + 2] ?? 0;
      const bx = mesh.vertices[o1] ?? 0;
      const by = mesh.vertices[o1 + 1] ?? 0;
      const bz = mesh.vertices[o1 + 2] ?? 0;
      const cx = mesh.vertices[o2] ?? 0;
      const cy = mesh.vertices[o2 + 1] ?? 0;
      const cz = mesh.vertices[o2 + 2] ?? 0;

      maxWingMask = Math.max(
        maxWingMask,
        mesh.vertices[o0 + 3] ?? 0,
        mesh.vertices[o1 + 3] ?? 0,
        mesh.vertices[o2 + 3] ?? 0,
      );

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;
      const fnx = aby * acz - abz * acy;
      const fny = abz * acx - abx * acz;
      const fnz = abx * acy - aby * acx;
      const fLen = Math.hypot(fnx, fny, fnz);
      expect(fLen).toBeGreaterThan(1e-7);
      if (fLen * 0.5 < minArea) minArea = fLen * 0.5;
      for (const cornerOff of [o0, o1, o2]) {
        const nx = mesh.vertices[cornerOff + 4] ?? 0;
        const ny = mesh.vertices[cornerOff + 5] ?? 0;
        const nz = mesh.vertices[cornerOff + 6] ?? 0;
        const dot = (fnx * nx + fny * ny + fnz * nz) / fLen;
        if (dot < minDot) minDot = dot;
        expect(dot).toBeGreaterThan(0.5);
      }
    }
    console.log(
      `[sky-flocks] mesh: verts=${vertCount}, tris=${triCount}, v/t=${(vertCount / triCount).toFixed(3)}, meshBytes=${mesh.vertices.byteLength + mesh.indices.byteLength}, totalVram=${totalVram} (${(totalVram / 1024).toFixed(2)} KiB), minDot=${minDot.toFixed(4)}, minArea=${minArea.toExponential(3)}`,
    );
    expect(maxWingMask).toBeCloseTo(1.0, 2);
  });

  it('fast-skips night (sunVis <= 0.15), airless vacuum, and wrecked worlds, and packs wrap-safe O’Neill-safe flocks', () => {
    const ring = debugRing();
    expect(skyFlocksSkipReason(ring, 0.0)).toBe('night');
    expect(skyFlocksSkipReason(ring, 0.15)).toBe('night');
    expect(skyFlocksSkipReason(ring, 0.4)).toBe('none');

    const airless: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } };
    expect(skyFlocksSkipReason(airless, 1.0)).toBe('uninhabitable');

    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    expect(skyFlocksSkipReason(wrecked, 1.0)).toBe('uninhabitable');

    const sA = createSkyFlocksPackScratch();
    const sB = createSkyFlocksPackScratch();
    const camPreWrap: RingPos = { ts0: 0, s: 140, u: 0, h: 160 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 140, u: 0, h: 160 };

    const countA = packSkyFlocksInto(
      ring,
      camPreWrap,
      0.2,
      1.2,
      SKY_FLOCK_DEFAULT_DRAW_DIST_M,
      12.5,
      sA,
      () => 30.0,
    );
    const countB = packSkyFlocksInto(
      ring,
      camWrapped,
      0.2,
      1.2,
      SKY_FLOCK_DEFAULT_DRAW_DIST_M,
      12.5,
      sB,
      () => 30.0,
    );

    expect(countA).toBeGreaterThan(20);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * SKY_BIRD_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // O'Neill cylinder altitude ceiling holds for every packed bird.
    const cyl = cylinderRing();
    const sCyl = createSkyFlocksPackScratch();
    const cylCount = packSkyFlocksInto(
      cyl,
      { ts0: 0, s: 100, u: 0, h: 150 },
      0,
      1.2,
      2_000,
      4.0,
      sCyl,
      () => 25.0,
    );
    expect(cylCount).toBeGreaterThan(8);
    const maxCap = Math.min(700, cyl.radiusM * 0.42) + 0.01;
    for (let i = 0; i < cylCount; i++) {
      const birdH = sCyl.instances[i * SKY_BIRD_INSTANCE_FLOATS + 2] ?? 0;
      expect(birdH).toBeGreaterThanOrEqual(40);
      expect(birdH).toBeLessThanOrEqual(maxCap);
    }

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`)
    // normalizes to 3 land+window pairs and excludes glass window strips across full circumference.
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const oddCyl: RingSpec = { ...cyl, bands: 3 };
    const optionACyl: RingSpec = { ...cyl, bands: 1, generator: 'oneill-banded-v1' };
    expect(skyFlocksOneillBandPairCount(cyl)).toBe(3);
    expect(skyFlocksOneillBandPairCount(oddCyl)).toBe(3);
    expect(skyFlocksOneillBandPairCount(defaultedCyl)).toBe(3);
    expect(skyFlocksOneillBandPairCount(optionACyl)).toBe(0);
    expect(skyFlocksOneillBandPairCount(ring)).toBe(0);

    const winCenterS = (3 * cyl.circumferenceM) / 12;
    const landCenterS = cyl.circumferenceM / 12;
    expect(isSkyFlockInOneillWindow(defaultedCyl, winCenterS)).toBe(true);
    expect(isSkyFlockInOneillWindow(defaultedCyl, landCenterS)).toBe(false);
    const seamS = cyl.circumferenceM / 6;
    expect(isSkyFlockInOneillWindow(defaultedCyl, seamS - 10, 48)).toBe(true);
    expect(isSkyFlockInOneillWindow(defaultedCyl, seamS - 10, 0)).toBe(false);

    const winTile = Math.floor(winCenterS / TILE_BASE_M);
    const winRem = winCenterS - winTile * TILE_BASE_M;
    expect(
      isSkyFlockPosInOneillWindow(defaultedCyl, { ts0: winTile, s: winRem, u: 0, h: 120 }),
    ).toBe(true);
    expect(isSkyFlockPosInOneillWindow(optionACyl, { ts0: winTile, s: winRem, u: 0, h: 120 })).toBe(
      false,
    );

    let defaultedChecked = 0;
    for (let sPos = 0; sPos < defaultedCyl.circumferenceM; sPos += 2_048) {
      const c = packSkyFlocksInto(
        defaultedCyl,
        { ts0: 0, s: sPos, u: 0, h: 150 },
        0,
        Math.PI * 0.99,
        2_000,
        4.0,
        sCyl,
        () => 25.0,
      );
      for (let i = 0; i < c; i++) {
        const ds = sCyl.instances[i * SKY_BIRD_INSTANCE_FLOATS] ?? 0;
        const birdS = floorMod(sPos + ds, defaultedCyl.circumferenceM);
        expect(isSkyFlockInOneillWindow(defaultedCyl, birdS, 0)).toBe(false);
        defaultedChecked++;
      }
    }
    expect(defaultedChecked).toBeGreaterThan(20);
  });

  it('enforces WGSL invariants: f16/f32 parity, hue-preserving HDR cap, zero scale shrinking, zero pow()/derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = SKY_FLOCKS_SHADER_WGSL;
    const f16Wgsl = SKY_FLOCKS_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildSkyFlocksShaderWgsl(true));
    expect(SKY_FLOCKS_HDR_CAP).toBe(2.2);

    expect(f32Wgsl).toContain('alias sff16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sff16 = f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('override SF_ENABLE_DITHER: bool = true;');
      expect(code).not.toContain('@location(2) camRelPos');
      expect(code).not.toMatch(/spanM\s*\*\s*distFade/);
      expect(code).toContain('ignDither(in.clipPos.xy) > distFade');
      expect(code).toContain('motionScale');
      expect(code).toContain('const SF_HDR_CAP: f32 = 2.2;');
      expect(code).toContain('fn clampSkyFlockHdr(');
      expect(code).toContain('vec3<f32>(64.0)');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toMatch(/\bmeta\s*:/);
      const smoothsteps = code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      );
      for (const m of smoothsteps) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('coalesces 1 single draw into sharedColorPass without WebGPU global stubs, skips 0 draws at night, and meets CPU packing budget', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    const pass = new SkyFlocksPass();
    pass.setGroundSampler(() => 25.0);
    await pass.init(fake.device, ring);

    const view = emptyViewState();
    view.h = 160;
    view.fovRad = 1.2;

    const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
    const hifiCtx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10.0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1920,
      height: 1080,
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true },
      prepassRan: false,
    };

    // Night -> 0 draw calls, 0 beginRenderPass calls.
    pass.setDebugOverride({ sunVisible: 0.05 });
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');
    expect(fake.draws).toHaveLength(0);

    // Daylight -> 1 single coalesced instanced draw call.
    pass.setDebugOverride({ sunVisible: 0.9 });
    pass.encode(hifiCtx);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(fake.draws).toHaveLength(1);
    expect(fake.beginPassCount).toBe(0);

    const high: HifiFrameContext = {
      ...hifiCtx,
      frameSeq: 42,
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true, hasReadOnlyDepth: true },
    };
    const writes = vi.spyOn(fake.device.queue, 'writeBuffer');
    pass.prepass(high, sharedPassEncoder);
    expect(writes).toHaveBeenCalled();
    writes.mockClear();
    high.prepassRan = true;
    pass.encode(high);
    expect(writes).not.toHaveBeenCalled();
    expect(fake.draws).toHaveLength(3);
    expect(fake.draws[2]).toEqual(fake.draws[1]);
    expect(fake.beginPassCount).toBe(0);
    expect(pass.stats.lastCoalesced).toBe(true);
    writes.mockRestore();

    // A reused encoder alone does not prove this frame has matching bird depth.
    pass.prepass(high, sharedPassEncoder);
    high.frameSeq = 43;
    pass.encode(high);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(fake.beginPassCount).toBe(1);

    // Read-only depth sharedColorPass must NOT coalesce a depth-writing pass (falls back to standalone).
    const roPassEnd = vi.fn();
    pass.encode({
      ...hifiCtx,
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true, hasReadOnlyDepth: true },
      encoder: {
        beginRenderPass: vi.fn(() => ({
          ...fake.makePassEncoder(),
          end: roPassEnd,
        })),
      } as unknown as GPUCommandEncoder,
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(roPassEnd).toHaveBeenCalledTimes(1);

    // Standalone fallback applies 5-arg HiFi-TAA internalWidth/internalHeight viewport & scissor.
    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    let standaloneEnded = 0;
    const standaloneEncoder = {
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        setViewport(...args: number[]) {
          standaloneViewports.push(args);
        },
        setScissorRect(...args: number[]) {
          standaloneScissors.push(args);
        },
        drawIndexed() {},
        end() {
          standaloneEnded++;
        },
      }),
    } as unknown as GPUCommandEncoder;
    const standaloneCtx: HifiFrameContext = {
      ...hifiCtx,
      encoder: standaloneEncoder,
      sharedColorPass: undefined,
      targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
    };
    pass.encode(standaloneCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(standaloneEnded).toBe(1);
    expect(standaloneViewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(standaloneScissors).toEqual([[0, 0, 640, 360]]);

    // Missing frameUniforms or empty ctx fast-skips cleanly without throwing.
    pass.encode({ ...hifiCtx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('empty');
    pass.encode({} as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('empty');

    pass.destroy();

    // CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const scratch = createSkyFlocksPackScratch();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 180 };
    const bench = await measureBudget(() => {
      packSkyFlocksInto(ring, cam, 0.3, 1.2, SKY_FLOCK_DEFAULT_DRAW_DIST_M, 15.0, scratch);
    });
    console.log(
      `[sky-flocks] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('guards missing standalone render targets before GPU writes and falls back cleanly on async pipeline rejection', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    let syncPipelines = 0;
    const syncFallbackDevice = {
      ...fake.device,
      createRenderPipeline: () => {
        syncPipelines++;
        return {} as GPURenderPipeline;
      },
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline unavailable');
      },
    } as unknown as GPUDevice;

    const writeSpy = vi.spyOn(syncFallbackDevice.queue, 'writeBuffer');
    const pass = new SkyFlocksPass();
    pass.setGroundSampler(() => 25.0);
    pass.setDebugOverride({ sunVisible: 0.9 });
    await pass.init(syncFallbackDevice, ring);
    expect(syncPipelines).toBe(5); // forward + prepass (opaque and fading), equal colour
    writeSpy.mockClear();

    const view = emptyViewState();
    view.h = 160;
    view.fovRad = 1.2;

    const incompleteCtx: HifiFrameContext = {
      device: syncFallbackDevice,
      encoder: { beginRenderPass: undefined } as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10.0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1920,
      height: 1080,
    };

    pass.encode(incompleteCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('empty');
    expect(writeSpy).not.toHaveBeenCalled();

    // sharedColorPass with hasDepth=true but missing encoder must also guard safely.
    pass.encode({
      ...incompleteCtx,
      sharedColorPass: { encoder: undefined as unknown as GPURenderPassEncoder, hasDepth: true },
      prepassRan: false,
    } as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(writeSpy).not.toHaveBeenCalled();

    const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
    pass.encode({
      ...incompleteCtx,
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true },
      prepassRan: false,
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(writeSpy).toHaveBeenCalled();

    pass.destroy();
  });

  it('exposes options/f16 getters, resets f16 state on destroy, and clears standalone views when end() throws', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    const f16Device = {
      ...fake.device,
      features: new Set<string>(['shader-f16']),
    } as unknown as GPUDevice;

    expect(deviceHasShaderF16(f16Device)).toBe(true);
    expect(deviceHasShaderF16(fake.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const pass = createSkyFlocksPass({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: 1_800,
      groundSampler: () => 25.0,
    });
    expect(pass.enabled).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.drawDistanceM).toBe(1_800);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.setEnabled(true);
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunVisible: 0.9 });
    await pass.init(f16Device, ring);
    expect(pass.usingF16).toBe(true);

    const view = emptyViewState();
    view.h = 160;
    view.fovRad = 1.2;

    const throwingEncoder = {
      beginRenderPass: () => ({
        ...fake.makePassEncoder(),
        end: () => {
          throw new Error('simulated rp.end() error');
        },
      }),
    } as unknown as GPUCommandEncoder;

    const ctx: HifiFrameContext = {
      device: f16Device,
      encoder: throwingEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10.0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    expect(() => pass.encode(ctx)).toThrow('simulated rp.end() error');

    pass.encode({ ...ctx, encoder: fake.encoder });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastUsedF16).toBe(true);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const fake = makeFakeDevice();
    const uniformWrites: Float32Array[] = [];
    fake.device.createBuffer = ((desc: GPUBufferDescriptor) => ({
      size: desc.size,
      usage: desc.usage,
      destroy() {},
    })) as unknown as GPUDevice['createBuffer'];
    (
      fake.device.queue as unknown as {
        writeBuffer: (buf: { usage?: number }, off: number, data: ArrayBufferView) => void;
      }
    ).writeBuffer = (buf: { usage?: number }, _off: number, data: ArrayBufferView) => {
      if ((buf.usage ?? 0) & 0x40) {
        uniformWrites.push(
          new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        );
      }
    };
    const ringA: RingSpec = { ...debugRing(), seed: 101n };
    const ringB: RingSpec = {
      ...ringA,
      seed: 999991n,
      star: { ...ringA.star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const pass = new SkyFlocksPass({ groundSampler: () => 25.0 });
    pass.setDebugOverride({ sunVisible: 0.9 });
    await pass.init(fake.device, ringA);
    const view = { ...emptyViewState(), h: 160, fovRad: 1.2 };
    const mkCtx = (ring: RingSpec): HifiFrameContext => ({
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
    });

    pass.setSerenityGain(0, 0);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(uniformWrites.length).toBe(0);

    pass.setSerenityGain(1, 1);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.setRing(ringB);
    pass.encode(mkCtx(ringB));
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(uniformWrites.length).toBeGreaterThanOrEqual(2);
    const first = uniformWrites[0];
    const last = uniformWrites[uniformWrites.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    expect(
      Boolean(first && last && first.some((v, idx) => Math.abs(v - (last[idx] ?? v)) > 1e-4)),
    ).toBe(true);
    pass.destroy();
  });
});
