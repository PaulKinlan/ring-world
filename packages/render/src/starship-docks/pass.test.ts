// Node unit, geometry, ocean-exclusion, determinism, lifecycle & budget tests for
// `StarshipDocksPass` (`?flags=starship-docks`, order 232).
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
import { buildStarshipDockMesh } from './mesh.ts';
import * as localPassModule from './pass.ts';
import defaultCreateStarshipDocksPass, {
  buildStarshipDocksShaderWgsl,
  createStarshipDocksPass,
  flag,
  STARSHIP_DOCKS_HDR_CAP,
  STARSHIP_DOCKS_SHADER_F16_WGSL,
  STARSHIP_DOCKS_SHADER_WGSL,
  StarshipDocksPass,
} from './pass.ts';
import {
  createStarshipDocksPackScratch,
  isStarshipDockPosInOneillWindow,
  packStarshipDocksInto,
  STARSHIP_DOCK_INSTANCE_BYTES,
  STARSHIP_DOCK_INSTANCE_FLOATS,
  STARSHIP_DOCK_VERTEX_FLOATS,
  STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  STARSHIP_DOCKS_FLAG,
  STARSHIP_DOCKS_MAX_DOCKS,
  STARSHIP_DOCKS_PASS_ORDER,
  type StarshipDocksPackResult,
  starshipDocksOneillBandPairCount,
  starshipDocksSkipReason,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-docks',
    seed: 0x444f434b504144n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice(opts?: { hasF16?: boolean; throwOnBufferIndex?: number }) {
  const draws: Array<{ indexCount: number; instanceCount: number }> = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const shaderCodes: string[] = [];
  let beginPassCount = 0;
  let createdBuffers = 0;
  let destroyedBuffers = 0;

  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
      viewports.push([x, y, w, h, minD, maxD]);
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      scissors.push([x, y, w, h]);
    },
    drawIndexed(indexCount: number, instanceCount: number) {
      draws.push({ indexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: (f: string) => Boolean(opts?.hasF16 && f === 'shader-f16') },
    createShaderModule: (desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => {
      createdBuffers++;
      if (opts?.throwOnBufferIndex !== undefined && createdBuffers === opts.throwOnBufferIndex) {
        throw new Error('mock OOM createBuffer');
      }
      return {
        size: desc.size,
        destroy() {
          destroyedBuffers++;
        },
      };
    },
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
    viewports,
    scissors,
    shaderCodes,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
    get createdBuffers() {
      return createdBuffers;
    },
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('StarshipDocksPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=starship-docks at order 232 (between models and hero-landmarks)', () => {
    expect(flag).toBe(STARSHIP_DOCKS_FLAG);
    expect(STARSHIP_DOCKS_PASS_ORDER).toBe(PASS_ORDER.trees + 12);
    expect(STARSHIP_DOCKS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.trees + 10);
    expect(STARSHIP_DOCKS_PASS_ORDER).toBeLessThan(PASS_ORDER.groundcover);

    const all = [{ id: 'starship-docks', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'starship-docks');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('starship-docks');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'starship-docks')).toBe(false);
    expect(
      enabledPasses(all, new Set([STARSHIP_DOCKS_FLAG])).some((e) => e.id === 'starship-docks'),
    ).toBe(true);

    const pass = createStarshipDocksPass();
    expect(pass).toBeInstanceOf(StarshipDocksPass);
    expect(pass.order).toBe(STARSHIP_DOCKS_PASS_ORDER);
  });

  it('builds a valid sculpted SmoothMeshBuilder landing pad with skirt, pylons, inlays & 4 holographic toroidal rings within VRAM budget', () => {
    const mesh = buildStarshipDockMesh();
    const mesh2 = buildStarshipDockMesh();
    expect(mesh.vertices).toEqual(mesh2.vertices);
    expect(mesh.indices).toEqual(mesh2.indices);
    expect(mesh.indices.length % 3).toBe(0);
    const triCount = mesh.indices.length / 3;
    const vertCount = mesh.vertices.length / STARSHIP_DOCK_VERTEX_FLOATS;
    expect(triCount).toBeGreaterThanOrEqual(400);
    expect(triCount).toBeLessThanOrEqual(1_600);
    expect(vertCount / triCount).toBeLessThan(1.2);

    const totalVram =
      mesh.vertices.byteLength +
      mesh.indices.byteLength +
      STARSHIP_DOCKS_MAX_DOCKS * STARSHIP_DOCK_INSTANCE_BYTES;
    expect(totalVram).toBeLessThan(64 * 1024);

    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let hasDeckInlay = false;
    let hasPylonBeacons = false;
    let hasHoloFunnel = false;
    let minDot = 1;
    let minArea = Number.POSITIVE_INFINITY;

    for (let i = 0; i < vertCount; i++) {
      const off = i * STARSHIP_DOCK_VERTEX_FLOATS;
      const vx = mesh.vertices[off] ?? 0;
      const vy = mesh.vertices[off + 1] ?? 0;
      const vz = mesh.vertices[off + 2] ?? 0;
      const zone = mesh.vertices[off + 3] ?? 0;
      const nx = mesh.vertices[off + 4] ?? 0;
      const ny = mesh.vertices[off + 5] ?? 0;
      const nz = mesh.vertices[off + 6] ?? 0;
      const band = mesh.vertices[off + 7] ?? 0;
      expect(Number.isFinite(vx)).toBe(true);
      expect(Number.isFinite(vy)).toBe(true);
      expect(Number.isFinite(vz)).toBe(true);
      expect(Number.isFinite(zone)).toBe(true);
      expect(Number.isFinite(band)).toBe(true);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
      if (Math.abs(band - 0.35) < 0.02) hasDeckInlay = true;
      if (Math.abs(band - 0.55) < 0.02) hasPylonBeacons = true;
      if (zone >= 0.5 && band > 0.85) hasHoloFunnel = true;
    }

    for (let i = 0; i < mesh.indices.length; i += 3) {
      const i0 = mesh.indices[i] ?? 0;
      const i1 = mesh.indices[i + 1] ?? 0;
      const i2 = mesh.indices[i + 2] ?? 0;
      const o0 = i0 * STARSHIP_DOCK_VERTEX_FLOATS;
      const o1 = i1 * STARSHIP_DOCK_VERTEX_FLOATS;
      const o2 = i2 * STARSHIP_DOCK_VERTEX_FLOATS;

      const ax = mesh.vertices[o0] ?? 0;
      const ay = mesh.vertices[o0 + 1] ?? 0;
      const az = mesh.vertices[o0 + 2] ?? 0;
      const bx = mesh.vertices[o1] ?? 0;
      const by = mesh.vertices[o1 + 1] ?? 0;
      const bz = mesh.vertices[o1 + 2] ?? 0;
      const cx = mesh.vertices[o2] ?? 0;
      const cy = mesh.vertices[o2 + 1] ?? 0;
      const cz = mesh.vertices[o2 + 2] ?? 0;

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
      `[starship-docks] mesh: verts=${vertCount}, tris=${triCount}, v/t=${(vertCount / triCount).toFixed(3)}, meshBytes=${mesh.vertices.byteLength + mesh.indices.byteLength}, totalVram=${totalVram} (${(totalVram / 1024).toFixed(2)} KiB), minDot=${minDot.toFixed(4)}, minArea=${minArea.toExponential(3)}`,
    );

    expect(minZ).toBeLessThanOrEqual(-0.44);
    expect(maxZ).toBeGreaterThan(2.6);
    expect(hasDeckInlay).toBe(true);
    expect(hasPylonBeacons).toBe(true);
    expect(hasHoloFunnel).toBe(true);
  });

  it('rejects ocean basins via syntheticHeightRaw, fast-skips underground/wrecked, wraps cleanly across s=0, and excludes O’Neill Option B windows', () => {
    const ring = debugRing();
    expect(starshipDocksSkipReason(ring, 50, 20)).toBe('none');
    expect(starshipDocksSkipReason(ring, 2, 20)).toBe('underground');
    expect(starshipDocksSkipReason(null, 50, 20)).toBe('uninhabitable');
    expect(starshipDocksSkipReason({ ...ring, condition: 'wrecked' }, 50, 20)).toBe(
      'uninhabitable',
    );

    const scratch = createStarshipDocksPackScratch();
    // Strictly ocean-only sampler -> 0 docks placed!
    expect(
      packStarshipDocksInto(
        ring,
        { ts0: 0, s: 120, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        2_600,
        scratch,
        () => -3.5,
      ),
    ).toBe(0);

    // Narrow 12 m ridge surrounded by ocean (-2.0): every dock has radius >= 14 m so
    // perimeter corner samples (hN / hS) always hit submerged water (-2.0 < -0.5) -> 0 docks.
    expect(
      packStarshipDocksInto(
        ring,
        { ts0: 0, s: 120, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        2_600,
        scratch,
        (_r, _ts0, _s, u) => (Math.abs(floorMod(u, 60) - 30) < 6 ? 5.0 : -2.0),
      ),
    ).toBe(0);

    // Sheer cliff (0.8 slope -> relief 1.6 * radiusM > 0.55 * radiusM) -> rejected.
    expect(
      packStarshipDocksInto(
        ring,
        { ts0: 0, s: 120, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        2_600,
        scratch,
        (_r, _ts0, _s, u) => 500.0 + u * 0.8,
      ),
    ).toBe(0);

    // Real default syntheticHeightRaw places dry coastal/highland docks strictly above sea level.
    const defaultCount = packStarshipDocksInto(
      ring,
      { ts0: 14, s: 22, u: 42, h: 220 },
      0.35,
      Math.PI * 0.99,
      2_600,
      scratch,
    );
    expect(defaultCount).toBeGreaterThanOrEqual(1);
    const camDefAbsS = floorMod(14 * TILE_BASE_M + 22, ring.circumferenceM);
    for (let i = 0; i < defaultCount; i++) {
      const o = i * STARSHIP_DOCK_INSTANCE_FLOATS;
      const ds = scratch.instances[o] ?? 0;
      const du = scratch.instances[o + 1] ?? 0;
      const dockAbsS = floorMod(camDefAbsS + ds, ring.circumferenceM);
      const dTs0 = Math.floor(dockAbsS / TILE_BASE_M);
      const dS = dockAbsS - dTs0 * TILE_BASE_M;
      const rawH = syntheticHeightRaw(ring, dTs0, dS, 42 + du);
      expect(rawH).toBeGreaterThanOrEqual(1.2);
    }

    // Wrap-safety across s = 0 / C seam.
    const sA = createStarshipDocksPackScratch();
    const sB = createStarshipDocksPackScratch();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const cA = packStarshipDocksInto(
      ring,
      { ts0: 0, s: 140, u: 0, h: 90 },
      0.2,
      1.2,
      STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
      sA,
      () => 28.0,
    );
    const cB = packStarshipDocksInto(
      ring,
      { ts0: tilesAround, s: 140, u: 0, h: 90 },
      0.2,
      1.2,
      STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
      sB,
      () => 28.0,
    );
    expect(cA).toBeGreaterThanOrEqual(3);
    expect(cB).toBe(cA);
    for (let i = 0; i < cA * STARSHIP_DOCK_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // Non-finite camera inputs fail safely to 0.
    expect(
      packStarshipDocksInto(ring, { ts0: 0, s: Number.NaN, u: 0, h: 80 }, 0, 1.2, 2600, sA),
    ).toBe(0);

    // O'Neill Option B cylinder: strictly excludes window strips + pad margin!
    const cyl = cylinderRing();
    const sCyl = createStarshipDocksPackScratch();
    const camCyl: RingPos = { ts0: 10, s: 40, u: 0, h: 90 };
    const cylCount = packStarshipDocksInto(cyl, camCyl, 0, Math.PI * 0.99, 2_600, sCyl, () => 24.0);
    expect(cylCount).toBeGreaterThanOrEqual(2);
    const camCylAbsS = floorMod(camCyl.ts0 * TILE_BASE_M + camCyl.s, cyl.circumferenceM);
    for (let i = 0; i < cylCount; i++) {
      const o = i * STARSHIP_DOCK_INSTANCE_FLOATS;
      const ds = sCyl.instances[o] ?? 0;
      const radiusM = sCyl.instances[o + 3] ?? 14;
      const dockAbsS = floorMod(camCylAbsS + ds, cyl.circumferenceM);
      expect(isOneillWindowStrip(cyl, dockAbsS / cyl.circumferenceM)).toBe(false);
      expect(
        isOneillWindowStrip(
          cyl,
          floorMod(dockAbsS - radiusM, cyl.circumferenceM) / cyl.circumferenceM,
        ),
      ).toBe(false);
      expect(
        isOneillWindowStrip(
          cyl,
          floorMod(dockAbsS + radiusM, cyl.circumferenceM) / cyl.circumferenceM,
        ),
      ).toBe(false);
    }
  });

  it('enforces WGSL invariants: f16/f32 parity, zero scale shrinking, zero pow/derivatives/barriers, reducedMotion freeze', () => {
    const f32Wgsl = STARSHIP_DOCKS_SHADER_WGSL;
    const f16Wgsl = buildStarshipDocksShaderWgsl(true);

    expect(f32Wgsl).toContain('alias sd_f16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sd_f16 = f16;');
    expect(f32Wgsl).not.toMatch(/radiusM\s*\*\s*distFade/);
    expect(f32Wgsl).toContain('sdIgnDither(in.clipPos.xy) > distFade');
    expect(f32Wgsl).toContain('motionScale');

    const bodyStart = f32Wgsl.indexOf('fn sdIgnDither');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
  });

  it('handles #initToken preemption, catch buffer cleanup, safe coalescing, underground skip & CPU packing budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const ring = debugRing();

      // 1. OOM cleans up partially created buffers.
      const oomFake = makeFakeDevice({ throwOnBufferIndex: 3 });
      const oomPass = new StarshipDocksPass();
      await expect(oomPass.init(oomFake.device, ring)).rejects.toThrow('mock OOM');
      expect(oomFake.destroyedBuffers).toBe(2);

      // 2. #initToken preemption aborts cleanly before creating buffers.
      let resolvePipe!: (p: GPURenderPipeline) => void;
      const slowFake = makeFakeDevice();
      (
        slowFake.device as unknown as {
          createRenderPipelineAsync: () => Promise<GPURenderPipeline>;
        }
      ).createRenderPipelineAsync = () =>
        new Promise((r) => {
          resolvePipe = r;
        });
      const preemptPass = new StarshipDocksPass();
      const initPromise = preemptPass.init(slowFake.device, ring);
      preemptPass.destroy();
      resolvePipe({} as GPURenderPipeline);
      await initPromise;
      expect(slowFake.createdBuffers).toBe(0);

      // 3. Coalescing, read-only fallback, underground skip & idempotent destroy.
      const fake = makeFakeDevice({ hasF16: true });
      const pass = new StarshipDocksPass();
      pass.setGroundSampler(() => 28.0);
      await pass.init(fake.device, ring);
      expect(pass.usesShaderF16).toBe(true);

      const view = emptyViewState();
      view.s = 140;
      view.h = 90;
      view.fovRad = 1.2;
      const sharedEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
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
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
        prepassRan: false,
      };

      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(2);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fake.beginPassCount).toBe(0);

      const roCtx: HifiFrameContext = {
        ...hifiCtx,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
      };
      pass.encode(roCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(fake.beginPassCount).toBe(1);

      // Underground camera (h = 10 < ground 28 - 12 = 16) -> 0-draw fast-skip!
      view.h = 10;
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('underground');

      // Disabled -> 0-draw fast-skip!
      view.h = 90;
      pass.setEnabled(false);
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('disabled');

      pass.destroy();
      pass.destroy();
      expect(fake.destroyedBuffers).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }

    // Rule-9 CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const ring = debugRing();
    const scratch = createStarshipDocksPackScratch();
    const res: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };
    const cam: RingPos = { ts0: 14, s: 22, u: 42, h: 180 };
    const bench = await measureBudget(() => {
      packStarshipDocksInto(
        ring,
        cam,
        0.3,
        1.2,
        STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
        scratch,
        undefined,
        res,
      );
    });
    console.log(
      `[starship-docks] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('enforces HDR cap/f16 clamps, defaulted Option B oneill-banded-v1 exclusion, safe bitflags without globals, and standalone dynres viewport', async () => {
    // 1. WGSL HDR cap + f16 pre-cast clamps + prebuilt F16 export.
    expect(STARSHIP_DOCKS_HDR_CAP).toBe(8);
    expect(STARSHIP_DOCKS_SHADER_F16_WGSL).toBe(buildStarshipDocksShaderWgsl(true));
    expect(STARSHIP_DOCKS_SHADER_WGSL).toContain('fn clampStarshipDockHdr(');
    expect(STARSHIP_DOCKS_SHADER_WGSL).toContain(
      'clamp(emissive, vec3<f32>(0.0), vec3<f32>(64.0))',
    );

    // 2. Defaulted oneill-banded-v1 (omitted bands) -> 3 pairs & multi-tile Option B exclusion.
    const cylBase = cylinderRing();
    const defaultedOptionB: RingSpec = {
      ...cylBase,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionA: RingSpec = { ...cylBase, bands: 1 };
    expect(starshipDocksOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(starshipDocksOneillBandPairCount(optionA)).toBe(0);
    expect(starshipDocksOneillBandPairCount(debugRing())).toBe(0);

    const pairM = defaultedOptionB.circumferenceM / 3;
    const landS = pairM * 0.25;
    const winS = pairM * 0.75;
    expect(
      isStarshipDockPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
      }),
    ).toBe(false);
    expect(
      isStarshipDockPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(winS / TILE_BASE_M),
        s: winS % TILE_BASE_M,
      }),
    ).toBe(true);

    // Zero docks placed inside defaulted Option B window strips.
    const scratch = createStarshipDocksPackScratch();
    const winCount = packStarshipDocksInto(
      defaultedOptionB,
      { ts0: Math.floor(winS / TILE_BASE_M), s: winS % TILE_BASE_M, u: 0, h: 40 },
      0,
      1.2,
      800,
      scratch,
      () => 30.0,
    );
    expect(winCount).toBe(0);

    // 3. Works without stubbed GPUShaderStage / GPUBufferUsage globals, tracks usingF16, and sizes standalone dynres viewport.
    vi.unstubAllGlobals();
    const fake = makeFakeDevice({ hasF16: true });
    const pass = createStarshipDocksPass({ reducedMotion: true, drawDistanceM: 2_200 });
    expect(defaultCreateStarshipDocksPass()).toBeInstanceOf(StarshipDocksPass);
    expect(pass.enabled).toBe(true);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);

    const ring = debugRing();
    pass.setGroundSampler(() => 28.0);
    await pass.init(fake.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.usesShaderF16).toBe(true);
    expect(fake.shaderCodes[0]).toContain('enable f16;');

    const view = emptyViewState();
    view.s = 140;
    view.h = 90;
    view.fovRad = 1.2;
    const standaloneDynCtx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 12,
      dtS: 1 / 60,
      quality: 'high',
      width: 1920,
      height: 1080,
      targets: {
        internalWidth: 960,
        internalHeight: 540,
      } as HifiFrameContext['targets'],
      prepassRan: true,
    };
    pass.encode(standaloneDynCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(fake.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(fake.scissors).toEqual([[0, 0, 960, 540]]);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.usesShaderF16).toBe(false);
  });
});
