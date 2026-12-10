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
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { buildAllHeroLandmarkMeshes } from './meshes.ts';
import createHeroLandmarksPass, {
  buildHeroLandmarksShaderWgsl,
  flag,
  HERO_LANDMARK_OPAQUE_FADE_THRESHOLD,
  HERO_LANDMARKS_SHADER_WGSL,
  HeroLandmarksPass,
  partitionOpaqueHeroLandmarksInPlace,
} from './pass.ts';
import {
  createHeroLandmarkPackScratch,
  HERO_LANDMARK_ARCHETYPE_COUNT,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
  HERO_LANDMARK_INSTANCE_BYTES,
  HERO_LANDMARK_INSTANCE_FLOATS,
  HERO_LANDMARK_MAX_VISIBLE,
  HERO_LANDMARK_VERTEX_FLOATS,
  HERO_LANDMARKS_FLAG,
  HERO_LANDMARKS_PASS_ORDER,
  isOneillWindowStrip,
  packHeroLandmarksInto,
  resolveOneillBandPairs,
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

function makeFakeDevice() {
  const drawCalls: Array<{
    indexCount: number;
    instanceCount: number;
    firstIndex: number;
    firstInstance: number;
  }> = [];
  let beginPassCount = 0;
  let bindGroupCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport() {},
    setScissorRect() {},
    drawIndexed(
      indexCount: number,
      instanceCount: number,
      firstIndex: number,
      _baseVertex: number,
      firstInstance: number,
    ) {
      drawCalls.push({ indexCount, instanceCount, firstIndex, firstInstance });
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
      writeBuffer() {},
      writeTexture() {},
    },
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
    drawCalls,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
    get bindGroupCount() {
      return bindGroupCount;
    },
  };
}

describe('HeroLandmarksPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=hero-landmarks at order 234 (between models and groundcover)', () => {
    expect(flag).toBe(HERO_LANDMARKS_FLAG);
    expect(HERO_LANDMARKS_PASS_ORDER).toBe(PASS_ORDER.trees + 14);
    expect(HERO_LANDMARKS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.trees);
    expect(HERO_LANDMARKS_PASS_ORDER).toBeLessThan(PASS_ORDER.groundcover);

    const all = discoverPasses();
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

  it('builds 3 outward-CW sculpted landmark silhouettes grounded below y=0 within tight VRAM budget', () => {
    const atlas = buildAllHeroLandmarkMeshes();
    expect(atlas.ranges).toHaveLength(HERO_LANDMARK_ARCHETYPE_COUNT);

    // Total static + instance VRAM stays tiny (< 128 KiB).
    const totalBytes =
      atlas.vertices.byteLength +
      atlas.indices.byteLength +
      HERO_LANDMARK_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_BYTES;
    expect(totalBytes).toBeLessThan(128 * 1024);

    let hasBeaconEmitter = false;
    let hasAlloyTrim = false;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (const range of atlas.ranges) {
      expect(range.indexCount).toBeGreaterThan(36);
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

        // Verify stored normal is unit length and agrees with FaunaPass outward CW cross(AB, AC).
        const nx = atlas.vertices[o0 + 4] ?? 0;
        const ny = atlas.vertices[o0 + 5] ?? 0;
        const nz = atlas.vertices[o0 + 6] ?? 0;
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);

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
        expect((fnx * nx + fny * ny + fnz * nz) / fLen).toBeGreaterThan(0.99);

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

      // Active coalesced draw: zero beginRenderPass calls, <= 2 * 3 archetype (opaque + dither) draw calls.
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

  it('uses zero-discard fsHeroLandmarkOpaque, partitions opaque/dither in-place, and guards standalone dynres viewports', async () => {
    // Verify separate zero-discard opaque entry point exists and has zero `discard;` in its AST.
    const wgsl = HERO_LANDMARKS_SHADER_WGSL;
    const opIdx = wgsl.indexOf('fn fsHeroLandmarkOpaque(');
    const diIdx = wgsl.indexOf('fn fsHeroLandmark(');
    expect(opIdx).toBeGreaterThan(0);
    expect(diIdx).toBeGreaterThan(opIdx);
    const opaqueFnSlice = wgsl.slice(opIdx, diIdx);
    expect(opaqueFnSlice).not.toMatch(/\bdiscard\s*;/);

    // Verify in-place opaque/dither partitioning preserves every instance's data cleanly.
    const stride = HERO_LANDMARK_INSTANCE_FLOATS;
    const buf = new Float32Array(6 * stride);
    const fades = [0.4, 1.0, 0.82, 0.995, 0.5, 1.0];
    for (let i = 0; i < fades.length; i++) {
      buf[i * stride] = i + 1; // unique tag
      buf[i * stride + 5] = fades[i] ?? 0;
    }
    const opaqueCount = partitionOpaqueHeroLandmarksInPlace(buf, 1, 5);
    expect(opaqueCount).toBe(3);
    // Untouched prefix slot 0
    expect(buf[0]).toBe(1);
    expect(buf[5]).toBeCloseTo(0.4, 5);
    for (let i = 1; i < 1 + opaqueCount; i++) {
      expect(buf[i * stride + 5]).toBeGreaterThanOrEqual(HERO_LANDMARK_OPAQUE_FADE_THRESHOLD);
    }
    for (let i = 1 + opaqueCount; i < 6; i++) {
      expect(buf[i * stride + 5]).toBeLessThan(HERO_LANDMARK_OPAQUE_FADE_THRESHOLD);
    }

    // Standalone path applies HiFi-TAA internal viewport and skips cleanly on missing frameUniforms/views.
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
      const viewports: number[][] = [];
      const scissors: number[][] = [];
      const fake = makeFakeDevice();
      const standaloneEnc = {
        beginRenderPass: () => ({
          ...fake.makePassEncoder(),
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
        }),
      } as unknown as GPUCommandEncoder;

      const pass = new HeroLandmarksPass();
      pass.setGroundSampler(() => 48.0);
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.h = 65;
      view.fovRad = 1.2;

      const standaloneCtx: HifiFrameContext = {
        device: fake.device,
        encoder: standaloneEnc,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 12.5,
        dtS: 1 / 60,
        quality: 'high',
        width: 1920,
        height: 1080,
        targets: {
          internalWidth: 640,
          internalHeight: 360,
          outputWidth: 1920,
          outputHeight: 1080,
          views: {},
          textures: {},
          requestDepthCopy() {},
        },
      };

      // Missing frameUniforms -> 0 draws, no throw.
      pass.encode({ ...standaloneCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(viewports).toHaveLength(0);

      // Missing depthView on standalone path -> 0 draws, no throw.
      pass.encode({ ...standaloneCtx, depthView: undefined as unknown as GPUTextureView });
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(viewports).toHaveLength(0);

      // Valid standalone path -> applies 640x360 internal viewport/scissor cleanly.
      pass.encode(standaloneCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
      expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
      expect(scissors).toEqual([[0, 0, 640, 360]]);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
