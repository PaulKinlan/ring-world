// Node unit & determinism tests for `SeaTrafficPass` (`?flags=sea-traffic`, order 286).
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
import { isOneillWindowStrip } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { buildSeaVesselMesh } from './mesh.ts';
import * as localPassModule from './pass.ts';
import createSeaTrafficPass, {
  buildSeaTrafficShaderWgsl,
  deviceHasShaderF16,
  flag,
  SEA_TRAFFIC_HDR_CAP,
  SEA_TRAFFIC_SHADER_F16_WGSL,
  SEA_TRAFFIC_SHADER_WGSL,
  SeaTrafficPass,
} from './pass.ts';
import {
  createSeaTrafficPackScratch,
  isSeaTrafficInOneillWindow,
  isSeaTrafficPosInOneillWindow,
  packSeaTrafficInto,
  SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
  SEA_TRAFFIC_FLAG,
  SEA_TRAFFIC_MAX_VESSELS,
  SEA_TRAFFIC_PASS_ORDER,
  SEA_VESSEL_INSTANCE_BYTES,
  SEA_VESSEL_INSTANCE_FLOATS,
  SEA_VESSEL_VERTEX_FLOATS,
  seaTrafficOneillBandPairCount,
  seaTrafficSkipReason,
} from './placement.ts';

function bandedCylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-sea',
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

describe('SeaTrafficPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=sea-traffic at order 286 (after water, before atmosphere)', () => {
    expect(flag).toBe(SEA_TRAFFIC_FLAG);
    expect(SEA_TRAFFIC_PASS_ORDER).toBe(PASS_ORDER.water + 6);
    expect(SEA_TRAFFIC_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(SEA_TRAFFIC_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const all = [{ id: 'sea-traffic', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'sea-traffic');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('sea-traffic');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sea-traffic')).toBe(false);
    expect(
      enabledPasses(all, new Set([SEA_TRAFFIC_FLAG])).some((e) => e.id === 'sea-traffic'),
    ).toBe(true);

    const pass = createSeaTrafficPass();
    expect(pass).toBeInstanceOf(SeaTrafficPass);
    expect(pass.order).toBe(SEA_TRAFFIC_PASS_ORDER);
  });

  it('builds a sculpted SmoothMeshBuilder sailboat + curved sails + Kelvin wake + lantern dome within tight VRAM', () => {
    const mesh = buildSeaVesselMesh();
    const mesh2 = buildSeaVesselMesh();
    expect(mesh.vertices).toEqual(mesh2.vertices);
    expect(mesh.indices).toEqual(mesh2.indices);
    expect(mesh.indices.length % 3).toBe(0);
    const triCount = mesh.indices.length / 3;
    const vertCount = mesh.vertices.length / SEA_VESSEL_VERTEX_FLOATS;
    expect(triCount).toBeGreaterThan(200);
    expect(triCount).toBeLessThanOrEqual(800);
    expect(vertCount / triCount).toBeLessThan(1.2);

    const totalVram =
      mesh.vertices.byteLength +
      mesh.indices.byteLength +
      SEA_TRAFFIC_MAX_VESSELS * SEA_VESSEL_INSTANCE_BYTES;
    expect(totalVram).toBeLessThan(32 * 1024);

    let hasHull = false;
    let hasSail = false;
    let hasWake = false;
    let hasLantern = false;
    let minDot = 1;
    let minArea = Number.POSITIVE_INFINITY;

    for (let i = 0; i < vertCount; i++) {
      const o = i * SEA_VESSEL_VERTEX_FLOATS;
      expect(Number.isFinite(mesh.vertices[o])).toBe(true);
      expect(Number.isFinite(mesh.vertices[o + 1])).toBe(true);
      expect(Number.isFinite(mesh.vertices[o + 2])).toBe(true);
      expect(Number.isFinite(mesh.vertices[o + 3])).toBe(true);
      expect(Number.isFinite(mesh.vertices[o + 7])).toBe(true);
      expect(
        Math.hypot(mesh.vertices[o + 4] ?? 0, mesh.vertices[o + 5] ?? 0, mesh.vertices[o + 6] ?? 0),
      ).toBeCloseTo(1, 3);
    }

    for (let i = 0; i < mesh.indices.length; i += 3) {
      const i0 = mesh.indices[i] ?? 0;
      const i1 = mesh.indices[i + 1] ?? 0;
      const i2 = mesh.indices[i + 2] ?? 0;
      const o0 = i0 * SEA_VESSEL_VERTEX_FLOATS;
      const o1 = i1 * SEA_VESSEL_VERTEX_FLOATS;
      const o2 = i2 * SEA_VESSEL_VERTEX_FLOATS;

      const ax = mesh.vertices[o0] ?? 0;
      const ay = mesh.vertices[o0 + 1] ?? 0;
      const az = mesh.vertices[o0 + 2] ?? 0;
      const bx = mesh.vertices[o1] ?? 0;
      const by = mesh.vertices[o1 + 1] ?? 0;
      const bz = mesh.vertices[o1 + 2] ?? 0;
      const cx = mesh.vertices[o2] ?? 0;
      const cy = mesh.vertices[o2 + 1] ?? 0;
      const cz = mesh.vertices[o2 + 2] ?? 0;

      const mat = mesh.vertices[o0 + 3] ?? 0;
      if (mat < 0.2) hasHull = true;
      else if (mat > 0.3 && mat < 0.6) hasSail = true;
      else if (mat > 0.65 && mat < 0.85) hasWake = true;
      else if (mat > 0.85) hasLantern = true;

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
      expect(fLen).toBeGreaterThan(1e-6);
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
      `[sea-traffic] mesh: verts=${vertCount}, tris=${triCount}, v/t=${(vertCount / triCount).toFixed(3)}, meshBytes=${mesh.vertices.byteLength + mesh.indices.byteLength}, totalVram=${totalVram} (${(totalVram / 1024).toFixed(2)} KiB), minDot=${minDot.toFixed(4)}, minArea=${minArea.toExponential(3)}`,
    );

    expect(hasHull).toBe(true);
    expect(hasSail).toBe(true);
    expect(hasWake).toBe(true);
    expect(hasLantern).toBe(true);
  });

  it('fast-skips dry/airless/wrecked worlds, packs only open water (< -1.2 m) wrap-safely, and excludes O’Neill Option B window strips', () => {
    const ring = debugRing();
    expect(seaTrafficSkipReason(ring)).toBe('none');
    expect(seaTrafficSkipReason({ ...ring, oceanFraction: 0.01 })).toBe('uninhabitable');
    expect(
      seaTrafficSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } }),
    ).toBe('uninhabitable');
    expect(seaTrafficSkipReason({ ...ring, condition: 'wrecked' })).toBe('uninhabitable');

    const sA = createSeaTrafficPackScratch();
    const sB = createSeaTrafficPackScratch();
    const openSea = () => -18.0;

    // Never spawns on dry land (> -1.2 m).
    const landCount = packSeaTrafficInto(
      ring,
      { ts0: 0, s: 120, u: 0, h: 40 },
      0,
      1.2,
      4_000,
      5.0,
      sA,
      () => 12.0,
    );
    expect(landCount).toBe(0);

    // Deterministic wrap-safe across s = 0 / C.
    const camPreWrap: RingPos = { ts0: 0, s: 140, u: 0, h: 45 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 140, u: 0, h: 45 };

    const countA = packSeaTrafficInto(
      ring,
      camPreWrap,
      0.2,
      1.2,
      SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
      18.0,
      sA,
      openSea,
    );
    const countB = packSeaTrafficInto(
      ring,
      camWrapped,
      0.2,
      1.2,
      SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
      18.0,
      sB,
      openSea,
    );

    expect(countA).toBeGreaterThan(5);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * SEA_VESSEL_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // O'Neill Option B (`bands: 6`) strictly excludes window strips across full circumference.
    const cyl = bandedCylinderRing();
    const sCyl = createSeaTrafficPackScratch();
    let totalChecked = 0;
    for (let sPos = 0; sPos < cyl.circumferenceM; sPos += 2_048) {
      const c = packSeaTrafficInto(
        cyl,
        { ts0: 0, s: sPos, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        4_000,
        6.0,
        sCyl,
        openSea,
      );
      for (let i = 0; i < c; i++) {
        const ds = sCyl.instances[i * SEA_VESSEL_INSTANCE_FLOATS] ?? 0;
        const vesselS = floorMod(sPos + ds, cyl.circumferenceM);
        expect(isOneillWindowStrip(cyl, vesselS / cyl.circumferenceM)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(10);

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`)
    // normalizes to 3 land+window pairs and excludes glass window strips + seam margin cleanly.
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const oddCyl: RingSpec = { ...cyl, bands: 3 };
    const optionACyl: RingSpec = { ...cyl, bands: 1, generator: 'oneill-banded-v1' };
    expect(seaTrafficOneillBandPairCount(cyl)).toBe(3);
    expect(seaTrafficOneillBandPairCount(oddCyl)).toBe(3);
    expect(seaTrafficOneillBandPairCount(defaultedCyl)).toBe(3);
    expect(seaTrafficOneillBandPairCount(optionACyl)).toBe(0);
    expect(seaTrafficOneillBandPairCount(ring)).toBe(0);

    const winCenterS = (3 * cyl.circumferenceM) / 12;
    const landCenterS = cyl.circumferenceM / 12;
    expect(isSeaTrafficInOneillWindow(defaultedCyl, winCenterS)).toBe(true);
    expect(isSeaTrafficInOneillWindow(defaultedCyl, landCenterS)).toBe(false);
    // Seam margin: 10 m inside land side of seam (sNorm = 1/6) is excluded when marginM = 55.
    const seamS = cyl.circumferenceM / 6;
    expect(isSeaTrafficInOneillWindow(defaultedCyl, seamS - 10, 55)).toBe(true);
    expect(isSeaTrafficInOneillWindow(defaultedCyl, seamS - 10, 0)).toBe(false);

    // Multi-tile RingPos helper resolves `absS(pos)` across `ts0 * TILE_BASE_M + s`.
    const winTile = Math.floor(winCenterS / TILE_BASE_M);
    const winRem = winCenterS - winTile * TILE_BASE_M;
    expect(
      isSeaTrafficPosInOneillWindow(defaultedCyl, { ts0: winTile, s: winRem, u: 0, h: 0 }),
    ).toBe(true);
    expect(isSeaTrafficPosInOneillWindow(optionACyl, { ts0: winTile, s: winRem, u: 0, h: 0 })).toBe(
      false,
    );

    let defaultedChecked = 0;
    for (let sPos = 0; sPos < defaultedCyl.circumferenceM; sPos += 2_048) {
      const c = packSeaTrafficInto(
        defaultedCyl,
        { ts0: 0, s: sPos, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        4_000,
        6.0,
        sCyl,
        openSea,
      );
      for (let i = 0; i < c; i++) {
        const ds = sCyl.instances[i * SEA_VESSEL_INSTANCE_FLOATS] ?? 0;
        const vesselS = floorMod(sPos + ds, defaultedCyl.circumferenceM);
        expect(isSeaTrafficInOneillWindow(defaultedCyl, vesselS, 0)).toBe(false);
        defaultedChecked++;
      }
    }
    expect(defaultedChecked).toBeGreaterThan(10);
  });

  it('spawns vessels with default syntheticHeightRaw groundSampler in real ocean basins and rejects NaN cardinal samples (#2707)', () => {
    const ring = debugRing();
    const scratch = createSeaTrafficPackScratch();

    // Locate an actual syntheticHeightRaw bathymetric ocean basin (< -20 m) on the ring.
    let oceanCam: RingPos | null = null;
    for (let u = -120_000; u <= 120_000 && !oceanCam; u += 12_000) {
      for (let ts0 = 0; ts0 < 4096 && !oceanCam; ts0 += 64) {
        if (syntheticHeightRaw(ring, ts0, 0, u) < -20) {
          oceanCam = { ts0, s: 0, u, h: 45 };
        }
      }
    }
    expect(oceanCam).not.toBeNull();

    // Omitting groundSampler uses default syntheticHeightRaw (must spawn > 0 vessels, never clamped to >= 0).
    const defaultCount = packSeaTrafficInto(
      ring,
      oceanCam as RingPos,
      0,
      Math.PI * 0.9,
      SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
      12.0,
      scratch,
    );
    expect(defaultCount).toBeGreaterThan(0);

    // Rejects cells when any cardinal sample returns NaN (`!(h < -0.5)`).
    let calls = 0;
    const nanCardinalSampler = () => {
      calls++;
      // Center check returns deep water (-15 m); every subsequent cardinal sample returns NaN.
      return calls % 2 === 1 ? -15.0 : Number.NaN;
    };
    const nanCount = packSeaTrafficInto(
      ring,
      oceanCam as RingPos,
      0,
      Math.PI * 0.9,
      SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
      12.0,
      scratch,
      nanCardinalSampler,
    );
    expect(nanCount).toBe(0);
  });

  it('enforces WGSL invariants: f16/f32 parity, hue-preserving HDR cap, zero scale shrinking, zero pow()/derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = SEA_TRAFFIC_SHADER_WGSL;
    const f16Wgsl = SEA_TRAFFIC_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildSeaTrafficShaderWgsl(true));
    expect(SEA_TRAFFIC_HDR_CAP).toBe(2.6);

    expect(f32Wgsl).toContain('alias stf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias stf16 = f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).not.toMatch(/scaleM\s*\*\s*distFade/);
      expect(code).toContain('ignDither(in.clipPos.xy) > coverage');
      expect(code).toContain('motionScale');
      expect(code).toContain('const ST_HDR_CAP: f32 = 2.6;');
      expect(code).toContain('fn clampSeaTrafficHdr(');
      expect(code).toContain('clamp(albedo, vec3<f32>(0.0), vec3<f32>(64.0))');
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

  it('coalesces 1 single draw into sharedColorPass without WebGPU global stubs, skips 0 draws on dry rings, and meets CPU packing budget', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    const pass = new SeaTrafficPass();
    pass.setGroundSampler(() => -16.0);
    await pass.init(fake.device, ring);

    const view = emptyViewState();
    view.h = 45;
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

    // Dry world -> 0 draw calls.
    pass.setRing({ ...ring, oceanFraction: 0.0 });
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('uninhabitable');
    expect(fake.draws).toHaveLength(0);

    // Ocean world -> 1 single coalesced instanced draw call.
    pass.setRing(ring);
    pass.encode(hifiCtx);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(5);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(fake.draws).toHaveLength(1);
    expect(fake.beginPassCount).toBe(0);

    pass.destroy();

    // CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const scratch = createSeaTrafficPackScratch();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 65 };
    const bench = await measureBudget(() => {
      packSeaTrafficInto(ring, cam, 0.3, 1.2, SEA_TRAFFIC_DEFAULT_DRAW_DIST_M, 15.0, scratch);
    });
    console.log(
      `[sea-traffic] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('guards null/partial ctx and missing beginRenderPass before writeBuffer, and applies 5-arg viewports on coalesced and standalone paths', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    const writeSpy = vi.fn();
    (fake.device.queue as unknown as { writeBuffer: typeof writeSpy }).writeBuffer = writeSpy;
    const pass = new SeaTrafficPass();
    pass.setGroundSampler(() => -16.0);
    await pass.init(fake.device, ring);
    writeSpy.mockClear();

    // Null/incomplete FrameContext exits cleanly without touching ctx.width / ctx.view.ts0.
    pass.encode({} as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('empty');
    expect(writeSpy).not.toHaveBeenCalled();

    const view = emptyViewState();
    view.h = 45;
    view.fovRad = 1.2;

    // Coalesced with partial dynres targets (internalWidth=960, internalHeight=0 -> 960x1080).
    const sharedViewport = vi.fn();
    const sharedScissor = vi.fn();
    const sharedEnc = {
      ...fake.makePassEncoder(),
      setViewport: sharedViewport,
      setScissorRect: sharedScissor,
    } as unknown as GPURenderPassEncoder;
    const validCtx: HifiFrameContext = {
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
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
      prepassRan: false,
      targets: {
        internalWidth: 960,
        internalHeight: 0,
      } as unknown as HifiFrameContext['targets'],
    };
    pass.encode(validCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(sharedViewport).toHaveBeenCalledWith(0, 0, 960, 1080, 0, 1);
    expect(sharedScissor).toHaveBeenCalledWith(0, 0, 960, 1080);

    // Standalone (e.g., hasReadOnlyDepth: true cannot coalesce) ALSO applies 5-arg viewport.
    const stViewport = vi.fn();
    const stScissor = vi.fn();
    const stDrawIndexed = vi.fn();
    const stEnd = vi.fn();
    pass.encode({
      ...validCtx,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
      encoder: {
        beginRenderPass: vi.fn(() => ({
          ...fake.makePassEncoder(),
          setViewport: stViewport,
          setScissorRect: stScissor,
          drawIndexed: stDrawIndexed,
          end: stEnd,
        })),
      } as unknown as GPUCommandEncoder,
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(stViewport).toHaveBeenCalledWith(0, 0, 960, 1080, 0, 1);
    expect(stScissor).toHaveBeenCalledWith(0, 0, 960, 1080);
    expect(stDrawIndexed).toHaveBeenCalledTimes(1);
    expect(stEnd).toHaveBeenCalledTimes(1);

    // Missing beginRenderPass on non-coalesced path skips before writeBuffer.
    writeSpy.mockClear();
    pass.encode({
      ...validCtx,
      sharedColorPass: undefined,
      encoder: {} as unknown as GPUCommandEncoder,
    } as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('empty');
    expect(writeSpy).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('exposes options/f16 getters, falls back on async pipeline error, resets f16 on destroy, and cleans views when end() throws', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    let syncCreated = 0;
    const f16Device = {
      ...fake.device,
      features: new Set<string>(['shader-f16']),
      createRenderPipeline: () => {
        syncCreated++;
        return {} as GPURenderPipeline;
      },
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline unavailable');
      },
    } as unknown as GPUDevice;

    expect(deviceHasShaderF16(f16Device)).toBe(true);
    expect(deviceHasShaderF16(fake.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const pass = createSeaTrafficPass({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: 3_200,
      groundSampler: () => -16.0,
    });
    expect(pass.enabled).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.drawDistanceM).toBe(3_200);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.setEnabled(true);
    pass.setReducedMotion(false);
    await pass.init(f16Device, ring);
    expect(syncCreated).toBe(1);
    expect(pass.usingF16).toBe(true);

    const view = emptyViewState();
    view.h = 45;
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

    // Clean encode succeeds and commits lastUsedF16 = true.
    pass.encode({ ...ctx, encoder: fake.encoder });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastUsedF16).toBe(true);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });
});
