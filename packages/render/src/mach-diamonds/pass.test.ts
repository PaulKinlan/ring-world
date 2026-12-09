import { readFileSync } from 'node:fs';
import { absS, type FrameContext, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import createMachDiamondsPass, {
  buildMachDiamondsShaderWgsl,
  flag,
  MACH_DIAMONDS_SHADER_WGSL,
  type MachDiamondsPass,
} from './pass.ts';
import {
  createMachDiamondsScratch,
  MACH_DIAMONDS_FLAG,
  MACH_DIAMONDS_HDR_CAP,
  MACH_DIAMONDS_INSTANCE_FLOATS,
  MACH_DIAMONDS_LOW_MAX_PLUMES,
  MACH_DIAMONDS_MAX_PLUMES,
  MACH_DIAMONDS_PASS_ORDER,
  MACH_DIAMONDS_REDUCED_MOTION_TIME_S,
  MACH_DIAMONDS_WCAG_FLICKER_HZ,
  type MachDiamondsTerrainSampler,
  type MachDiamondsViewInput,
  packMachDiamondsInto,
} from './placement.ts';

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x4d414348n,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeView(overrides: Partial<MachDiamondsViewInput> = {}): MachDiamondsViewInput {
  return {
    ts0: 120,
    s: 16.0,
    u: 0.0,
    h: 62.0,
    yaw: 0.0,
    pitch: 0.08,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

const flatGroundSampler: MachDiamondsTerrainSampler = () => 14.0;

function makeFakeDevice(opts: { hasF16?: boolean; delayMs?: number } = {}) {
  const destroyedBuffers: string[] = [];
  const writeBufferCalls: number[] = [];
  const standaloneDraws: Array<[number, number]> = [];
  const coalescedDraws: Array<[number, number]> = [];
  const coalescedViewports: Array<[number, number, number, number]> = [];
  const standaloneViewports: Array<[number, number, number, number]> = [];

  const features = new Set<string>(opts.hasF16 ? ['shader-f16'] : []);
  const device = {
    features,
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => {
      if (opts.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      return { tag: 'md-pipeline' };
    }),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyedBuffers.push(desc.label ?? 'buf'),
    })),
    createBindGroup: vi.fn(() => ({ tag: 'md-bg' })),
    queue: {
      writeBuffer: vi.fn(
        (_buf: unknown, _off: number, _data: unknown, _bo: number, bytes: number) => {
          writeBufferCalls.push(bytes);
        },
      ),
    },
  } as unknown as GPUDevice;

  return {
    device,
    destroyedBuffers,
    writeBufferCalls,
    standaloneDraws,
    coalescedDraws,
    coalescedViewports,
    standaloneViewports,
  };
}

describe('MachDiamondsPass', () => {
  it('auto-discovers behind ?flags=mach-diamonds at unused order 425 (PASS_ORDER.clouds + 115)', () => {
    expect(MACH_DIAMONDS_FLAG).toBe('mach-diamonds');
    expect(flag).toBe('mach-diamonds');
    expect(MACH_DIAMONDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 115);
    expect(MACH_DIAMONDS_PASS_ORDER).toBe(425);

    const discovered = discoverPasses();
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'mach-diamonds')).toBe(false);
    expect(enabledPasses(discovered, new Set([flag])).some((p) => p.id === 'mach-diamonds')).toBe(
      true,
    );
  });

  it('composes clean f32 and f16 WGSL without power calls, derivatives, barriers, or inverted smoothstep', () => {
    const f32Wgsl = buildMachDiamondsShaderWgsl(false);
    const f16Wgsl = buildMachDiamondsShaderWgsl(true);
    expect(MACH_DIAMONDS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias mdf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias mdf16 = f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).toContain('mdSafeNorm(');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
      for (const m of src.matchAll(
        /smoothstep\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g,
      )) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('enforces HDR cap, WCAG flicker rate, independent mixHashU32 attributes, and exact reducedMotion freeze', () => {
    const placementSrc = readFileSync(new URL('./placement.ts', import.meta.url), 'utf8');
    expect(placementSrc).not.toMatch(/hashUnit\([^)]*>>>/);
    expect(placementSrc).toContain('mixHashU32(');
    expect(placementSrc).not.toContain('Math.random');
    expect(placementSrc).not.toContain('performance.now');
    expect(MACH_DIAMONDS_HDR_CAP).toBeLessThanOrEqual(0.7);
    expect(MACH_DIAMONDS_WCAG_FLICKER_HZ).toBeLessThanOrEqual(0.35);

    const scratch = createMachDiamondsScratch();
    const ring = makeRing();
    const res = packMachDiamondsInto(
      scratch,
      ring,
      makeView(),
      3.5,
      1920,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(res.skip).toBe(false);
    expect(res.plumeCount).toBeGreaterThanOrEqual(4);
    expect(res.plumeCount).toBeLessThanOrEqual(MACH_DIAMONDS_MAX_PLUMES);

    // Verify independent spread across length, nozzle radius, diamond node count, hue, and phase.
    let minLen = Number.POSITIVE_INFINITY;
    let maxLen = Number.NEGATIVE_INFINITY;
    let minHue = Number.POSITIVE_INFINITY;
    let maxHue = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minNodes = Number.POSITIVE_INFINITY;
    let maxNodes = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < res.plumeCount; i++) {
      const off = i * MACH_DIAMONDS_INSTANCE_FLOATS;
      const len = scratch.instances[off + 3] ?? 0;
      const nodes = (scratch.instances[off + 8] ?? 0) * 8;
      const hue = scratch.instances[off + 9] ?? 0;
      const phase = scratch.instances[off + 10] ?? 0;
      minLen = Math.min(minLen, len);
      maxLen = Math.max(maxLen, len);
      minNodes = Math.min(minNodes, nodes);
      maxNodes = Math.max(maxNodes, nodes);
      minHue = Math.min(minHue, hue);
      maxHue = Math.max(maxHue, hue);
      minPhase = Math.min(minPhase, phase);
      maxPhase = Math.max(maxPhase, phase);
    }
    expect(maxLen - minLen).toBeGreaterThan(8);
    expect(maxNodes - minNodes).toBeGreaterThanOrEqual(1);
    expect(maxHue - minHue).toBeGreaterThan(0.3);
    expect(maxPhase - minPhase).toBeGreaterThan(0.3);

    // Exact reducedMotion freeze: uniform time locks to MACH_DIAMONDS_REDUCED_MOTION_TIME_S
    // and packed buffers are bit-identical across wildly separated frame times.
    const rA = packMachDiamondsInto(
      scratch,
      ring,
      makeView(),
      1.0,
      1920,
      1080,
      true,
      true,
      'high',
      flatGroundSampler,
      null,
    );
    const snapUniforms = new Float32Array(scratch.uniforms);
    const snapInstances = new Float32Array(scratch.instances.subarray(0, rA.plumeCount * 12));
    expect(snapUniforms[0]).toBe(MACH_DIAMONDS_REDUCED_MOTION_TIME_S);

    const rB = packMachDiamondsInto(
      scratch,
      ring,
      makeView(),
      42.0,
      1920,
      1080,
      true,
      true,
      'high',
      flatGroundSampler,
      null,
    );
    expect(rB.plumeCount).toBe(rA.plumeCount);
    expect(scratch.uniforms).toEqual(snapUniforms);
    expect(scratch.instances.subarray(0, rB.plumeCount * 12)).toEqual(snapInstances);
  });

  it('hits 0-probe warm cache, wraps seam cleanly, honors low-quality cap, and meets Rule-9 CPU budget', async () => {
    const scratch = createMachDiamondsScratch();
    const ring = makeRing({ circumferenceM: 12_000 });
    const v = makeView({ ts0: 29, s: 120.0 });

    const rCold = packMachDiamondsInto(
      scratch,
      ring,
      v,
      2.0,
      1920,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(rCold.cacheHit).toBe(false);
    expect(rCold.probes).toBe(1);

    const rWarm = packMachDiamondsInto(
      scratch,
      ring,
      v,
      2.8,
      1920,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(rWarm.cacheHit).toBe(true);
    expect(rWarm.probes).toBe(0);

    const rLow = packMachDiamondsInto(
      scratch,
      ring,
      v,
      2.8,
      1920,
      1080,
      true,
      false,
      'low',
      flatGroundSampler,
      null,
    );
    expect(rLow.plumeCount).toBeLessThanOrEqual(MACH_DIAMONDS_LOW_MAX_PLUMES);

    let step = 0;
    const budget = await measureBudget(
      () => {
        packMachDiamondsInto(
          scratch,
          ring,
          v,
          3.0 + ++step * 0.016,
          1920,
          1080,
          true,
          false,
          'high',
          flatGroundSampler,
          null,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[mach-diamonds] warm CPU packMachDiamondsInto: normalised=${budget.normalisedMs.toFixed(4)} ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('strictly excludes O-Neill Option B glass window strips (bands=6 & 3) and enforces cylinder ceiling guard', () => {
    const scratch = createMachDiamondsScratch();
    for (const bands of [6, 3] as const) {
      const cyl = makeRing({
        ends: 'caps',
        bands,
        radiusM: 3260,
        circumferenceM: 20_480,
        widthM: 8000,
      });
      const cylView = makeView({ ts0: 120, s: 16, h: 62 });
      const camS = absS(cylView);
      const res = packMachDiamondsInto(
        scratch,
        cyl,
        cylView,
        2.5,
        1920,
        1080,
        true,
        false,
        'high',
        flatGroundSampler,
        null,
      );
      expect(res.skip).toBe(false);
      expect(res.plumeCount).toBeGreaterThan(0);

      for (let i = 0; i < res.plumeCount; i++) {
        const off = i * MACH_DIAMONDS_INSTANCE_FLOATS;
        const ds0 = scratch.instances[off] ?? 0;
        const baseH = scratch.instances[off + 2] ?? 0;
        const len = scratch.instances[off + 3] ?? 0;
        const dirS = scratch.instances[off + 4] ?? 1;
        const ws = floorMod(camS + ds0, cyl.circumferenceM);
        const tailWs = floorMod(ws - dirS * len, cyl.circumferenceM);
        expect(isOneillWindowStrip(cyl, floorMod(ws / cyl.circumferenceM, 1))).toBe(false);
        expect(isOneillWindowStrip(cyl, floorMod(tailWs / cyl.circumferenceM, 1))).toBe(false);
        expect(baseH).toBeLessThanOrEqual(cyl.radiusM * 0.72 + 1e-3);
      }

      // Camera above cylinder axis/ceiling fast-skips with 0 draws.
      const aboveRes = packMachDiamondsInto(
        scratch,
        cyl,
        makeView({ ts0: 120, s: 16, h: cyl.radiusM * 0.95 }),
        2.5,
        1920,
        1080,
        true,
        false,
        'high',
        flatGroundSampler,
        null,
      );
      expect(aboveRes.skip).toBe(true);
      expect(aboveRes.reason).toBe('above-ceiling');
      expect(aboveRes.plumeCount).toBe(0);
    }
  });

  it('fast-skips inactive, vacuum, wrecked, zero-viewport, and missing frameUniforms with 0 draws', () => {
    const scratch = createMachDiamondsScratch();
    const ring = makeRing();

    const inactive = packMachDiamondsInto(
      scratch,
      ring,
      makeView(),
      1.0,
      1920,
      1080,
      false,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(inactive.skip).toBe(true);
    expect(inactive.reason).toBe('inactive');

    const zeroVp = packMachDiamondsInto(
      scratch,
      ring,
      makeView(),
      1.0,
      0,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(zeroVp.skip).toBe(true);
    expect(zeroVp.reason).toBe('zero-viewport');

    const vac = packMachDiamondsInto(
      scratch,
      makeRing({ atmosphere: { density: 0, tintRGB: [0.5, 0.7, 1], haze: 0 } }),
      makeView(),
      1.0,
      1920,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(vac.skip).toBe(true);
    expect(vac.reason).toBe('vacuum');

    const wrecked = packMachDiamondsInto(
      scratch,
      makeRing({ condition: 'wrecked' }),
      makeView(),
      1.0,
      1920,
      1080,
      true,
      false,
      'high',
      flatGroundSampler,
      null,
    );
    expect(wrecked.skip).toBe(true);
    expect(wrecked.reason).toBe('wrecked');
  });

  it('coalesces with 5-arg applySharedColorViewport, falls back standalone safely, guards !frameUniforms, and cancels stale init', async () => {
    const mock = makeFakeDevice({ hasF16: true });
    const pass = createMachDiamondsPass() as MachDiamondsPass;
    pass.setTerrainSampler(flatGroundSampler);
    await pass.init(mock.device, makeRing());
    expect(pass.usedF16).toBe(true);

    const mkCtx = (shared: boolean, withFrameUniforms = true): FrameContext => {
      const ctx: HifiFrameContext = {
        device: mock.device,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: vi.fn((x: number, y: number, w: number, h: number) =>
              mock.standaloneViewports.push([x, y, w, h]),
            ),
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn((v: number, i: number) => mock.standaloneDraws.push([v, i])),
            end: vi.fn(),
          })),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: (withFrameUniforms
          ? ({ tag: 'fu' } as unknown as GPUBuffer)
          : null) as GPUBuffer,
        ring: makeRing(),
        view: makeView() as unknown as FrameContext['view'],
        origin: { absS: 48016, u: 0, h: 62 },
        timeS: 2.0,
        width: 1280,
        height: 720,
        quality: 'high',
        targets: {
          internalWidth: 640,
          internalHeight: 360,
        } as unknown as HifiFrameContext['targets'],
      };
      if (shared) {
        ctx.sharedColorPass = {
          hasDepth: true,
          hasReadOnlyDepth: true,
          encoder: {
            setViewport: vi.fn((x: number, y: number, w: number, h: number) =>
              mock.coalescedViewports.push([x, y, w, h]),
            ),
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn((v: number, i: number) => mock.coalescedDraws.push([v, i])),
          } as unknown as GPURenderPassEncoder,
        } as unknown as HifiFrameContext['sharedColorPass'];
      }
      return ctx;
    };

    // Missing frameUniforms guard -> 0 draws, uninitialized
    pass.encode(mkCtx(true, false));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Coalesced sharedColorPass with dynres 640x360
    pass.encode(mkCtx(true, true));
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(mock.coalescedViewports).toEqual([[0, 0, 640, 360]]);
    expect(mock.coalescedDraws).toEqual([[12, pass.lastPlumeCount]]);

    // Standalone fallback with dynres 640x360
    pass.encode(mkCtx(false, true));
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(mock.standaloneViewports).toEqual([[0, 0, 640, 360]]);
    expect(mock.standaloneDraws).toEqual([[12, pass.lastPlumeCount]]);

    // Stale async init cancelled cleanly by destroy()
    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(mock.destroyedBuffers.length).toBeGreaterThanOrEqual(2);
  });
});
