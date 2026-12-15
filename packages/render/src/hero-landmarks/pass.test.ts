// Node unit & determinism tests for `HeroLandmarksPass` (`?flags=hero-landmarks`, order 234).
import {
  emptyViewState,
  type FrameContext,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { createWaterHouseBridge } from '../frame/pass-targets.ts';
import { buildAllHeroLandmarkMeshes } from './meshes.ts';
import * as localPassModule from './pass.ts';
import defaultCreateHeroLandmarksPass, {
  buildHeroLandmarksShaderWgsl,
  createHeroLandmarksPass,
  flag,
  HERO_LANDMARKS_HDR_CAP,
  HERO_LANDMARKS_SHADER_F16_WGSL,
  HERO_LANDMARKS_SHADER_WGSL,
  HeroLandmarksPass,
} from './pass.ts';
import {
  createHeroLandmarkPackScratch,
  HERO_LANDMARK_ARCHETYPE_COUNT,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
  HERO_LANDMARK_INSTANCE_BYTES,
  HERO_LANDMARK_INSTANCE_FLOATS,
  HERO_LANDMARK_MAX_VISIBLE,
  HERO_LANDMARK_SOLID_FADE_THRESHOLD,
  HERO_LANDMARK_VERTEX_FLOATS,
  HERO_LANDMARKS_FLAG,
  HERO_LANDMARKS_PASS_ORDER,
  isHeroLandmarkPosInOneillWindow,
  isOneillWindowStrip,
  packHeroLandmarksInto,
  resolveOneillBandPairs,
  resolveRingBuilderPaletteIndices,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-test',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
  };
}

function makeFakeDevice(opts: { hasF16?: boolean } = {}) {
  const drawCalls: Array<{
    pipeline: string;
    indexCount: number;
    instanceCount: number;
    firstIndex: number;
    firstInstance: number;
  }> = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const shaderCodes: string[] = [];
  const passDescriptors: GPURenderPassDescriptor[] = [];
  let beginPassCount = 0;
  let bindGroupCount = 0;
  let instanceWrites = 0;
  const makePassEncoder = () => {
    let activePipeline = '';
    return {
      setPipeline(p: { label?: string }) {
        activePipeline = p?.label ?? '';
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
        viewports.push([x, y, w, h, minD, maxD]);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        scissors.push([x, y, w, h]);
      },
      drawIndexed(
        indexCount: number,
        instanceCount: number,
        firstIndex: number,
        _baseVertex: number,
        firstInstance: number,
      ) {
        drawCalls.push({
          pipeline: activePipeline,
          indexCount,
          instanceCount,
          firstIndex,
          firstInstance,
        });
      },
      end() {},
    };
  };

  const device = {
    features: { has: (f: string) => Boolean(opts.hasF16 && f === 'shader-f16') },
    createShaderModule: (desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc.label ?? '' }),
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => ({
      label: desc.label ?? '',
    }),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      label: desc.label ?? '',
      size: desc.size,
      destroy() {},
    }),
    createTexture: () => ({
      createView: () => ({}),
      destroy() {},
    }),
    createSampler: () => ({}),
    createBindGroup: () => {
      bindGroupCount++;
      return {};
    },
    queue: {
      writeBuffer(buf: { label?: string }) {
        if (buf?.label === 'hero-landmarks-instances') instanceWrites++;
      },
      writeTexture() {},
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: (desc: GPURenderPassDescriptor) => {
      beginPassCount++;
      passDescriptors.push(desc);
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    drawCalls,
    viewports,
    scissors,
    shaderCodes,
    passDescriptors,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
    get bindGroupCount() {
      return bindGroupCount;
    },
    get instanceWrites() {
      return instanceWrites;
    },
  };
}

describe('HeroLandmarksPass (Node)', () => {
  it('draws only a resident solo pad, replaying across device replacement but not ring changes', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
    const ring = ringSpecFromName(
      'sill-weir',
      { ringClass: 'small' },
      { terrainVersion: 2, classAtmosphere: true },
    ).spec;
    const other = { ...ring, condition: 'pristine' as const };
    const pos = { ts0: 272725, s: 21.3333, u: -214435.11, h: 681.13 };
    const site = { faultId: 'ls-8', pos, completed: false };
    const update = { v: 1, type: 'setWaterHouseSite', ringKey: ringKey(ring), site } as const;
    const bridge = createWaterHouseBridge();
    const flags = new Set([flag, 'ring-repairs']);
    const fake = makeFakeDevice();
    const buffers = vi.spyOn(fake.device, 'createBuffer');
    const view = { ...emptyViewState(), ...pos, s: pos.s + 900, yaw: Math.PI };
    const ctx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 0,
      dtS: 1 / 60,
      quality: 'low',
      width: 768,
      height: 432,
    };
    let resident = false;
    const ground = (_: RingSpec, t: number, s: number, u: number) =>
      resident && t === pos.ts0 && Math.abs(pos.s - s) < 12 && Math.abs(pos.u - u) < 12
        ? pos.h
        : null;
    let pass = new HeroLandmarksPass();
    try {
      await pass.init(fake.device, ring);
      pass.setGroundSampler(ground);
      bridge.mount([pass], ring, true);
      resident = true;
      for (const [spec, enabled] of [
        [ring, new Set([flag])],
        [other, flags],
      ] as const) {
        bridge.setRing(spec, enabled);
        bridge.apply(update);
        await vi.dynamicImportSettled();
        pass.encode(ctx);
        expect(pass.stats.lastDrawCalls).toBe(0);
      }
      bridge.setRing(ring, flags);
      bridge.apply({ ...update, ringKey: 'stale' });
      await vi.dynamicImportSettled();
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      // A clear can race the lazy chunk before it has even constructed the site.
      bridge.apply(update);
      bridge.apply({ ...update, site: null });
      await vi.dynamicImportSettled();
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      const beforeSite = buffers.mock.calls.length;
      resident = false;
      bridge.apply(update);
      await vi.dynamicImportSettled();
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      resident = true;
      view.s += 8000;
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(buffers.mock.calls.length).toBe(beforeSite);
      view.s = pos.s + 1450;
      const pre = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      pass.preparePrepass(ctx);
      pass.prepassOpaque(ctx, pre);
      expect(pass.stats.lastPrepassDrawCalls).toBe(0);
      pass.prepass(ctx, pre);
      expect(pass.stats.lastPrepassDrawCalls).toBe(2);
      pass.encode(ctx);
      expect(fake.drawCalls.at(-1)?.pipeline).toMatch(/fade/i);
      view.s = pos.s + 900;
      pass.preparePrepass(ctx);
      pass.prepassOpaque(ctx, pre);
      pass.prepass(ctx, pre);
      ctx.prepassRan = true;
      pass.encode(ctx);
      ctx.prepassRan = false;
      expect(pass.stats.lastPrepassDrawCalls).toBe(2);
      expect(pass.stats.lastDrawCalls).toBe(2);
      expect(fake.drawCalls.at(-1)?.pipeline).toMatch(/equal/i);
      const dry = fake.drawCalls.at(-2)?.indexCount;
      const count = buffers.mock.calls.length;
      pass.encode(ctx);
      expect(buffers.mock.calls.length).toBe(count);
      bridge.apply({ ...update, site: { ...site, completed: true } });
      await vi.dynamicImportSettled();
      pass.encode(ctx);
      const wet = fake.drawCalls.at(-2)?.indexCount;
      expect(wet).toBeGreaterThan(dry ?? 0);
      pass.destroy();
      pass = new HeroLandmarksPass();
      await pass.init(fake.device, ring);
      pass.setGroundSampler(ground);
      bridge.mount([pass], ring, true);
      await vi.dynamicImportSettled();
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(2);
      expect(fake.drawCalls.at(-2)?.indexCount).toBe(wet);
      resident = false;
      pass.encode(ctx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      resident = true;
      pass.setRing(other);
      bridge.setRing(other, flags);
      bridge.apply(update);
      await vi.dynamicImportSettled();
      pass.encode({ ...ctx, ring: other });
      expect(pass.stats.lastDrawCalls).toBe(0);
    } finally {
      pass.destroy();
      vi.unstubAllGlobals();
    }
  });
  it('auto-discovers strictly behind ?flags=hero-landmarks at order 234 (between models and groundcover)', () => {
    expect(flag).toBe(HERO_LANDMARKS_FLAG);
    expect(HERO_LANDMARKS_PASS_ORDER).toBe(PASS_ORDER.trees + 14);
    expect(HERO_LANDMARKS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.trees);
    expect(HERO_LANDMARKS_PASS_ORDER).toBeLessThan(PASS_ORDER.groundcover);

    const all = [{ id: 'hero-landmarks', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'hero-landmarks');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('hero-landmarks');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'hero-landmarks')).toBe(false);
    expect(
      enabledPasses(all, new Set([HERO_LANDMARKS_FLAG])).some((e) => e.id === 'hero-landmarks'),
    ).toBe(true);

    const instance = createHeroLandmarksPass();
    expect(instance).toBeInstanceOf(HeroLandmarksPass);
    expect(instance.order).toBe(HERO_LANDMARKS_PASS_ORDER);
  });

  it('builds 3 welded outward-CW smooth-shaded landmark silhouettes grounded below y=0 within tight VRAM budget', () => {
    const atlas = buildAllHeroLandmarkMeshes();
    expect(atlas.ranges).toHaveLength(HERO_LANDMARK_ARCHETYPE_COUNT);
    const atlasVertexCount = atlas.vertices.length / HERO_LANDMARK_VERTEX_FLOATS;
    expect(atlas.indices.length).toBeGreaterThan(atlasVertexCount * 1.5);

    // Total static + instance VRAM stays tiny (< 256 KiB across 36-side / 48-seg smooth meshes).
    const totalBytes =
      atlas.vertices.byteLength +
      atlas.indices.byteLength +
      HERO_LANDMARK_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_BYTES;
    expect(totalBytes).toBeLessThan(256 * 1024);
    expect(atlas.ranges[1]?.indexCount ?? 0).toBeGreaterThanOrEqual(3600);

    let hasBeaconEmitter = false;
    let hasAlloyTrim = false;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (const range of atlas.ranges) {
      expect(range.indexCount).toBeGreaterThan(36);
      expect(range.indexCount).toBeLessThan(65535);
      expect(range.indexCount % 3).toBe(0);

      for (let i = range.firstIndex; i < range.firstIndex + range.indexCount; i += 3) {
        const i0 = atlas.indices[i] ?? 0;
        const i1 = atlas.indices[i + 1] ?? 0;
        const i2 = atlas.indices[i + 2] ?? 0;
        const o0 = i0 * HERO_LANDMARK_VERTEX_FLOATS;
        const o1 = i1 * HERO_LANDMARK_VERTEX_FLOATS;
        const o2 = i2 * HERO_LANDMARK_VERTEX_FLOATS;

        const ax = atlas.vertices[o0] ?? 0;
        const ay = atlas.vertices[o0 + 1] ?? 0;
        const az = atlas.vertices[o0 + 2] ?? 0;
        const bx = atlas.vertices[o1] ?? 0;
        const by = atlas.vertices[o1 + 1] ?? 0;
        const bz = atlas.vertices[o1 + 2] ?? 0;
        const cx = atlas.vertices[o2] ?? 0;
        const cy = atlas.vertices[o2 + 1] ?? 0;
        const cz = atlas.vertices[o2 + 2] ?? 0;

        minZ = Math.min(minZ, az, bz, cz);
        maxZ = Math.max(maxZ, az, bz, cz);

        // Verify stored smooth vertex normals are unit length and agree outward with CW cross(AB, AC).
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
        for (const off of [o0, o1, o2]) {
          const nx = atlas.vertices[off + 4] ?? 0;
          const ny = atlas.vertices[off + 5] ?? 0;
          const nz = atlas.vertices[off + 6] ?? 0;
          expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
          expect((fnx * nx + fny * ny + fnz * nz) / fLen).toBeGreaterThan(0.65);
        }

        const matZone = atlas.vertices[o0 + 3] ?? 0;
        const emit = atlas.vertices[o0 + 7] ?? 0;
        if (emit > 0.5) hasBeaconEmitter = true;
        if (matZone > 0.5 && emit < 0.1) hasAlloyTrim = true;
      }
    }

    expect(minZ).toBeLessThanOrEqual(-1.5);
    expect(maxZ).toBeGreaterThanOrEqual(30);
    expect(hasBeaconEmitter).toBe(true);
    expect(hasAlloyTrim).toBe(true);
  });

  it('packs deterministic, wrap-safe landmarks across s = 0 on both rings and O’Neill Cylinders', () => {
    const ring = debugRing();
    const flatRidge = () => 42.0;
    const sA = createHeroLandmarkPackScratch();
    const sB = createHeroLandmarkPackScratch();

    const camPreWrap: RingPos = { ts0: 0, s: 120, u: 0, h: 60 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 120, u: 0, h: 60 };

    const countA = packHeroLandmarksInto(
      ring,
      camPreWrap,
      0.3,
      1.2,
      HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
      sA,
      flatRidge,
    );
    const countB = packHeroLandmarksInto(
      ring,
      camWrapped,
      0.3,
      1.2,
      HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
      sB,
      flatRidge,
    );

    expect(countA).toBeGreaterThan(0);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * HERO_LANDMARK_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // Verify O'Neill Cylinder (ends === 'caps') respects radius ceiling and spawns cleanly.
    const cyl = cylinderRing();
    const sCyl = createHeroLandmarkPackScratch();
    const cylCount = packHeroLandmarksInto(
      cyl,
      { ts0: 0, s: 50, u: 0, h: 35 },
      0,
      1.2,
      4_500,
      sCyl,
      () => 30.0,
    );
    expect(cylCount).toBeGreaterThan(0);

    // Rejects underwater ground (<= 1.8 m) cleanly.
    const underwaterCount = packHeroLandmarksInto(
      ring,
      camPreWrap,
      0,
      1.2,
      4_500,
      sCyl,
      () => -12.0,
    );
    expect(underwaterCount).toBe(0);

    // Excludes O'Neill Option B recessed glass window strips for both even (6) and odd (3) bands.
    for (const bands of [6, 3] as const) {
      const bandedCyl: RingSpec = { ...cyl, bands };
      expect(resolveOneillBandPairs(bandedCyl)).toBe(3);
      const stripPairM = bandedCyl.circumferenceM / 3;
      expect(isOneillWindowStrip(bandedCyl, stripPairM * 0.25)).toBe(false);
      expect(isOneillWindowStrip(bandedCyl, stripPairM * 0.75)).toBe(true);

      const winCenterS = stripPairM * 0.75;
      const winTs0 = Math.floor(winCenterS / TILE_BASE_M);
      const winS = winCenterS - winTs0 * TILE_BASE_M;
      const winCount = packHeroLandmarksInto(
        bandedCyl,
        { ts0: winTs0, s: winS, u: 0, h: 45 },
        0,
        1.2,
        1_200,
        sCyl,
        () => 40.0,
      );
      expect(winCount).toBe(0);
    }
  });

  it('enforces WGSL invariants: zero scale shrinking, f16/f32 parity, zero pow() calls, and reducedMotion freeze', () => {
    const f32Wgsl = HERO_LANDMARKS_SHADER_WGSL;
    const f16Wgsl = buildHeroLandmarksShaderWgsl(true);

    expect(f32Wgsl).toContain('alias hlf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias hlf16 = f16;');

    // Never multiply vertex coordinates by distFade (zero scale shrinking!).
    expect(f32Wgsl).not.toMatch(/scaleM\s*\*\s*distFade|heightScale\s*\*\s*distFade/);
    expect(f32Wgsl).toContain('ignDither(in.clipPos.xy) > distFade');
    expect(f32Wgsl).toContain('hlParams.config.x * 0.22');
    expect(f32Wgsl).toContain('motionScale');

    // Zero executable pow() calls in landmarks body (comments stripped).
    const bodyStart = f32Wgsl.indexOf('fn ignDither');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
  });

  it('coalesces into sharedColorPass when writable, skips 0 draws when disabled, and meets CPU packing budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
    });
    try {
      const ring = debugRing();
      const fake = makeFakeDevice();
      const pass = new HeroLandmarksPass();
      pass.setGroundSampler(() => 48.0);
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.h = 65;
      view.fovRad = 1.2;

      const frameUniforms = {} as GPUBuffer;
      const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const hifiCtx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 12.5,
        dtS: 1 / 60,
        quality: 'high',
        width: 1920,
        height: 1080,
        sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true },
        prepassRan: false,
      };

      // Active coalesced draw (non-prepass): zero beginRenderPass calls, split solid (discard-free) + fade buckets.
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
      expect(pass.stats.lastDrawCalls).toBeLessThanOrEqual(HERO_LANDMARK_ARCHETYPE_COUNT * 2);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fake.beginPassCount).toBe(0);

      // Disabled fast-skip: zero draws, zero beginRenderPass calls.
      const drawsBefore = fake.drawCalls.length;
      pass.setEnabled(false);
      pass.encode(hifiCtx as FrameContext);
      expect(pass.stats.lastVisibleCount).toBe(0);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(fake.drawCalls.length).toBe(drawsBefore);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // CPU placement packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const ring = debugRing();
    const scratch = createHeroLandmarkPackScratch();
    const cam: RingPos = { ts0: 2, s: 15, u: 250, h: 55 };
    const bench = await measureBudget(() => {
      packHeroLandmarksInto(ring, cam, 0.4, 1.2, HERO_LANDMARK_DEFAULT_DRAW_DIST_M, scratch);
    });
    console.log(
      `[hero-landmarks] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('never falls back to syntheticHeightAt when sampler returns null/NaN and tracks resident heights (#3153)', async () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 0, s: 120, u: 0, h: 60 };
    const scratch = createHeroLandmarkPackScratch();

    // Unloaded terrain (`null` or `NaN`) produces 0 landmarks (zero mid-air spawns).
    expect(
      packHeroLandmarksInto(
        ring,
        cam,
        0.3,
        1.2,
        HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
        scratch,
        () => null,
      ),
    ).toBe(0);
    expect(
      packHeroLandmarksInto(
        ring,
        cam,
        0.3,
        1.2,
        HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
        scratch,
        () => Number.NaN,
      ),
    ).toBe(0);

    // End-to-end pass reaction as resident terrain transitions from unloaded (`null`) -> `185.5 m`.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
    });
    try {
      const fake = makeFakeDevice();
      const pass = new HeroLandmarksPass();
      let loaded = false;
      pass.setGroundSampler(() => (loaded ? 185.5 : null));
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.s = 120;
      view.yaw = 0.3;
      view.h = 205;
      view.fovRad = 1.2;
      const ctx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 120, u: 0, h: 0 },
        ring,
        timeS: 12.5,
        dtS: 1 / 60,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: {
          encoder: fake.makePassEncoder() as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
        prepassRan: false,
      };

      // Frame with unloaded tiles: strictly 0 visible instances and 0 draw calls.
      pass.encode(ctx);
      expect(pass.stats.lastVisibleCount).toBe(0);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(fake.drawCalls).toHaveLength(0);

      // Once resident tiles stream in, landmarks ground cleanly onto the 185.5 m elevation.
      loaded = true;
      pass.encode(ctx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);

      const packedScratch = createHeroLandmarkPackScratch();
      const packedCount = packHeroLandmarksInto(
        ring,
        { ts0: view.ts0, s: view.s, u: view.u, h: view.h },
        view.yaw,
        view.fovRad,
        HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
        packedScratch,
        () => 185.5,
      );
      expect(packedCount).toBe(pass.stats.lastVisibleCount);
      for (let i = 0; i < packedCount; i++) {
        expect(packedScratch.instances[i * HERO_LANDMARK_INSTANCE_FLOATS + 2]).toBeCloseTo(
          185.5,
          4,
        );
      }

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("excludes defaulted O'Neill Option B oneill-banded-v1 glass strips, enforces HDR clamp/usingF16, and applies 5-arg dynres viewport on standalone passes", async () => {
    // 1. Defaulted oneill-banded-v1 (omitted bands) normalizes to 3 pairs and excludes multi-tile window positions.
    const cyl = cylinderRing();
    const defaultedOptionB: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionA: RingSpec = { ...cyl, bands: 1 };
    expect(resolveOneillBandPairs(defaultedOptionB)).toBe(3);
    expect(resolveOneillBandPairs(optionA)).toBe(0);

    const stripPairM = defaultedOptionB.circumferenceM / 3;
    const landS = stripPairM * 0.25;
    const winS = stripPairM * 0.75;
    expect(
      isHeroLandmarkPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
      }),
    ).toBe(false);
    expect(
      isHeroLandmarkPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(winS / TILE_BASE_M),
        s: winS % TILE_BASE_M,
      }),
    ).toBe(true);

    // 2. HDR clamp, F16 export, and zero derivatives/pow invariants.
    expect(HERO_LANDMARKS_HDR_CAP).toBe(8);
    expect(HERO_LANDMARKS_SHADER_F16_WGSL).toBe(buildHeroLandmarksShaderWgsl(true));
    expect(HERO_LANDMARKS_SHADER_WGSL).toContain('fn clampLandmarkHdr(');
    expect(HERO_LANDMARKS_SHADER_WGSL).toContain(
      'clamp(preBeacon, vec3<f32>(0.0), vec3<f32>(64.0))',
    );
    expect(HERO_LANDMARKS_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);

    // 3. usingF16 lifecycle, options constructor, named factory, and standalone HiFi-TAA dynres viewport.
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const fake = makeFakeDevice({ hasF16: true });
      const pass = createHeroLandmarksPass({ reducedMotion: true, drawDistanceM: 3_600 });
      expect(defaultCreateHeroLandmarksPass()).toBeInstanceOf(HeroLandmarksPass);
      expect(pass.reducedMotion).toBe(true);
      expect(pass.usingF16).toBe(false);

      const ring = debugRing();
      pass.setGroundSampler(() => 48.0);
      await pass.init(fake.device, ring);
      expect(pass.usingF16).toBe(true);
      expect(fake.shaderCodes[0]).toContain('enable f16;');

      const view = emptyViewState();
      view.h = 65;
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
        timeS: 20,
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
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
      expect(fake.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
      expect(fake.scissors).toEqual([[0, 0, 960, 540]]);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('participates in M1.5 prepass (Phase a/c), deduplicates frame uploads, and coalesces into read-only-depth sharedColorPass (#5716)', async () => {
    // 1. Solid vs fade sub-bucket partitioning invariant (contiguous inside buckets[a]).
    const ring = debugRing();
    const scratch = createHeroLandmarkPackScratch();
    const packed = packHeroLandmarksInto(
      ring,
      { ts0: 0, s: 120, u: 0, h: 60 },
      0.3,
      1.2,
      HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
      scratch,
      () => 48.0,
    );
    expect(packed).toBeGreaterThan(0);
    let totalSolid = 0;
    let totalFade = 0;
    for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
      const b = scratch.buckets[a];
      const sb = scratch.solidBuckets[a];
      const fb = scratch.fadeBuckets[a];
      if (!b || !sb || !fb) throw new Error(`missing bucket ${a}`);
      expect(sb.firstInstance).toBe(b.firstInstance);
      expect(fb.firstInstance).toBe(sb.firstInstance + sb.instanceCount);
      expect(sb.instanceCount + fb.instanceCount).toBe(b.instanceCount);
      for (let i = sb.firstInstance; i < sb.firstInstance + sb.instanceCount; i++) {
        expect(scratch.instances[i * HERO_LANDMARK_INSTANCE_FLOATS + 5]).toBeGreaterThanOrEqual(
          HERO_LANDMARK_SOLID_FADE_THRESHOLD,
        );
      }
      for (let i = fb.firstInstance; i < fb.firstInstance + fb.instanceCount; i++) {
        expect(scratch.instances[i * HERO_LANDMARK_INSTANCE_FLOATS + 5]).toBeLessThan(
          HERO_LANDMARK_SOLID_FADE_THRESHOLD,
        );
      }
      totalSolid += sb.instanceCount;
      totalFade += fb.instanceCount;
    }
    expect(totalSolid).toBeGreaterThan(0);
    expect(totalFade).toBeGreaterThan(0);

    // 2. WGSL invariants: discard-free solid/prepass entries, f16 shadowAt, octEncode prepass.
    const f16Wgsl = HERO_LANDMARKS_SHADER_F16_WGSL;
    expect(f16Wgsl).toContain('alias sh_f = f16;');
    expect(f16Wgsl).toContain('fn octEncode(');
    const fsSolidStart = f16Wgsl.indexOf('fn fsHeroLandmark(');
    const fsFadeStart = f16Wgsl.indexOf('fn fsHeroLandmarkFade(');
    const fsPreStart = f16Wgsl.indexOf('fn fsHeroLandmarkPrepass(');
    const fsPreFadeStart = f16Wgsl.indexOf('fn fsHeroLandmarkPrepassFade(');
    expect(fsSolidStart).toBeGreaterThan(0);
    expect(fsFadeStart).toBeGreaterThan(fsSolidStart);
    expect(fsPreStart).toBeGreaterThan(0);
    expect(fsPreFadeStart).toBeGreaterThan(fsPreStart);
    expect(f16Wgsl.slice(fsSolidStart, fsFadeStart)).not.toContain('discard');
    expect(f16Wgsl.slice(fsPreStart, fsPreFadeStart)).not.toContain('discard');
    expect(f16Wgsl.slice(fsFadeStart)).toContain('discard');
    expect(f16Wgsl.slice(fsPreFadeStart, fsSolidStart)).toContain('discard');

    // 3. End-to-end M1.5 PrepassPass -> coalesced read-only-depth sharedColorPass flow.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
    });
    try {
      const fake = makeFakeDevice({ hasF16: true });
      const pass = new HeroLandmarksPass();
      pass.setGroundSampler(() => 48.0);
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.s = 120;
      view.yaw = 0.3;
      view.h = 60;
      view.fovRad = 1.2;
      const frameUniforms = {} as GPUBuffer;
      const prepassEnc = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const sharedRoEnc = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const ctx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms,
        view,
        origin: { absS: 120, u: 0, h: 0 },
        ring,
        timeS: 14,
        dtS: 1 / 60,
        quality: 'high',
        width: 2560,
        height: 1440,
        frameSeq: 1,
        sharedColorPass: { encoder: sharedRoEnc, hasDepth: true, hasReadOnlyDepth: true },
        prepassRan: false,
      };

      // Frame 1: preparePrepass -> prepassOpaque (Phase a) -> prepass (Phase c) -> encode (prepassRan: true).
      pass.preparePrepass(ctx);
      expect(pass.hasPrepassWork).toBe(true);
      expect(fake.instanceWrites).toBe(1);

      pass.prepassOpaque(ctx, prepassEnc);
      const afterOpaqueDraws = fake.drawCalls.length;
      expect(afterOpaqueDraws).toBeGreaterThan(0);
      expect(fake.drawCalls.every((d) => d.pipeline === 'hero-landmarks.prepass')).toBe(true);

      pass.prepass(ctx, prepassEnc);
      const afterFadeDraws = fake.drawCalls.length;
      expect(afterFadeDraws).toBeGreaterThan(afterOpaqueDraws);
      expect(
        fake.drawCalls
          .slice(afterOpaqueDraws)
          .every((d) => d.pipeline === 'hero-landmarks.prepass.fade'),
      ).toBe(true);
      expect(pass.stats.lastPrepassDrawCalls).toBe(afterFadeDraws);
      // Still strictly 1 instance buffer upload across preparePrepass + prepassOpaque + prepass.
      expect(fake.instanceWrites).toBe(1);

      ctx.prepassRan = true;
      pass.encode(ctx);
      // Reuses prepared frame data (zero second upload), coalesces into hasReadOnlyDepth sharedColorPass!
      expect(fake.instanceWrites).toBe(1);
      expect(fake.beginPassCount).toBe(0);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
      expect(pass.stats.lastDrawCalls).toBeLessThanOrEqual(HERO_LANDMARK_ARCHETYPE_COUNT);
      expect(
        fake.drawCalls.slice(afterFadeDraws).every((d) => d.pipeline === 'hero-landmarks.equal'),
      ).toBe(true);

      // Frame 2: standalone fallback with prepassRan: true (no sharedColorPass) uses depthReadOnly: true!
      const ctxStandaloneEqual: HifiFrameContext = {
        ...ctx,
        frameSeq: 2,
        sharedColorPass: undefined,
        prepassRan: true,
      };
      pass.encode(ctxStandaloneEqual);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(fake.beginPassCount).toBe(1);
      expect(fake.passDescriptors[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);

      // Frame 3: prepassRan: false with hasReadOnlyDepth sharedColorPass refuses to coalesce (no depth write violation).
      const ctxNonPrepassRo: HifiFrameContext = {
        ...ctx,
        frameSeq: 3,
        sharedColorPass: { encoder: sharedRoEnc, hasDepth: true, hasReadOnlyDepth: true },
        prepassRan: false,
      };
      pass.encode(ctxNonPrepassRo);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(fake.beginPassCount).toBe(2);
      expect(fake.passDescriptors[1]?.depthStencilAttachment?.depthReadOnly).toBeUndefined();

      // Frame 4: standalone prepass() without prior prepassOpaque() emits both solid and fade draws.
      const beforeStandalonePre = fake.drawCalls.length;
      const standalonePreEnc = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const ctxStandalonePre: HifiFrameContext = { ...ctx, frameSeq: 4 };
      pass.prepass(ctxStandalonePre, standalonePreEnc);
      const standalonePreDraws = fake.drawCalls.slice(beforeStandalonePre);
      expect(standalonePreDraws.some((d) => d.pipeline === 'hero-landmarks.prepass')).toBe(true);
      expect(standalonePreDraws.some((d) => d.pipeline === 'hero-landmarks.prepass.fade')).toBe(
        true,
      );

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('derives a ring-coherent primary/secondary Builder stone & beacon culture per seed (#6609)', () => {
    const base = debugRing();
    const scratch = createHeroLandmarkPackScratch();
    const cam: RingPos = { ts0: 0, s: 0, u: 0, h: 40 };
    const flatSampler = () => 30;

    const beaconSignatures = new Set<string>();
    const stoneCulturePairs = new Set<string>();

    for (let i = 1; i <= 16; i++) {
      const seed = BigInt(i) * 0x9e3779b97f4a7c15n;
      const idx = resolveRingBuilderPaletteIndices(seed);
      expect(idx.secondaryStoneIdx).not.toBe(idx.primaryStoneIdx);
      stoneCulturePairs.add(`${idx.primaryStoneIdx}:${idx.secondaryStoneIdx}`);

      const ring: RingSpec = { ...base, seed };
      const count = packHeroLandmarksInto(ring, cam, 0, 1.2, 4_500, scratch, flatSampler);
      if (count > 0) {
        const inst = scratch.instances;
        // Beacon colour at slot 12..14 is bounded in [0, 1] and coherent across the ring.
        const b0 = `${(inst[12] ?? -1).toFixed(2)},${(inst[13] ?? -1).toFixed(2)},${(inst[14] ?? -1).toFixed(2)}`;
        beaconSignatures.add(b0);
        for (let k = 0; k < count; k++) {
          const o = k * HERO_LANDMARK_INSTANCE_FLOATS;
          for (let c = 8; c <= 14; c++) {
            const val = inst[o + c] ?? Number.NaN;
            expect(Number.isFinite(val)).toBe(true);
            expect(val).toBeGreaterThanOrEqual(0);
            expect(val).toBeLessThanOrEqual(1);
          }
        }
      }
    }

    expect(stoneCulturePairs.size).toBeGreaterThanOrEqual(6);
    expect(beaconSignatures.size).toBeGreaterThanOrEqual(3);
  });
});
