import { readFileSync } from 'node:fs';
import { type FrameContext, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import createShadowTugsPass, {
  buildShadowTugsShaderWgsl,
  flag,
  SHADOW_TUGS_SHADER_WGSL,
  ShadowTugsPass,
} from './pass.ts';
import {
  createShadowTugsScratch,
  isShadowTugsInOneillWindow,
  packShadowTugsInto,
  SHADOW_TUGS_CYLINDER_CEILING_FRAC,
  SHADOW_TUGS_FLAG,
  SHADOW_TUGS_HDR_CAP,
  SHADOW_TUGS_INSTANCE_FLOATS,
  SHADOW_TUGS_LOW_MAX_COUNT,
  SHADOW_TUGS_MAX_COUNT,
  SHADOW_TUGS_MAX_PULSE_HZ,
  SHADOW_TUGS_MIN_PULSE_HZ,
  SHADOW_TUGS_PASS_ORDER,
  SHADOW_TUGS_REDUCED_MOTION_TIME_S,
  type ShadowTugsPackResult,
  type ShadowTugsViewInput,
  shadowTugsAltBoundsM,
} from './placement.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x53484457n,
    condition: 'pristine',
    ...overrides,
  };
}

function makeGreatRing(): RingSpec {
  return makeOpenRing({
    ringClass: 'great',
    radiusM: 149_999_999_999.9,
    circumferenceM: 942_477_796_076,
    widthM: 1_600_000,
    gravityG: 0.992,
  });
}

function makeOneillRing(bands: 3 | 6): RingSpec {
  return makeOpenRing({
    ends: 'caps',
    bands,
    radiusM: 3260,
    circumferenceM: 20_480,
    widthM: 8000,
  });
}

function makeView(overrides: Partial<ShadowTugsViewInput> = {}): ShadowTugsViewInput {
  return {
    ts0: 20,
    s: 120,
    u: 0,
    h: 90,
    ...overrides,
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
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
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
        (buf: unknown, _off: number, _data: ArrayBufferLike, _srcOff: number, len: number) => {
          writes.push({ buffer: buf, byteLength: len });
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
  frameUniforms?: GPUBuffer | null;
  timeS?: number;
  quality?: 'low' | 'high';
  view?: Partial<ShadowTugsViewInput>;
}) {
  const sharedDraws: [number, number][] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: [number, number][] = [];
  const standaloneViewports: [number, number, number, number][] = [];
  const standaloneDescs: GPURenderPassDescriptor[] = [];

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
    timeS: opts.timeS ?? 10.5,
    dtS: 1 / 60,
    quality: opts.quality ?? 'high',
    frameUniforms: (opts.frameUniforms === null
      ? undefined
      : (opts.frameUniforms ?? { id: 'frame-u' })) as unknown as GPUBuffer,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    view: {
      tick: 1,
      tickTimeMs: 0,
      timeS: opts.timeS ?? 10.5,
      ts0: v.ts0,
      s: v.s,
      u: v.u,
      h: v.h,
      prevTs0: v.ts0,
      prevS: v.s,
      prevU: v.u,
      prevH: v.h,
      yaw: 0,
      pitch: 0.22,
      fovRad: Math.PI / 3,
      lookConsumedX: 0,
      lookConsumedY: 0,
      mode: 1,
    },
    encoder: {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return standalonePass;
      }),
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
    standaloneDescs,
    standalonePass,
  };
}

describe('ShadowTugsPass (Node)', () => {
  it('auto-discovers behind ?flags=shadow-tugs at unused order 418 (PASS_ORDER.clouds + 108)', () => {
    expect(flag).toBe(SHADOW_TUGS_FLAG);
    expect(SHADOW_TUGS_PASS_ORDER).toBe(PASS_ORDER.clouds + 108);
    expect(SHADOW_TUGS_PASS_ORDER).toBe(418);
    expect(SHADOW_TUGS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 107);
    expect(SHADOW_TUGS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'shadow-tugs')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'shadow-tugs')).toBe(true);

    const created = createShadowTugsPass();
    expect(created.name).toBe('shadow-tugs');
    expect(created.order).toBe(SHADOW_TUGS_PASS_ORDER);
  });

  it('composes clean f16/f32 WGSL with zero pow(), zero derivatives, NaN-safe normalize, and ascending smoothsteps', () => {
    const f32 = buildShadowTugsShaderWgsl(false);
    const f16 = buildShadowTugsShaderWgsl(true);

    expect(f32).toBe(SHADOW_TUGS_SHADER_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).toContain('cylinderRotateNormal(');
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
      expect(checked).toBeGreaterThanOrEqual(8);
    }
  });

  it('uses independent mixHashU32 attributes without shift collapse, obeys WCAG caps, and zero-byte reducedMotion freeze', () => {
    const placementSrc = readFileSync(new URL('./placement.ts', import.meta.url), 'utf8');
    expect(placementSrc).not.toMatch(/hashUnit\([^)]*>>>/);
    expect(placementSrc).not.toContain('Math.random');
    expect(placementSrc).toContain('mixHashU32(');

    const ring = makeGreatRing();
    const scratch = createShadowTugsScratch();
    const res: ShadowTugsPackResult = packShadowTugsInto(
      scratch,
      ring,
      makeView({ ts0: 500_000, s: 250 }),
      12.0,
      1920,
      1080,
      true,
      false,
      'high',
    );
    expect(res).toBe(scratch.result);
    expect(res.skip).toBe(false);
    expect(res.tugCount).toBeGreaterThanOrEqual(8);
    expect(res.tugCount).toBeLessThanOrEqual(SHADOW_TUGS_MAX_COUNT);
    expect(scratch.uniforms[1]).toBeCloseTo(SHADOW_TUGS_HDR_CAP, 5);
    expect(scratch.uniforms[2]).toBeCloseTo(SHADOW_TUGS_MAX_PULSE_HZ, 5);

    let minFreq = Number.POSITIVE_INFINITY;
    let maxFreq = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minVariant = Number.POSITIVE_INFINITY;
    let maxVariant = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < res.tugCount; i++) {
      const off = i * SHADOW_TUGS_INSTANCE_FLOATS;
      const freq = scratch.instances[off + 7] ?? 0;
      const phase = scratch.instances[off + 6] ?? 0;
      const variant = scratch.instances[off + 10] ?? 0;
      expect(freq).toBeGreaterThanOrEqual(SHADOW_TUGS_MIN_PULSE_HZ);
      expect(freq).toBeLessThanOrEqual(SHADOW_TUGS_MAX_PULSE_HZ);
      minFreq = Math.min(minFreq, freq);
      maxFreq = Math.max(maxFreq, freq);
      minPhase = Math.min(minPhase, phase);
      maxPhase = Math.max(maxPhase, phase);
      minVariant = Math.min(minVariant, variant);
      maxVariant = Math.max(maxVariant, variant);
    }
    expect(maxFreq - minFreq).toBeGreaterThan(0.05);
    expect(maxPhase - minPhase).toBeGreaterThan(Math.PI);
    expect(maxVariant - minVariant).toBeGreaterThan(0.35);

    // Exact 0-byte buffer freeze under reducedMotion across large time delta.
    const sa = createShadowTugsScratch();
    const sb = createShadowTugsScratch();
    packShadowTugsInto(sa, ring, makeView(), 2.0, 1280, 720, true, true, 'high');
    packShadowTugsInto(sb, ring, makeView(), 902.5, 1280, 720, true, true, 'high');
    expect(sa.uniforms[0]).toBe(SHADOW_TUGS_REDUCED_MOTION_TIME_S);
    expect(sb.uniforms[0]).toBe(SHADOW_TUGS_REDUCED_MOTION_TIME_S);
    expect(Buffer.from(sa.uniforms.buffer).equals(Buffer.from(sb.uniforms.buffer))).toBe(true);
    expect(Buffer.from(sa.instances.buffer).equals(Buffer.from(sb.instances.buffer))).toBe(true);
  });

  it('wraps cleanly across s = 0 / C, hits 0-scan warm cache, excludes O-Neill Option B windows (bands=6 & 3), and meets Rule-9 CPU budget', async () => {
    const open = makeOpenRing();
    const scratch = createShadowTugsScratch();
    const tilesAround = Math.round(open.circumferenceM / TILE_BASE_M);
    const vBefore = makeView({ ts0: tilesAround - 1, s: TILE_BASE_M - 1 });
    const vAfter = makeView({ ts0: 0, s: 1 });

    const cold = packShadowTugsInto(scratch, open, vBefore, 3.0, 1920, 1080, true, false, 'high');
    expect(cold.skip).toBe(false);
    expect(cold.cacheHit).toBe(false);
    expect(cold.scannedCells).toBeGreaterThan(0);

    const warm = packShadowTugsInto(scratch, open, vBefore, 3.5, 1920, 1080, true, false, 'high');
    expect(warm).toBe(scratch.result);
    expect(warm.cacheHit).toBe(true);
    expect(warm.scannedCells).toBe(0);

    const crossed = packShadowTugsInto(scratch, open, vAfter, 4.0, 1920, 1080, true, false, 'high');
    expect(crossed.skip).toBe(false);
    for (let i = 0; i < crossed.tugCount; i++) {
      const ds = scratch.instances[i * SHADOW_TUGS_INSTANCE_FLOATS] ?? Number.NaN;
      expect(Number.isFinite(ds)).toBe(true);
      expect(Math.abs(ds)).toBeLessThanOrEqual(open.circumferenceM * 0.5);
    }

    const lowRes = packShadowTugsInto(scratch, open, vAfter, 4.2, 1280, 720, true, false, 'low');
    expect(lowRes.tugCount).toBeLessThanOrEqual(SHADOW_TUGS_LOW_MAX_COUNT);

    // O'Neill Option B bands 6 & 3 exclusion + <= 0.72 * R ceiling.
    for (const bands of [6, 3] as const) {
      const cyl = makeOneillRing(bands);
      const { maxAltM } = shadowTugsAltBoundsM(cyl);
      expect(maxAltM).toBeLessThanOrEqual(cyl.radiusM * SHADOW_TUGS_CYLINDER_CEILING_FRAC + 1e-6);

      const pairs = bands % 2 === 0 ? bands / 2 : bands;
      const landCenterS = cyl.circumferenceM * (0.25 / pairs);
      const winCenterS = cyl.circumferenceM * (0.75 / pairs);
      expect(isOneillWindowStrip(cyl, landCenterS / cyl.circumferenceM)).toBe(false);
      expect(isOneillWindowStrip(cyl, winCenterS / cyl.circumferenceM)).toBe(true);
      expect(isShadowTugsInOneillWindow(cyl, landCenterS, 60)).toBe(false);
      expect(isShadowTugsInOneillWindow(cyl, winCenterS, 60)).toBe(true);

      const cs = createShadowTugsScratch();
      const ts0 = Math.floor(landCenterS / TILE_BASE_M);
      const s = landCenterS - ts0 * TILE_BASE_M;
      const cylRes = packShadowTugsInto(
        cs,
        cyl,
        makeView({ ts0, s, u: 0, h: 60 }),
        5.0,
        1280,
        720,
        true,
        false,
        'high',
      );
      expect(cylRes.skip).toBe(false);
      expect(cylRes.tugCount).toBeGreaterThan(0);
      for (let i = 0; i < cs.anchorCount; i++) {
        const a = cs.anchors[i];
        if (!a) continue;
        expect(a.altM).toBeLessThanOrEqual(cyl.radiusM * SHADOW_TUGS_CYLINDER_CEILING_FRAC + 1e-3);
        expect(isShadowTugsInOneillWindow(cyl, a.worldS, a.scaleM * 2.4)).toBe(false);
      }
    }

    // Rule-9 CPU warm-pack budget: target 0.15 ms/frame; 10x CI cap = 1.5 ms.
    let step = 0;
    packShadowTugsInto(scratch, open, vBefore, 6.0, 1920, 1080, true, false, 'high');
    const budget = await measureBudget(
      () => {
        packShadowTugsInto(
          scratch,
          open,
          vBefore,
          6.0 + ++step * 0.016,
          1920,
          1080,
          true,
          false,
          'high',
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[shadow-tugs] warm CPU packShadowTugsInto: normalised=${budget.normalisedMs.toFixed(4)} ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('fast-skips inactive/wrecked/zero-viewport/uninitialized, coalesces, reuses standalone descriptor with try/finally, and cancels stale async init', async () => {
    const pass = new ShadowTugsPass();
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: true });

    await pass.init(device, makeOpenRing({ condition: 'wrecked' }));
    expect(pass.usedF16).toBe(true);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setRing(makeGreatRing());
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    pass.encode(makeFakeContext({ frameUniforms: null }).ctx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);
    expect(writes.length).toBe(0);

    // Coalesced pass with dynres viewport scaling.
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
    expect(coalesced.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(coalesced.sharedDraws).toEqual([[18, pass.lastTugCount]]);

    // Standalone fallback reuses pre-allocated descriptor, sets viewport, and always runs pass.end() in try/finally.
    const standaloneA = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      hasShared: false,
    });
    pass.encode(standaloneA.ctx);
    pass.encode(standaloneA.ctx);
    expect(standaloneA.standaloneDescs).toHaveLength(2);
    expect(standaloneA.standaloneDescs[0]).toBe(standaloneA.standaloneDescs[1]);
    expect(standaloneA.standaloneViewports).toEqual([
      [0, 0, 640, 360],
      [0, 0, 640, 360],
    ]);
    expect(standaloneA.standalonePass.end).toHaveBeenCalledTimes(2);
    const att0 = (
      standaloneA.standaloneDescs[0]?.colorAttachments as GPURenderPassColorAttachment[] | undefined
    )?.[0];
    expect(att0?.view).toBeUndefined();
    expect(standaloneA.standaloneDescs[0]?.depthStencilAttachment?.view).toBeUndefined();

    standaloneA.standalonePass.draw.mockImplementationOnce(() => {
      throw new Error('simulated draw error');
    });
    expect(() => pass.encode(standaloneA.ctx)).toThrow('simulated draw error');
    expect(standaloneA.standalonePass.end).toHaveBeenCalledTimes(3);
    expect(att0?.view).toBeUndefined();
    expect(standaloneA.standaloneDescs[0]?.depthStencilAttachment?.view).toBeUndefined();

    // Stale async init cancellation cleans up buffers cleanly.
    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeOpenRing());
    pass.destroy();
    await pending;
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(2);
  });
});
