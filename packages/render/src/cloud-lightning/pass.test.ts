import { readFileSync } from 'node:fs';
import { type FrameContext, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createCloudLightningPass, {
  buildCloudLightningShaderWgsl,
  CLOUD_LIGHTNING_SHADER_F16_WGSL,
  CLOUD_LIGHTNING_SHADER_WGSL,
  CloudLightningPass,
  flag,
} from './pass.ts';
import {
  CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC,
  CLOUD_LIGHTNING_FLAG,
  CLOUD_LIGHTNING_HDR_CAP,
  CLOUD_LIGHTNING_INSTANCE_FLOATS,
  CLOUD_LIGHTNING_LOW_MAX_CELLS,
  CLOUD_LIGHTNING_MAX_CELLS,
  CLOUD_LIGHTNING_MAX_FREQ_HZ,
  CLOUD_LIGHTNING_MIN_FREQ_HZ,
  CLOUD_LIGHTNING_PASS_ORDER,
  CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S,
  type CloudLightningPackResult,
  type CloudLightningViewInput,
  cloudLightningCeilingM,
  cloudLightningOneillBandPairCount,
  createCloudLightningScratch,
  isCloudLightningInOneillWindow,
  isCloudLightningPosInOneillWindow,
  packCloudLightningInto,
  wrapCloudLightningAbsS,
} from './placement.ts';

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x7109c1a5n,
    oceanFraction: 0.55,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.35 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: 3 | 6): RingSpec {
  return makeRing({
    ends: 'caps',
    bands,
    radiusM: 3260,
    circumferenceM: 20_480,
    widthM: 8000,
    oceanFraction: 0.52,
  });
}

function makeView(overrides: Partial<CloudLightningViewInput> = {}): CloudLightningViewInput {
  return {
    ts0: 256,
    s: 12.5,
    u: 0,
    h: 120,
    yaw: 0,
    pitch: 0.14,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): CloudLightningPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    cellCount: 0,
    cacheHit: false,
    cellsScanned: 0,
    stormActivity: 0,
    visibilityGain: 0,
    ceilingAltM: 0,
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
  view?: Partial<CloudLightningViewInput>;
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
    timeS: opts.timeS ?? 12.5,
    dtS: 1 / 60,
    quality: opts.quality ?? 'high',
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    view: {
      tick: 1,
      tickTimeMs: 0,
      timeS: opts.timeS ?? 12.5,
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

describe('CloudLightningPass', () => {
  it('auto-discovers behind ?flags=cloud-lightning at unused order 426 (PASS_ORDER.clouds + 116)', () => {
    expect(flag).toBe(CLOUD_LIGHTNING_FLAG);
    expect(CLOUD_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 116);
    expect(CLOUD_LIGHTNING_PASS_ORDER).toBe(426);
    expect(CLOUD_LIGHTNING_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 115);
    expect(CLOUD_LIGHTNING_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'cloud-lightning', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-lightning')).toBe(false);
    expect(
      enabledPasses(all, new Set([CLOUD_LIGHTNING_FLAG])).some((p) => p.id === 'cloud-lightning'),
    ).toBe(true);

    const created = createCloudLightningPass();
    expect(created.name).toBe('cloud-lightning');
    expect(created.order).toBe(CLOUD_LIGHTNING_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with zero power calls, zero derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildCloudLightningShaderWgsl(false);
    const f16 = buildCloudLightningShaderWgsl(true);

    expect(f32).toBe(CLOUD_LIGHTNING_SHADER_WGSL);
    expect(f16).toBe(CLOUD_LIGHTNING_SHADER_F16_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    const rawBody = readFileSync(new URL('./cloud-lightning.wgsl', import.meta.url), 'utf8');
    expect(rawBody).not.toMatch(/\bdiscard\b/);
    expect(rawBody).toContain('fn clampCloudLightningHdr(');
    expect(rawBody).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);

    for (const src of [f32, f16]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);

      // Check every numeric literal smoothstep(e0, e1, ...) strictly satisfies e0 < e1.
      const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
      let match: RegExpExecArray | null = re.exec(src);
      let checked = 0;
      while (match) {
        const lo = Number(match[1]);
        const hi = Number(match[2]);
        expect(lo).toBeLessThan(hi);
        checked++;
        match = re.exec(src);
      }
      expect(checked).toBeGreaterThanOrEqual(4);
    }
  });

  it('enforces WCAG 2.3.1 slow swell frequencies (<= 0.35 Hz), HDR cap (<= 0.34), and exact 0-byte reducedMotion freeze', () => {
    const ring = makeRing();
    const view = makeView();
    const scratch = createCloudLightningScratch();
    const out = makePackOut();

    packCloudLightningInto(
      scratch,
      ring,
      view,
      10.0,
      1280,
      720,
      true,
      false,
      'high',
      { skyLight: 0.08, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.cellCount).toBeGreaterThan(0);
    expect(out.cellCount).toBeLessThanOrEqual(CLOUD_LIGHTNING_MAX_CELLS);
    expect(scratch.uniforms[1]).toBeCloseTo(CLOUD_LIGHTNING_HDR_CAP, 5);
    expect(scratch.uniforms[7]).toBeCloseTo(CLOUD_LIGHTNING_MAX_FREQ_HZ, 5);

    for (let i = 0; i < out.cellCount; i++) {
      const off = i * CLOUD_LIGHTNING_INSTANCE_FLOATS;
      const freqHz = scratch.instances[off + 6] ?? 0;
      expect(freqHz).toBeGreaterThanOrEqual(CLOUD_LIGHTNING_MIN_FREQ_HZ);
      expect(freqHz).toBeLessThanOrEqual(CLOUD_LIGHTNING_MAX_FREQ_HZ);
    }

    // Reduced-motion exact 0-byte freeze across large time jump.
    const scratchA = createCloudLightningScratch();
    const scratchB = createCloudLightningScratch();
    const outA = makePackOut();
    const outB = makePackOut();
    packCloudLightningInto(
      scratchA,
      ring,
      view,
      1.0,
      1280,
      720,
      true,
      true,
      'high',
      { skyLight: 0.08, sunVisible: 0.0 },
      outA,
      false,
    );
    packCloudLightningInto(
      scratchB,
      ring,
      view,
      123.75,
      1280,
      720,
      true,
      true,
      'high',
      { skyLight: 0.08, sunVisible: 0.0 },
      outB,
      false,
    );
    expect(outA.cellCount).toBe(outB.cellCount);
    expect(scratchA.uniforms[0]).toBe(CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S);
    expect(scratchB.uniforms[0]).toBe(CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S);
    expect(
      Buffer.from(scratchA.uniforms.buffer).equals(Buffer.from(scratchB.uniforms.buffer)),
    ).toBe(true);
    expect(
      Buffer.from(scratchA.instances.buffer).equals(Buffer.from(scratchB.instances.buffer)),
    ).toBe(true);
  });

  it('maintains wrap-safe seam continuity, hits 0-scan warm cache, and stays well inside CPU budget', async () => {
    const ring = makeRing();
    const scratch = createCloudLightningScratch();
    const out = makePackOut();

    // Seam test: just below circumferenceM vs just above 0.
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const vBefore = makeView({ ts0: tilesAround - 1, s: TILE_BASE_M - 0.5 });
    const vAfter = makeView({ ts0: 0, s: 0.5 });

    packCloudLightningInto(
      scratch,
      ring,
      vBefore,
      5.0,
      1920,
      1080,
      true,
      false,
      'high',
      { skyLight: 0.1, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.cacheHit).toBe(false);
    expect(out.cellsScanned).toBeGreaterThan(0);
    const countBefore = out.cellCount;

    // Same cell warm frame -> 0 scans!
    packCloudLightningInto(
      scratch,
      ring,
      vBefore,
      5.5,
      1920,
      1080,
      true,
      false,
      'high',
      { skyLight: 0.1, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.cacheHit).toBe(true);
    expect(out.cellsScanned).toBe(0);
    expect(out.cellCount).toBe(countBefore);

    // Cross the wrap seam (1 m step): cell count remains valid and non-zero with bounded finite ds.
    packCloudLightningInto(
      scratch,
      ring,
      vAfter,
      6.0,
      1920,
      1080,
      true,
      false,
      'high',
      { skyLight: 0.1, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.cellCount).toBeGreaterThan(0);
    for (let i = 0; i < out.cellCount; i++) {
      const ds = scratch.instances[i * CLOUD_LIGHTNING_INSTANCE_FLOATS] ?? Number.NaN;
      expect(Number.isFinite(ds)).toBe(true);
      expect(Math.abs(ds)).toBeLessThanOrEqual(ring.circumferenceM * 0.5);
    }

    // Quality low caps instance count <= CLOUD_LIGHTNING_LOW_MAX_CELLS.
    packCloudLightningInto(
      scratch,
      ring,
      vAfter,
      6.2,
      1920,
      1080,
      true,
      false,
      'low',
      { skyLight: 0.1, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.cellCount).toBeLessThanOrEqual(CLOUD_LIGHTNING_LOW_MAX_CELLS);

    // Warm-frame CPU benchmark via measureBudget: target 0.15 ms/frame; 10x guard = 1.5 ms per AGENTS.md rule 9.
    packCloudLightningInto(
      scratch,
      ring,
      vBefore,
      7.0,
      1920,
      1080,
      true,
      false,
      'high',
      { skyLight: 0.1, sunVisible: 0.0 },
      out,
      false,
    );
    let step = 0;
    const budget = await measureBudget(
      () => {
        packCloudLightningInto(
          scratch,
          ring,
          vBefore,
          7.0 + ++step * 0.016,
          1920,
          1080,
          true,
          false,
          'high',
          { skyLight: 0.1, sunVisible: 0.0 },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[cloud-lightning] warm CPU packCloudLightningInto: normalised=${budget.normalisedMs.toFixed(4)} ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('clamps closed O-Neill cylinder ceiling <= 0.55 * R and excludes Option B window strips for even (6) and odd (3) bands', () => {
    for (const bands of [6, 3] as const) {
      const cyl = makeOneillRing(bands);
      const ceilingM = cloudLightningCeilingM(cyl);
      expect(ceilingM).toBeLessThanOrEqual(
        cyl.radiusM * CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC + 1e-6,
      );

      // Verify predicate directly at Land Strip center vs Window Strip center.
      const pairs = bands % 2 === 0 ? bands / 2 : bands;
      const landCenterS = cyl.circumferenceM * (0.25 / pairs);
      const winCenterS = cyl.circumferenceM * (0.75 / pairs);
      expect(isOneillWindowStrip(cyl, landCenterS / cyl.circumferenceM)).toBe(false);
      expect(isOneillWindowStrip(cyl, winCenterS / cyl.circumferenceM)).toBe(true);
      expect(isCloudLightningInOneillWindow(cyl, landCenterS, 120)).toBe(false);
      expect(isCloudLightningInOneillWindow(cyl, winCenterS, 120)).toBe(true);

      const scratch = createCloudLightningScratch();
      const out = makePackOut();
      const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
      const landS = landCenterS - landTs0 * TILE_BASE_M;
      packCloudLightningInto(
        scratch,
        cyl,
        makeView({ ts0: landTs0, s: landS, u: 0, h: 60 }),
        14.0,
        1280,
        720,
        true,
        false,
        'high',
        { skyLight: 0.1, sunVisible: 0.0, stormActivity: 0.85 },
        out,
        false,
      );

      expect(out.skip).toBe(false);
      expect(out.cellCount).toBeGreaterThan(0);

      for (let i = 0; i < out.cellCount; i++) {
        const cell = scratch.cells[i];
        expect(cell).toBeDefined();
        if (!cell) continue;
        // Ceiling invariant: top of anvil strictly <= 0.55 * R.
        expect(cell.centerAltM + cell.halfHeightM).toBeLessThanOrEqual(ceilingM + 1e-3);
        // Option B invariant: neither center nor edges fall inside a glass window strip.
        expect(isCloudLightningInOneillWindow(cyl, cell.worldS, cell.halfWidthM)).toBe(false);
      }
    }
  });

  it('fast-skips vacuum, wrecked, inactive, zero-viewport, and clear-arid midday with 0 draws and 0 writeBuffers', async () => {
    const pass = new CloudLightningPass();
    const { device, writes } = makeFakeDevice({ f16: true });

    // 1. Vacuum (density <= 0.02)
    await pass.init(
      device,
      makeRing({ atmosphere: { density: 0.01, tintRGB: [0.5, 0.7, 1], haze: 0 } }),
    );
    expect(pass.usedF16).toBe(true);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 2. Wrecked
    await pass.init(device, makeRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Clear-arid desert midday
    await pass.init(
      device,
      makeRing({
        oceanFraction: 0.01,
        atmosphere: { density: 1.0, tintRGB: [0.6, 0.75, 1], haze: 0.02 },
      }),
    );
    pass.setDebugOverride({ skyLight: 0.95, sunVisible: 0.98 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('clear-arid');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Inactive & zero-viewport on a stormy ring
    pass.setRing(makeRing());
    pass.setDebugOverride({ skyLight: 0.08, sunVisible: 0.0, stormActivity: 0.9 });
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    // Zero GPU buffer uploads happened across all skipped frames.
    expect(writes.length).toBe(0);
    pass.destroy();
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA dynres viewport, falls back standalone, and cancels stale async init', async () => {
    const pass = new CloudLightningPass();
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeRing());
    pass.setDebugOverride({ skyLight: 0.08, sunVisible: 0.0, stormActivity: 0.9 });

    // Coalesced path with HiFi-TAA internal 640x360 vs display 1280x720.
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
    expect(pass.lastCellCount).toBeGreaterThan(0);
    expect(coalesced.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(coalesced.sharedDraws).toEqual([[6, pass.lastCellCount]]);
    expect(writes.length).toBe(2);

    // Coalesced path also accepts hasReadOnlyDepth: true.
    const roCoalesced = makeFakeContext({
      width: 1280,
      height: 720,
      sharedDepth: false,
      sharedReadOnlyDepth: true,
    });
    pass.encode(roCoalesced.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);

    // Standalone fallback when sharedColorPass has no depth attachment.
    const standalone = makeFakeContext({
      width: 1280,
      height: 720,
      sharedDepth: false,
      sharedReadOnlyDepth: false,
    });
    pass.encode(standalone.ctx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(standalone.standaloneViewports).toEqual([[0, 0, 1280, 720]]);
    expect(standalone.standaloneDraws).toEqual([[6, pass.lastCellCount]]);

    // Stale async init cancellation: destroy while pipeline creation is pending.
    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(2);
  });

  it('mixes cell attributes independently across full [0, 1) spread without right-shift bit collapse', () => {
    const placementSrc = readFileSync(new URL('./placement.ts', import.meta.url), 'utf8');
    expect(placementSrc).not.toMatch(/hashUnit\([^)]*>>>/);
    expect(placementSrc).toContain('mixHashU32(');

    const scratch = createCloudLightningScratch();
    const out = makePackOut();
    packCloudLightningInto(
      scratch,
      makeRing(),
      makeView(),
      8.0,
      1920,
      1080,
      true,
      false,
      'high',
      { skyLight: 0.08, sunVisible: 0.0, stormActivity: 0.95 },
      out,
      false,
    );
    expect(out.cellCount).toBeGreaterThanOrEqual(8);

    let minFreq = Number.POSITIVE_INFINITY;
    let maxFreq = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minWarm = Number.POSITIVE_INFINITY;
    let maxWarm = Number.NEGATIVE_INFINITY;
    let minSkew = Number.POSITIVE_INFINITY;
    let maxSkew = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < out.cellCount; i++) {
      const off = i * CLOUD_LIGHTNING_INSTANCE_FLOATS;
      const warmMix = scratch.instances[off + 5] ?? 0;
      const freqHz = scratch.instances[off + 6] ?? 0;
      const phaseRad = scratch.instances[off + 7] ?? 0;
      const lobeSkew = scratch.instances[off + 10] ?? 0;
      minWarm = Math.min(minWarm, warmMix);
      maxWarm = Math.max(maxWarm, warmMix);
      minFreq = Math.min(minFreq, freqHz);
      maxFreq = Math.max(maxFreq, freqHz);
      minPhase = Math.min(minPhase, phaseRad);
      maxPhase = Math.max(maxPhase, phaseRad);
      minSkew = Math.min(minSkew, lobeSkew);
      maxSkew = Math.max(maxSkew, lobeSkew);
    }

    expect(maxFreq - minFreq).toBeGreaterThan(0.08);
    expect(maxPhase - minPhase).toBeGreaterThan(Math.PI);
    expect(maxWarm - minWarm).toBeGreaterThan(0.25);
    expect(maxSkew).toBeGreaterThan(0.2);
    expect(minSkew).toBeLessThan(-0.2);
  });

  it('supports sync createRenderPipeline fallback and skips malformed standalone frames with zero writeBuffer calls', async () => {
    const base = makeFakeDevice({ f16: false });
    const syncDevice = {
      ...base.device,
      createRenderPipelineAsync: undefined,
      createRenderPipeline: () =>
        ({ label: 'cloud-lightning-sync' }) as unknown as GPURenderPipeline,
    } as unknown as GPUDevice;

    const pass = new CloudLightningPass();
    await pass.init(syncDevice, makeRing());
    pass.setDebugOverride({ skyLight: 0.08, sunVisible: 0.0, stormActivity: 0.9 });

    const missingViews = makeFakeContext({
      width: 1280,
      height: 720,
      sharedDepth: false,
      sharedReadOnlyDepth: false,
    });
    (missingViews.ctx as unknown as { colorView?: GPUTextureView }).colorView = undefined;
    pass.encode(missingViews.ctx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(base.writes.length).toBe(0);
    expect(missingViews.standaloneDraws.length).toBe(0);

    const viewlessCoalesced = makeFakeContext({
      width: 1280,
      height: 720,
      sharedDepth: false,
      sharedReadOnlyDepth: true,
    });
    (viewlessCoalesced.ctx as unknown as { colorView?: GPUTextureView }).colorView = undefined;
    (viewlessCoalesced.ctx as unknown as { depthView?: GPUTextureView }).depthView = undefined;
    (viewlessCoalesced.ctx as unknown as { encoder?: GPUCommandEncoder }).encoder = undefined;
    pass.encode(viewlessCoalesced.ctx);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(viewlessCoalesced.sharedDraws.length).toBe(1);
    pass.destroy();
  });

  it('normalizes Option B pairs, wraps extreme ts0 = 1e305 without overflow, falls back f16 -> f32, and deduplicates steady-state GPU uploads to 0 bytes', async () => {
    expect(cloudLightningOneillBandPairCount({ ends: 'rim', bands: 6 })).toBe(0);
    expect(cloudLightningOneillBandPairCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(cloudLightningOneillBandPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(cloudLightningOneillBandPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(cloudLightningOneillBandPairCount({ ends: 'caps', bands: 100 })).toBe(12);
    expect(
      cloudLightningOneillBandPairCount({ ends: 'caps', generator: '  Oneill-Banded-V1  ' }),
    ).toBe(3);
    expect(
      cloudLightningOneillBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    const defaultedCyl = makeRing({
      ends: 'caps',
      bands: undefined,
      generator: '  oneill-banded-v1 ',
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    const winCenterS = defaultedCyl.circumferenceM * (0.75 / 3);
    const landCenterS = defaultedCyl.circumferenceM * (0.25 / 3);
    expect(isCloudLightningInOneillWindow(defaultedCyl, winCenterS, 80)).toBe(true);
    expect(isCloudLightningInOneillWindow(defaultedCyl, landCenterS, 80)).toBe(false);

    const wrappedExtreme = wrapCloudLightningAbsS({ ts0: 1e305, s: 12.5 }, 20_480);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(20_480);
    expect(
      typeof isCloudLightningPosInOneillWindow(defaultedCyl, { ts0: 1e305, s: 12.5 }, 80),
    ).toBe('boolean');

    // shader-f16 -> f32 compile fallback when f16 pipeline compilation rejects.
    const base = makeFakeDevice({ f16: true });
    let pipelineAttempts = 0;
    const fallbackDevice = {
      ...base.device,
      createRenderPipelineAsync: vi.fn(async (desc: unknown) => {
        pipelineAttempts++;
        if (pipelineAttempts === 1) throw new Error('f16 unsupported on driver');
        return { id: 'f32-fallback', desc };
      }),
    } as unknown as GPUDevice;
    const pass = new CloudLightningPass({ reducedMotion: true });
    await pass.init(fallbackDevice, makeRing());
    expect(pass.usedF16).toBe(false);
    expect(pipelineAttempts).toBe(2);

    // Steady-state reducedMotion frames upload 0 bytes even across large timeS jumps.
    pass.setDebugOverride({ skyLight: 0.08, sunVisible: 0.0, stormActivity: 0.9 });
    pass.encode(makeFakeContext({ timeS: 10 }).ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = base.writes.length;

    pass.encode(makeFakeContext({ timeS: 999 }).ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(base.writes.length).toBe(writesAfterFirst);
    pass.destroy();
  });
});
