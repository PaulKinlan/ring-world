import { type FrameContext, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createDuneSaltationPass, {
  buildDuneSaltationShaderWgsl,
  DUNE_SALTATION_SHADER_F16_WGSL,
  DUNE_SALTATION_SHADER_WGSL,
  DuneSaltationPass,
  flag,
} from './pass.ts';
import {
  classifyDuneSaltationGenerator,
  createDuneSaltationScratch,
  DUNE_SALTATION_FLAG,
  DUNE_SALTATION_HDR_CAP,
  DUNE_SALTATION_INSTANCE_FLOATS,
  DUNE_SALTATION_LOW_MAX_STREAMERS,
  DUNE_SALTATION_MAX_HEIGHT_M,
  DUNE_SALTATION_MAX_STREAMERS,
  DUNE_SALTATION_MIN_LIFT_M,
  DUNE_SALTATION_PASS_ORDER,
  DUNE_SALTATION_REDUCED_MOTION_TIME_S,
  type DuneHeightSampler,
  type DuneSaltationPackResult,
  type DuneSaltationViewInput,
  duneSaltationOneillBandPairCount,
  isDuneSaltationInOneillWindow,
  packDuneSaltationInto,
  wrapDuneSaltationAbsS,
} from './placement.ts';

function makeDesertRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x5a17d01en,
    generator: 'desert-dunes-v1',
    oceanFraction: 0.05,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

/** Deterministic rolling desert erg dunes (48 m wavelength) with clear crests and slip faces. */
const desertErgSampler: DuneHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ridgeA = Math.sin((ws / 48) * Math.PI * 2) * 14.0;
  const ridgeB = Math.cos((uM / 64) * Math.PI * 2 + ws * 0.015) * 9.0;
  return 28.0 + ridgeA + ridgeB;
};

/** Flat open ocean below sea level for `no-dunes` skip test. */
const oceanSampler: DuneHeightSampler = () => -25.0;

function makeView(overrides: Partial<DuneSaltationViewInput> = {}): DuneSaltationViewInput {
  return {
    ts0: 120,
    s: 16.0,
    u: 0,
    h: 58.0, // ~15-30 m AGL over desertErgSampler
    yaw: 0,
    pitch: -0.05,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): DuneSaltationPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    streamerCount: 0,
    cacheHit: false,
    probes: 0,
    generatorMode: 'selective',
    camAglM: 0,
  };
}

function makeFakeDevice(opts: { f16?: boolean; delayMs?: number } = {}) {
  const writes: { buffer: unknown; byteLength: number }[] = [];
  const destroyedBuffers: unknown[] = [];
  let bufferId = 0;

  const device = {
    features: {
      has: (name: string) => (name === 'shader-f16' ? Boolean(opts.f16) : false),
    },
    createShaderModule: vi.fn((desc: { label?: string; code: string }) => ({
      label: desc.label,
      code: desc.code,
    })),
    createBindGroupLayout: vi.fn(() => ({ id: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ id: 'pl' })),
    createRenderPipelineAsync: vi.fn(async (desc: unknown) => {
      if (opts.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      return { id: 'pipeline', desc };
    }),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      const buf = {
        id: ++bufferId,
        label: desc.label,
        size: desc.size,
        destroy: vi.fn(() => {
          destroyedBuffers.push(buf);
        }),
      };
      return buf;
    }),
    createBindGroup: vi.fn(() => ({ id: 'bg' })),
    queue: {
      writeBuffer: vi.fn(
        (
          buffer: unknown,
          _offset: number,
          _data: ArrayBufferLike,
          _srcOff: number,
          len: number,
        ) => {
          writes.push({ buffer, byteLength: len });
        },
      ),
    },
  } as unknown as GPUDevice;

  return { device, writes, destroyedBuffers };
}

function makeFakeContext(opts: {
  width?: number;
  height?: number;
  internalWidth?: number;
  internalHeight?: number;
  sharedDepth?: boolean;
  sharedReadOnlyDepth?: boolean;
  hasShared?: boolean;
  timeS?: number;
  quality?: 'low' | 'high';
  view?: Partial<DuneSaltationViewInput>;
}) {
  const sharedDraws: [number, number][] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: [number, number][] = [];
  const standaloneViewports: [number, number, number, number][] = [];

  const sharedEncoder = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      sharedViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number, instances: number) => {
      sharedDraws.push([verts, instances]);
    }),
  };

  const standalonePass = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      standaloneViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number, instances: number) => {
      standaloneDraws.push([verts, instances]);
    }),
    end: vi.fn(),
  };

  const v = makeView(opts.view);
  const ctx: HifiFrameContext = {
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    timeS: opts.timeS ?? 8.0,
    dtS: 1 / 60,
    quality: opts.quality ?? 'high',
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    view: {
      tick: 1,
      tickTimeMs: 0,
      timeS: opts.timeS ?? 8.0,
      ts0: v.ts0,
      s: v.s,
      u: v.u,
      h: v.h,
      prevTs0: v.ts0,
      prevS: v.s,
      prevU: v.u,
      prevH: v.h,
      yaw: v.yaw,
      pitch: v.pitch,
      fovRad: v.fovRad,
      lookConsumedX: 0,
      lookConsumedY: 0,
      mode: 1,
    },
    encoder: {
      beginRenderPass: vi.fn(() => standalonePass),
    } as unknown as GPUCommandEncoder,
    sharedColorPass:
      opts.hasShared === false
        ? undefined
        : {
            encoder: sharedEncoder as unknown as GPURenderPassEncoder,
            hasDepth: opts.sharedDepth ?? true,
            hasReadOnlyDepth: opts.sharedReadOnlyDepth ?? false,
          },
    targets:
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
          } as HifiFrameContext['targets'])
        : undefined,
  } as HifiFrameContext;

  return {
    ctx: ctx as FrameContext,
    sharedDraws,
    sharedViewports,
    standaloneDraws,
    standaloneViewports,
    standalonePass,
  };
}

describe('DuneSaltationPass', () => {
  it('auto-discovers behind ?flags=dune-saltation at unused order 370 (PASS_ORDER.clouds + 60)', () => {
    expect(flag).toBe(DUNE_SALTATION_FLAG);
    expect(DUNE_SALTATION_PASS_ORDER).toBe(PASS_ORDER.clouds + 60);
    expect(DUNE_SALTATION_PASS_ORDER).toBe(370);
    expect(DUNE_SALTATION_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 59);
    expect(DUNE_SALTATION_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'dune-saltation', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'dune-saltation')).toBe(false);
    expect(
      enabledPasses(all, new Set([DUNE_SALTATION_FLAG])).some((p) => p.id === 'dune-saltation'),
    ).toBe(true);

    const created = createDuneSaltationPass();
    expect(created.name).toBe('dune-saltation');
    expect(created.order).toBe(DUNE_SALTATION_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with zero power calls, zero derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildDuneSaltationShaderWgsl(false);
    const f16 = buildDuneSaltationShaderWgsl(true);

    expect(f32).toBe(DUNE_SALTATION_SHADER_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);

      const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
      let match: RegExpExecArray | null = re.exec(src);
      let checked = 0;
      while (match) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
        checked++;
        match = re.exec(src);
      }
      expect(checked).toBeGreaterThanOrEqual(4);
    }
  });

  it('enforces generator-aware gating, 0.5-14 m crest height band, WCAG HDR cap (0.34), and exact 0-byte reducedMotion freeze', () => {
    expect(classifyDuneSaltationGenerator(makeDesertRing({ generator: 'desert-dunes-v1' }))).toBe(
      'arid-rich',
    );
    expect(classifyDuneSaltationGenerator(makeDesertRing({ generator: 'mesa-buttes-v1' }))).toBe(
      'arid-rich',
    );
    for (const wetGen of [
      'glacial-icecap-v1',
      'coral-atoll-v1',
      'alpine-fjord-v1',
      'braided-delta-v1',
    ]) {
      expect(classifyDuneSaltationGenerator(makeDesertRing({ generator: wetGen }))).toBe(
        'non-arid',
      );
    }

    const ring = makeDesertRing();
    const view = makeView();
    const scratch = createDuneSaltationScratch();
    const out = makePackOut();

    packDuneSaltationInto(
      scratch,
      ring,
      view,
      8.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );

    expect(out.skip).toBe(false);
    expect(out.generatorMode).toBe('arid-rich');
    expect(out.streamerCount).toBeGreaterThan(10);
    expect(out.streamerCount).toBeLessThanOrEqual(DUNE_SALTATION_MAX_STREAMERS);
    expect(scratch.uniforms[1]).toBeCloseTo(DUNE_SALTATION_HDR_CAP, 5);

    // Every streamer skims strictly within 0.5..14.0 m above its dune crest!
    for (let i = 0; i < out.streamerCount; i++) {
      const st = scratch.streamers[i];
      expect(st).toBeDefined();
      if (!st) continue;
      const ts0 = Math.floor(floorMod(st.worldS, ring.circumferenceM) / TILE_BASE_M);
      const sOff = floorMod(st.worldS, ring.circumferenceM) - ts0 * TILE_BASE_M;
      const groundH = desertErgSampler(ring, ts0, sOff, st.worldU);
      const liftM = st.baseH - groundH;
      expect(liftM).toBeGreaterThanOrEqual(DUNE_SALTATION_MIN_LIFT_M - 1e-4);
      expect(liftM + st.heightM).toBeLessThanOrEqual(DUNE_SALTATION_MAX_HEIGHT_M + 1e-3);
    }

    // Exact 0-byte reducedMotion freeze across +75 s jump.
    const scratchA = createDuneSaltationScratch();
    const scratchB = createDuneSaltationScratch();
    const outA = makePackOut();
    const outB = makePackOut();
    packDuneSaltationInto(
      scratchA,
      ring,
      view,
      1.0,
      1280,
      720,
      true,
      true,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      outA,
      false,
    );
    packDuneSaltationInto(
      scratchB,
      ring,
      view,
      76.0,
      1280,
      720,
      true,
      true,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      outB,
      false,
    );
    expect(scratchA.uniforms[0]).toBe(DUNE_SALTATION_REDUCED_MOTION_TIME_S);
    expect(scratchB.uniforms[0]).toBe(DUNE_SALTATION_REDUCED_MOTION_TIME_S);
    expect(
      Buffer.from(scratchA.uniforms.buffer).equals(Buffer.from(scratchB.uniforms.buffer)),
    ).toBe(true);
    expect(
      Buffer.from(scratchA.instances.buffer).equals(Buffer.from(scratchB.instances.buffer)),
    ).toBe(true);
  });

  it('maintains wrap-safe seam continuity, hits 0-probe warm cache, and stays inside CPU budget', async () => {
    const ring = makeDesertRing();
    const scratch = createDuneSaltationScratch();
    const out = makePackOut();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const vBefore = makeView({ ts0: tilesAround - 1, s: TILE_BASE_M - 0.5 });
    const vAfter = makeView({ ts0: 0, s: 0.5 });

    packDuneSaltationInto(
      scratch,
      ring,
      vBefore,
      4.0,
      1920,
      1080,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.cacheHit).toBe(false);
    expect(out.probes).toBeGreaterThan(0);

    // Same cell warm frame -> exact 0 probes!
    packDuneSaltationInto(
      scratch,
      ring,
      vBefore,
      4.5,
      1920,
      1080,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );
    expect(out.cacheHit).toBe(true);
    expect(out.probes).toBe(0);

    // Cross circumference wrap seam: bounded finite ds values.
    packDuneSaltationInto(
      scratch,
      ring,
      vAfter,
      5.0,
      1920,
      1080,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.streamerCount).toBeGreaterThan(0);
    for (let i = 0; i < out.streamerCount; i++) {
      const ds = scratch.instances[i * DUNE_SALTATION_INSTANCE_FLOATS] ?? Number.NaN;
      expect(Number.isFinite(ds)).toBe(true);
      expect(Math.abs(ds)).toBeLessThanOrEqual(ring.circumferenceM * 0.5);
    }

    // Quality low cap.
    packDuneSaltationInto(
      scratch,
      ring,
      vAfter,
      5.2,
      1920,
      1080,
      true,
      false,
      'low',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );
    expect(out.streamerCount).toBeLessThanOrEqual(DUNE_SALTATION_LOW_MAX_STREAMERS);

    // Warm-frame CPU benchmark: target 0.15 ms; CI 10x guard = 1.5 ms per AGENTS.md rule 9.
    packDuneSaltationInto(
      scratch,
      ring,
      vBefore,
      6.0,
      1920,
      1080,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      out,
      false,
    );
    let step = 0;
    const budget = await measureBudget(
      () => {
        packDuneSaltationInto(
          scratch,
          ring,
          vBefore,
          6.0 + ++step * 0.016,
          1920,
          1080,
          true,
          false,
          'high',
          desertErgSampler,
          { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[dune-saltation] warm CPU packDuneSaltationInto: normalised=${budget.normalisedMs.toFixed(4)} ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('strictly excludes O-Neill Option B glass window strips (both center and tip) for even (6) and odd (3) bands', () => {
    for (const bands of [6, 3] as const) {
      const cyl = makeDesertRing({
        ends: 'caps',
        bands,
        radiusM: 3260,
        circumferenceM: 20_480,
        widthM: 8000,
      });
      const pairs = bands % 2 === 0 ? bands / 2 : bands;
      const landCenterS = cyl.circumferenceM * (0.25 / pairs);
      const winCenterS = cyl.circumferenceM * (0.75 / pairs);
      expect(isOneillWindowStrip(cyl, landCenterS / cyl.circumferenceM)).toBe(false);
      expect(isOneillWindowStrip(cyl, winCenterS / cyl.circumferenceM)).toBe(true);
      expect(isDuneSaltationInOneillWindow(cyl, landCenterS, landCenterS + 30)).toBe(false);
      expect(isDuneSaltationInOneillWindow(cyl, winCenterS, winCenterS + 30)).toBe(true);

      // On Land Strip -> populates streamers strictly inside Land Strip (both anchor & downwind tip).
      const scratch = createDuneSaltationScratch();
      const out = makePackOut();
      const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
      const landS = landCenterS - landTs0 * TILE_BASE_M;
      packDuneSaltationInto(
        scratch,
        cyl,
        makeView({ ts0: landTs0, s: landS, u: 0, h: 55 }),
        10.0,
        1280,
        720,
        true,
        false,
        'high',
        desertErgSampler,
        { sunDir: [0.8, 0.2, 0.56], sunVisible: 1.0, skyLight: 0.9 },
        out,
        false,
      );
      expect(out.skip).toBe(false);
      expect(out.streamerCount).toBeGreaterThan(0);

      for (let i = 0; i < out.streamerCount; i++) {
        const st = scratch.streamers[i];
        expect(st).toBeDefined();
        if (!st) continue;
        const tipS = floorMod(st.worldS + st.windS * st.lengthM, cyl.circumferenceM);
        expect(isDuneSaltationInOneillWindow(cyl, st.worldS, tipS)).toBe(false);
      }

      // Centered inside glass Window Strip -> 0 streamers (`no-dunes`).
      const winTs0 = Math.floor(winCenterS / TILE_BASE_M);
      const winS = winCenterS - winTs0 * TILE_BASE_M;
      packDuneSaltationInto(
        scratch,
        cyl,
        makeView({ ts0: winTs0, s: winS, u: 0, h: 55 }),
        10.0,
        1280,
        720,
        true,
        false,
        'high',
        desertErgSampler,
        { sunDir: [0.8, 0.2, 0.56], sunVisible: 1.0, skyLight: 0.9 },
        out,
        false,
      );
      expect(out.skip).toBe(true);
      expect(out.reason).toBe('no-dunes');
      expect(out.streamerCount).toBe(0);
    }
  });

  it('fast-skips non-arid generators, night, high-altitude (>320m AGL), vacuum, wrecked, inactive, zero-viewport, and ocean with 0 draws & 0 writeBuffers', async () => {
    const pass = new DuneSaltationPass({ heightSampler: desertErgSampler });
    const { device, writes } = makeFakeDevice({ f16: true });

    // 1. Non-arid generators
    for (const gen of [
      'glacial-icecap-v1',
      'coral-atoll-v1',
      'alpine-fjord-v1',
      'braided-delta-v1',
    ]) {
      await pass.init(device, makeDesertRing({ generator: gen }));
      expect(pass.usedF16).toBe(true);
      pass.encode(makeFakeContext({}).ctx);
      expect(pass.lastSkipReason).toBe('non-arid');
      expect(pass.lastDrawCalls).toBe(0);
    }

    // 2. Vacuum
    await pass.init(
      device,
      makeDesertRing({ atmosphere: { density: 0.01, tintRGB: [0.5, 0.7, 1], haze: 0 } }),
    );
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Wrecked
    await pass.init(device, makeDesertRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Night
    pass.setRing(makeDesertRing());
    pass.setDebugOverride({ sunDir: [0, 0, -0.5], sunVisible: 0.0, skyLight: 0.02 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. High-altitude (> 320 m AGL)
    pass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });
    pass.encode(makeFakeContext({ view: { h: 460 } }).ctx);
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. Inactive & zero-viewport
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    // 7. Open ocean (no dry dunes)
    pass.setHeightSampler(oceanSampler);
    pass.encode(makeFakeContext({ view: { h: 30 } }).ctx);
    expect(pass.lastSkipReason).toBe('no-dunes');
    expect(pass.lastDrawCalls).toBe(0);

    expect(writes.length).toBe(0);
    pass.destroy();
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA dynres viewport, falls back standalone, and cancels stale async init', async () => {
    const pass = new DuneSaltationPass({ heightSampler: desertErgSampler });
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeDesertRing());
    pass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });

    const coalesced = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedDepth: true,
    });
    pass.encode(coalesced.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastStreamerCount).toBeGreaterThan(0);
    expect(coalesced.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(coalesced.sharedDraws).toEqual([[6, pass.lastStreamerCount]]);
    expect(writes.length).toBe(2);

    const standalone = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedDepth: false,
      sharedReadOnlyDepth: false,
    });
    pass.encode(standalone.ctx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writes.length).toBe(2);
    expect(standalone.standaloneViewports).toEqual([[0, 0, 640, 360]]);
    expect(standalone.standalonePass.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(standalone.standaloneDraws).toEqual([[6, pass.lastStreamerCount]]);

    // Full [0, 1) PRNG spread across streamer attributes (guards against 256x shift collapse, #3037).
    const spreadScratch = createDuneSaltationScratch();
    const spreadOut = makePackOut();
    packDuneSaltationInto(
      spreadScratch,
      makeDesertRing(),
      makeView({ ts0: 120, s: 16, u: 0, h: 62 }),
      8.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      { sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 },
      spreadOut,
      false,
    );
    expect(spreadOut.streamerCount).toBeGreaterThanOrEqual(24);
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let minWarmth = Number.POSITIVE_INFINITY;
    let maxWarmth = Number.NEGATIVE_INFINITY;
    let minSpeed = Number.POSITIVE_INFINITY;
    let maxSpeed = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < spreadOut.streamerCount; i++) {
      const s = spreadScratch.streamers[i];
      if (!s) continue;
      if (s.heightM < minH) minH = s.heightM;
      if (s.heightM > maxH) maxH = s.heightM;
      if (s.warmth < minWarmth) minWarmth = s.warmth;
      if (s.warmth > maxWarmth) maxWarmth = s.warmth;
      if (s.speedScale < minSpeed) minSpeed = s.speedScale;
      if (s.speedScale > maxSpeed) maxSpeed = s.speedScale;
      if (s.phase01 < minPhase) minPhase = s.phase01;
      if (s.phase01 > maxPhase) maxPhase = s.phase01;
    }
    expect(maxH - minH).toBeGreaterThan(4.5);
    expect(maxH).toBeGreaterThan(8.5);
    expect(maxWarmth - minWarmth).toBeGreaterThan(0.45);
    expect(maxWarmth).toBeGreaterThan(0.85);
    expect(maxSpeed - minSpeed).toBeGreaterThan(0.4);
    expect(maxPhase - minPhase).toBeGreaterThan(0.7);

    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeDesertRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to sync createRenderPipeline, coalesces without standalone views, and guards missing beginRenderPass before writeBuffer', async () => {
    const writes: number[] = [];
    const createRenderPipeline = vi.fn(() => ({ id: 'sync-ds' }));
    const syncDevice = {
      features: { has: () => false },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: (_b: unknown, _o: number, _d: ArrayBufferLike, _so: number, len?: number) => {
          writes.push(len ?? 0);
        },
      },
    } as unknown as GPUDevice;

    const pass = new DuneSaltationPass({ heightSampler: desertErgSampler });
    await pass.init(syncDevice, makeDesertRing());
    expect(createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(pass.usedF16).toBe(false);
    expect(DUNE_SALTATION_SHADER_WGSL).toContain('dsSin4Turns(');
    expect(DUNE_SALTATION_SHADER_WGSL).toContain('waveTurns: vec4<f32>');
    expect(DUNE_SALTATION_SHADER_WGSL).not.toContain('discard;');
    expect(buildDuneSaltationShaderWgsl(true)).toContain('dsvec3');

    // 1. Coalesces into readOnlyDepth sharedColorPass without standalone colorView/depthView/encoder.
    const sharedViewport = vi.fn();
    const sharedDraw = vi.fn();
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 8.0,
      dtS: 1 / 60,
      quality: 'high',
      targets: { internalWidth: 640, internalHeight: 360 },
      frameUniforms: {} as GPUBuffer,
      view: {
        tick: 1,
        tickTimeMs: 0,
        timeS: 8.0,
        ...makeView(),
        prevTs0: 120,
        prevS: 16,
        prevU: 0,
        prevH: 58,
        lookConsumedX: 0,
        lookConsumedY: 0,
        mode: 1,
      },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(writes.length).toBe(2);

    // 2. Non-coalesced encoder missing beginRenderPass skips before writeBuffer.
    writes.length = 0;
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 9.0,
      dtS: 1 / 60,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {},
      view: {
        tick: 2,
        tickTimeMs: 0,
        timeS: 9.0,
        ...makeView(),
        prevTs0: 120,
        prevS: 16,
        prevU: 0,
        prevH: 58,
        lookConsumedX: 0,
        lookConsumedY: 0,
        mode: 1,
      },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes.length).toBe(0);

    pass.destroy();
  });

  it('hardens Option B band counts, ts0=1e305 overflow wrap, f16->f32 fallback, and Metal-3 WGSL safety', async () => {
    const ring = makeDesertRing();
    const cylDefault: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
      radiusM: 3_260,
    };
    expect(duneSaltationOneillBandPairCount(cylDefault)).toBe(3);
    expect(duneSaltationOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);
    expect(duneSaltationOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(duneSaltationOneillBandPairCount({ ...cylDefault, bands: 30 })).toBe(12);

    const extremeS = wrapDuneSaltationAbsS({ ts0: 1e305, s: 23.5 }, ring.circumferenceM);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapDuneSaltationAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // Trimmed lowercase 'wrecked' skips cleanly.
    const scratch = createDuneSaltationScratch();
    const out = makePackOut();
    packDuneSaltationInto(
      scratch,
      makeDesertRing({ condition: '  WRECKED ' as unknown as RingSpec['condition'] }),
      makeView(),
      8.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      out,
      false,
    );
    expect(out.reason).toBe('wrecked');

    // shader-f16 compile failure cleanly falls back to f32.
    let attempts = 0;
    const f16FallbackDevice = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('injected f16 compile failure');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    const pass = new DuneSaltationPass();
    await pass.init(f16FallbackDevice, ring);
    expect(attempts).toBe(2);
    expect(pass.usedF16).toBe(false);
    pass.destroy();

    for (const src of [DUNE_SALTATION_SHADER_WGSL, DUNE_SALTATION_SHADER_F16_WGSL]) {
      expect(src).toContain('clampDuneSaltationHdr(');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toContain('discard;');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
    }
  });
});
