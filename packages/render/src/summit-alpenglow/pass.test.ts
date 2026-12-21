import { type FrameContext, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createSummitAlpenglowPass, {
  buildSummitAlpenglowShaderWgsl,
  flag,
  SUMMIT_ALPENGLOW_SHADER_F16_WGSL,
  SUMMIT_ALPENGLOW_SHADER_WGSL,
  SummitAlpenglowPass,
} from './pass.ts';
import {
  computeSummitAlpenglowTwilightWeight,
  createSummitAlpenglowScratch,
  isSummitAlpenglowInOneillWindow,
  packSummitAlpenglowInto,
  SUMMIT_ALPENGLOW_FLAG,
  SUMMIT_ALPENGLOW_HDR_CAP,
  SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
  SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS,
  SUMMIT_ALPENGLOW_MAX_SUMMITS,
  SUMMIT_ALPENGLOW_MIN_ELEV_M,
  SUMMIT_ALPENGLOW_PASS_ORDER,
  type SummitAlpenglowPackResult,
  type SummitAlpenglowViewInput,
  type SummitHeightSampler,
  wrapSummitAlpenglowAbsS,
} from './placement.ts';

function makeAlpineRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0xa19e1060n,
    generator: 'alpine-fjord-v1',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

/** Deterministic prominent alpine peak array (`240 m` spacing, `580 m` summits) for reliable summit tests. */
const alpinePeaksSampler: SummitHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 240) - 120;
  const lu = floorMod(uM + 120, 240) - 120;
  return 110 + 470 * Math.exp(-(ls * ls + lu * lu) / (2 * 65 * 65));
};

/** Flat lowland valley (`< 340 m`) for `no-summits` skip test. */
const flatValleySampler: SummitHeightSampler = () => 60;

function makeView(overrides: Partial<SummitAlpenglowViewInput> = {}): SummitAlpenglowViewInput {
  return {
    ts0: 20,
    s: 10.0,
    u: 0,
    h: 220,
    yaw: 0,
    pitch: 0.14,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): SummitAlpenglowPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    summitCount: 0,
    cacheHit: false,
    probes: 0,
    sunElevRad: 0,
    twilightWeight: 0,
  };
}

function makeFakeDevice(opts: { f16?: boolean; failF16Compile?: boolean; delayMs?: number } = {}) {
  const writes: { buffer: unknown; byteLength: number }[] = [];
  const destroyedBuffers: unknown[] = [];
  let bufferId = 0;

  const device = {
    features: {
      has: (name: string) => (name === 'shader-f16' ? Boolean(opts.f16) : false),
    },
    createShaderModule: vi.fn((desc: { label?: string; code: string }) => {
      if (opts.failF16Compile && desc.code.includes('enable f16;')) {
        throw new Error('simulated f16 compile failure');
      }
      return {
        label: desc.label,
        code: desc.code,
      };
    }),
    createBindGroupLayout: vi.fn(() => ({ id: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ id: 'pl' })),
    createRenderPipeline: vi.fn((desc: unknown) => ({ id: 'pipeline', desc })),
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
  view?: Partial<SummitAlpenglowViewInput>;
}) {
  const sharedDraws: [number, number][] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: [number, number][] = [];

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

  const standaloneViewports: number[][] = [];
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
    timeS: opts.timeS ?? 6.0,
    dtS: 1 / 60,
    quality: opts.quality ?? 'high',
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    view: {
      tick: 1,
      tickTimeMs: 0,
      timeS: opts.timeS ?? 6.0,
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
  };
}

describe('SummitAlpenglowPass', () => {
  it('auto-discovers behind ?flags=summit-alpenglow at unused order 384 (PASS_ORDER.clouds + 74)', () => {
    expect(flag).toBe(SUMMIT_ALPENGLOW_FLAG);
    expect(SUMMIT_ALPENGLOW_PASS_ORDER).toBe(PASS_ORDER.clouds + 74);
    expect(SUMMIT_ALPENGLOW_PASS_ORDER).toBe(384);
    expect(SUMMIT_ALPENGLOW_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 73);
    expect(SUMMIT_ALPENGLOW_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'summit-alpenglow', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'summit-alpenglow')).toBe(false);
    expect(
      enabledPasses(all, new Set([SUMMIT_ALPENGLOW_FLAG])).some((p) => p.id === 'summit-alpenglow'),
    ).toBe(true);

    const created = createSummitAlpenglowPass();
    expect(created.name).toBe('summit-alpenglow');
    expect(created.order).toBe(SUMMIT_ALPENGLOW_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with zero power calls, zero derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildSummitAlpenglowShaderWgsl(false);
    const f16 = buildSummitAlpenglowShaderWgsl(true);

    expect(f32).toBe(SUMMIT_ALPENGLOW_SHADER_WGSL);
    expect(f16).toBe(SUMMIT_ALPENGLOW_SHADER_F16_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).toContain('fn clampSummitAlpenglowHdr(');
      expect(src).toContain('smoothstep(0.0, 0.24, min(u, 1.0 - u))');
      expect(src).toContain('smoothstep(0.0, 0.22, min(v, 1.0 - v))');
      expect(src).toContain('@interpolate(flat, either) summitMeta: savec4');
      expect(src).not.toContain('discard;');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);

      const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
      let match: RegExpExecArray | null = re.exec(src);
      let checked = 0;
      while (match) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
        checked++;
        match = re.exec(src);
      }
      expect(checked).toBeGreaterThanOrEqual(2);
    }
  });

  it('activates strictly on high summits (>=340m) across twilight [-0.09, +0.18], enforces HDR cap (0.28), and freezes 0-byte under reducedMotion', () => {
    expect(computeSummitAlpenglowTwilightWeight(-0.12)).toBe(0);
    expect(computeSummitAlpenglowTwilightWeight(0.02)).toBeGreaterThan(0.9);
    expect(computeSummitAlpenglowTwilightWeight(0.24)).toBe(0);

    const ring = makeAlpineRing();
    const view = makeView();
    const scratch = createSummitAlpenglowScratch();
    const out = makePackOut();

    packSummitAlpenglowInto(
      scratch,
      ring,
      view,
      8.0,
      1280,
      720,
      true,
      false,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.summitCount).toBeGreaterThan(8);
    expect(out.summitCount).toBeLessThanOrEqual(SUMMIT_ALPENGLOW_MAX_SUMMITS);
    expect(scratch.uniforms[1]).toBeCloseTo(SUMMIT_ALPENGLOW_HDR_CAP, 5);

    for (let i = 0; i < out.summitCount; i++) {
      const s = scratch.summits[i];
      expect(s).toBeDefined();
      if (!s) continue;
      expect(s.summitH).toBeGreaterThanOrEqual(SUMMIT_ALPENGLOW_MIN_ELEV_M);
    }

    // Exact 0-byte reducedMotion freeze across +65 s jump.
    const scratchA = createSummitAlpenglowScratch();
    const scratchB = createSummitAlpenglowScratch();
    const outA = makePackOut();
    const outB = makePackOut();
    packSummitAlpenglowInto(
      scratchA,
      ring,
      view,
      1.0,
      1280,
      720,
      true,
      true,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      outA,
      false,
    );
    packSummitAlpenglowInto(
      scratchB,
      ring,
      view,
      66.0,
      1280,
      720,
      true,
      true,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      outB,
      false,
    );
    expect(scratchA.uniforms[0]).toBe(0);
    expect(scratchB.uniforms[0]).toBe(0);
    expect(
      Buffer.from(scratchA.uniforms.buffer).equals(Buffer.from(scratchB.uniforms.buffer)),
    ).toBe(true);
    expect(
      Buffer.from(scratchA.instances.buffer).equals(Buffer.from(scratchB.instances.buffer)),
    ).toBe(true);

    // Overflow-safe wrapSummitAlpenglowAbsS stays finite at ts0 = 1e305 and normalizes -0 -> 0.
    const wrappedHuge = wrapSummitAlpenglowAbsS({ ts0: 1e305, s: 42.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapSummitAlpenglowAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(
      true,
    );
  });

  it('maintains wrap-safe seam continuity, hits 0-probe warm cache, and stays well inside CPU budget', async () => {
    const ring = makeAlpineRing();
    const scratch = createSummitAlpenglowScratch();
    const out = makePackOut();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const vBefore = makeView({ ts0: tilesAround - 1, s: TILE_BASE_M - 0.5 });
    const vAfter = makeView({ ts0: 0, s: 0.5 });

    packSummitAlpenglowInto(
      scratch,
      ring,
      vBefore,
      4.0,
      1920,
      1080,
      true,
      false,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.cacheHit).toBe(false);
    expect(out.probes).toBeGreaterThan(0);

    // Same cell warm frame -> exact 0 probes!
    packSummitAlpenglowInto(
      scratch,
      ring,
      vBefore,
      4.5,
      1920,
      1080,
      true,
      false,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    expect(out.cacheHit).toBe(true);
    expect(out.probes).toBe(0);

    // Cross wrap seam: bounded finite ds.
    packSummitAlpenglowInto(
      scratch,
      ring,
      vAfter,
      5.0,
      1920,
      1080,
      true,
      false,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.summitCount).toBeGreaterThan(0);
    for (let i = 0; i < out.summitCount; i++) {
      const ds = scratch.instances[i * SUMMIT_ALPENGLOW_INSTANCE_FLOATS] ?? Number.NaN;
      expect(Number.isFinite(ds)).toBe(true);
      expect(Math.abs(ds)).toBeLessThanOrEqual(ring.circumferenceM * 0.5);
    }

    // Quality low cap.
    packSummitAlpenglowInto(
      scratch,
      ring,
      vAfter,
      5.2,
      1920,
      1080,
      true,
      false,
      'low',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    expect(out.summitCount).toBeLessThanOrEqual(SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS);

    // Warm-frame CPU benchmark: target 0.15 ms; CI 10x guard = 1.5 ms per AGENTS.md rule 9.
    packSummitAlpenglowInto(
      scratch,
      ring,
      vBefore,
      6.0,
      1920,
      1080,
      true,
      false,
      'high',
      alpinePeaksSampler,
      { sunDir: [0.998, 0.05, 0.02] },
      out,
      false,
    );
    let step = 0;
    const budget = await measureBudget(
      () => {
        packSummitAlpenglowInto(
          scratch,
          ring,
          vBefore,
          6.0 + ++step * 0.016,
          1920,
          1080,
          true,
          false,
          'high',
          alpinePeaksSampler,
          { sunDir: [0.998, 0.05, 0.02] },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[summit-alpenglow] warm CPU packSummitAlpenglowInto: normalised=${budget.normalisedMs.toFixed(4)} ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('strictly excludes O-Neill Option B glass window strips for both even (6) and odd (3) bands', () => {
    for (const bands of [6, 3] as const) {
      const cyl = makeAlpineRing({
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
      expect(isSummitAlpenglowInOneillWindow(cyl, landCenterS, 120)).toBe(false);
      expect(isSummitAlpenglowInOneillWindow(cyl, winCenterS, 120)).toBe(true);

      const scratch = createSummitAlpenglowScratch();
      const out = makePackOut();
      const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
      const landS = landCenterS - landTs0 * TILE_BASE_M;
      packSummitAlpenglowInto(
        scratch,
        cyl,
        makeView({ ts0: landTs0, s: landS, u: 0, h: 220 }),
        8.0,
        1280,
        720,
        true,
        false,
        'high',
        alpinePeaksSampler,
        { sunDir: [0.998, 0.05, 0.02] },
        out,
        false,
      );
      expect(out.skip).toBe(false);
      expect(out.summitCount).toBeGreaterThan(0);

      for (let i = 0; i < out.summitCount; i++) {
        const s = scratch.summits[i];
        expect(s).toBeDefined();
        if (!s) continue;
        expect(isSummitAlpenglowInOneillWindow(cyl, s.worldS, s.halfWidthM)).toBe(false);
      }
    }
  });

  it('fast-skips midday (>0.18), deep-night (<-0.09), vacuum, wrecked, inactive, zero-viewport, and flat lowland with 0 draws & 0 writeBuffers', async () => {
    const pass = new SummitAlpenglowPass({ heightSampler: alpinePeaksSampler });
    const { device, writes } = makeFakeDevice({ f16: true });

    await pass.init(device, makeAlpineRing());
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);

    // 1. Midday (> 0.18 rad)
    pass.setDebugOverride({ sunDir: [0.8, 0.2, 0.56] });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('midday');
    expect(pass.lastDrawCalls).toBe(0);

    // 2. Deep-night (< -0.09 rad)
    pass.setDebugOverride({ sunDir: [0.95, 0, -0.3] });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Vacuum & wrecked
    pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });
    pass.setRing(makeAlpineRing({ atmosphere: { density: 0.01, tintRGB: [0, 0, 0], haze: 0 } }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setRing(makeAlpineRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Inactive & zero-viewport
    pass.setRing(makeAlpineRing());
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Flat lowland (< 340 m) -> no-summits
    pass.setHeightSampler(flatValleySampler);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('no-summits');
    expect(pass.lastDrawCalls).toBe(0);

    expect(writes.length).toBe(0);
    pass.destroy();
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA dynres viewport, falls back standalone, and cancels stale async init', async () => {
    const pass = new SummitAlpenglowPass({ heightSampler: alpinePeaksSampler });
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeAlpineRing());
    pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });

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
    expect(pass.lastSummitCount).toBeGreaterThan(0);
    expect(coalesced.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(coalesced.sharedDraws).toEqual([[6, pass.lastSummitCount]]);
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
    expect(standalone.standaloneViewports).toEqual([[0, 0, 640, 360]]);
    expect(standalone.standaloneDraws).toEqual([[6, pass.lastSummitCount]]);

    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeAlpineRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(2);
  });

  it('skips 0 writeBuffers/draws before standalone target/context failures and supports sync pipeline fallback', async () => {
    const { device, writes } = makeFakeDevice({ f16: false });
    const syncDevice = {
      ...device,
      createRenderPipelineAsync: undefined,
      createRenderPipeline: vi.fn((desc: unknown) => ({ id: 'sync-pipeline', desc })),
    } as unknown as GPUDevice;

    const pass = new SummitAlpenglowPass({ heightSampler: alpinePeaksSampler });
    await pass.init(syncDevice, makeAlpineRing());
    pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });

    const missingColor = makeFakeContext({ sharedDepth: false }).ctx;
    (missingColor as { colorView: unknown }).colorView = null;
    pass.encode(missingColor);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes.length).toBe(0);

    const badEncoder = makeFakeContext({ sharedDepth: false }).ctx;
    (badEncoder as { encoder: unknown }).encoder = {};
    pass.encode(badEncoder);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes.length).toBe(0);

    const missingFrameUniforms = makeFakeContext({ sharedDepth: true }).ctx;
    (missingFrameUniforms as { frameUniforms: unknown }).frameUniforms = null;
    pass.encode(missingFrameUniforms);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes.length).toBe(0);

    const roCoalesced = makeFakeContext({
      sharedDepth: false,
      sharedReadOnlyDepth: true,
    });
    expect(roCoalesced.ctx).toBeDefined();
    pass.encode(roCoalesced.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writes.length).toBe(2);

    // Steady-state reducedMotion skips both uniform & instance uploads (0 bytes).
    pass.setReducedMotion(true);
    pass.encode(makeFakeContext({ sharedDepth: false, sharedReadOnlyDepth: true, timeS: 10 }).ctx);
    const writesAfterFirstFrozen = writes.length;
    pass.encode(makeFakeContext({ sharedDepth: false, sharedReadOnlyDepth: true, timeS: 90 }).ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writes.length).toBe(writesAfterFirstFrozen);
    pass.setReducedMotion(false);

    // shader-f16 -> f32 compile fallback degrades cleanly.
    const fallbackMock = makeFakeDevice({ f16: true, failF16Compile: true });
    const fallbackPass = new SummitAlpenglowPass({ heightSampler: alpinePeaksSampler });
    await fallbackPass.init(fallbackMock.device, makeAlpineRing());
    expect(fallbackPass.usedF16).toBe(false);
    fallbackPass.destroy();

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('produces independent, decorrelated 24-bit PRNG spread across summit attributes (#3058 / #3145)', () => {
    const scratch = createSummitAlpenglowScratch();
    const out = makePackOut();
    const view = makeView({ s: 1200, u: 0, h: 120 });
    const halfWs = new Set<number>();
    const phases = new Set<number>();
    const crimsons = new Set<number>();
    let total = 0;

    for (let sIdx = 0; sIdx < 24; sIdx++) {
      const ring = makeAlpineRing({ seed: BigInt(9001 + sIdx * 97) });
      packSummitAlpenglowInto(
        scratch,
        ring,
        view,
        4.0,
        1920,
        1080,
        true,
        false,
        'high',
        alpinePeaksSampler,
        { sunDir: [0.998, 0.05, 0.02] },
        out,
        false,
      );
      for (let i = 0; i < out.summitCount; i++) {
        const base = i * SUMMIT_ALPENGLOW_INSTANCE_FLOATS;
        const hw = scratch.instances[base + 4] ?? 0;
        const ph = scratch.instances[base + 6] ?? 0;
        const cr = scratch.instances[base + 8] ?? 0;
        halfWs.add(hw);
        crimsons.add(cr);
        phases.add(ph);
        total++;
      }
    }

    expect(total).toBeGreaterThan(24);
    expect(halfWs.size).toBe(total);
    expect(phases.size).toBe(total);
    expect(crimsons.size).toBe(total);
  });
});
