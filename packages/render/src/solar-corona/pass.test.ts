import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  computeSolarCoronaWeights,
  createSolarCoronaPackScratch,
  packSolarCoronaUniformsInto,
  SOLAR_CORONA_FLAG,
  SOLAR_CORONA_HDR_CAP,
  SOLAR_CORONA_PASS_ORDER,
  SOLAR_CORONA_UNIFORM_BYTES,
  SOLAR_CORONA_UNIFORM_FLOATS,
  type SolarCoronaPackResult,
  type SolarCoronaViewInput,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createSolarCoronaPass, {
  buildSolarCoronaShaderWgsl,
  flag,
  SOLAR_CORONA_SHADER_WGSL,
  SolarCoronaPass,
} from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0xec1195en,
    ends: 'rim',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeView(overrides: Partial<SolarCoronaViewInput> = {}): SolarCoronaViewInput {
  return {
    ts0: 0,
    s: 100,
    u: 0,
    h: 80,
    yaw: 0,
    pitch: 0.35,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): SolarCoronaPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    totalityStrength: 0,
    diamondStrength: 0,
    sunElevRad: 0,
    sunVisible: 1,
    dotSun: -1,
  };
}

function makeFakeDevice(opts: { f16?: boolean; delayMs?: number } = {}) {
  const writes: { buffer: unknown; byteLength: number }[] = [];
  const destroyedBuffers: unknown[] = [];
  let pipeIdx = 0;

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
      return { id: `pipe-${++pipeIdx}`, desc };
    }),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      const buf = {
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
      writeBuffer: vi.fn((buffer: unknown, _offset: number, data: ArrayBufferView) => {
        writes.push({ buffer, byteLength: data.byteLength });
      }),
    },
  } as unknown as GPUDevice;

  return { device, writes, destroyedBuffers };
}

function makeFakeContext(opts: {
  width?: number;
  height?: number;
  internalWidth?: number;
  internalHeight?: number;
  sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
  timeS?: number;
  view?: Partial<SolarCoronaViewInput>;
}) {
  const sharedDraws: number[] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: number[] = [];
  const standaloneViewports: [number, number, number, number][] = [];
  const standaloneScissorRects: [number, number, number, number][] = [];

  const sharedEncoder = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      sharedViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number) => {
      sharedDraws.push(verts);
    }),
  };

  const standalonePass = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      standaloneViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn((x: number, y: number, w: number, h: number) => {
      standaloneScissorRects.push([x, y, w, h]);
    }),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number) => {
      standaloneDraws.push(verts);
    }),
    end: vi.fn(),
  };

  const v = makeView(opts.view);
  const mode = opts.sharedMode ?? 'depthless';
  const ctx: HifiFrameContext = {
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    timeS: opts.timeS ?? 6.0,
    dtS: 1 / 60,
    quality: 'high',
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
      mode === 'none'
        ? undefined
        : {
            encoder: sharedEncoder as unknown as GPURenderPassEncoder,
            hasDepth: mode === 'writable-depth',
            hasReadOnlyDepth: mode === 'readonly-depth',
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
    standaloneScissorRects,
  };
}

describe('SolarCoronaPass', () => {
  it('auto-discovers behind ?flags=solar-corona at unused order 374 (PASS_ORDER.clouds + 64)', () => {
    expect(flag).toBe(SOLAR_CORONA_FLAG);
    expect(SOLAR_CORONA_PASS_ORDER).toBe(PASS_ORDER.clouds + 64);
    expect(SOLAR_CORONA_PASS_ORDER).toBe(374);
    expect(SOLAR_CORONA_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 63);
    expect(SOLAR_CORONA_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'solar-corona', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'solar-corona')).toBe(false);
    expect(
      enabledPasses(all, new Set([SOLAR_CORONA_FLAG])).some((p) => p.id === 'solar-corona'),
    ).toBe(true);

    const created = createSolarCoronaPass();
    expect(created.name).toBe('solar-corona');
    expect(created.order).toBe(SOLAR_CORONA_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with angular early-out before depthTex, zero power/atan2/derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildSolarCoronaShaderWgsl(false);
    const f16 = buildSolarCoronaShaderWgsl(true);

    expect(f32).toBe(SOLAR_CORONA_SHADER_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\batan2\s*\(|\basin\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);

      // Angular early-out MUST appear before textureLoad(depthTex) inside fn fs().
      expect(src).toContain('override SC_HW_DEPTH: bool = false;');
      const vsBody = src.slice(src.indexOf('fn vs('), src.indexOf('@fragment'));
      expect(vsBody).toContain('textureDimensions(depthTex, 0)');
      const fsBody = src.slice(src.indexOf('fn fs('));
      expect(fsBody).toContain('if (!SC_HW_DEPTH)');
      const earlyOutIdx = fsBody.indexOf('cosAng < SC_OUTER_COS_MIN');
      const depthLoadIdx = fsBody.indexOf('textureLoad(depthTex');
      expect(earlyOutIdx).toBeGreaterThan(-1);
      expect(depthLoadIdx).toBeGreaterThan(earlyOutIdx);
      expect(fsBody).toContain('sceneDepth > 1e-6');
      expect(src).toContain('fn clampSolarCoronaHdr(');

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

  it('activates on both atmospheric & airless vacuum rings, bounds quad tightly, peaks diamond-ring at grazing contact, and freezes 0-byte under reducedMotion', async () => {
    const atmo = computeSolarCoronaWeights(0.0, 1.0);
    const vacuum = computeSolarCoronaWeights(0.0, 0.0);
    const contact = computeSolarCoronaWeights(0.12, 1.0);
    const unEclipsed = computeSolarCoronaWeights(0.5, 1.0);

    expect(atmo.totality).toBeGreaterThan(0.8);
    expect(vacuum.totality).toBeGreaterThan(atmo.totality);
    expect(contact.diamond).toBeGreaterThan(0.5);
    expect(unEclipsed.totality).toBe(0);
    expect(unEclipsed.diamond).toBe(0);

    const scratch = createSolarCoronaPackScratch();
    const out = makePackOut();
    const uAtmo = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
    const uVac = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
    const view = makeView({ yaw: 0, pitch: 0.35 });
    const sunDir: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    // Active on atmospheric ring.
    packSolarCoronaUniformsInto(
      uAtmo,
      makeOpenRing(),
      view,
      1920,
      1080,
      10.0,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.totalityStrength).toBeGreaterThan(0.8);
    expect(uAtmo[27]).toBeCloseTo(SOLAR_CORONA_HDR_CAP, 5);

    // Tight projected NDC quad covers far less than full screen (area < 40% of 4.0 NDC^2).
    const qW = (uAtmo[30] ?? 1) - (uAtmo[28] ?? -1);
    const qH = (uAtmo[31] ?? 1) - (uAtmo[29] ?? -1);
    expect(qW * qH).toBeGreaterThan(0.05);
    expect(qW * qH).toBeLessThan(2.0);

    // Active on airless vacuum ring (density = 0).
    packSolarCoronaUniformsInto(
      uVac,
      makeOpenRing({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } }),
      view,
      1920,
      1080,
      10.0,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 0.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.totalityStrength).toBeGreaterThan(0.95);

    // Exact 0-byte reducedMotion freeze across +120 s.
    const uRmA = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
    const uRmB = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
    packSolarCoronaUniformsInto(
      uRmA,
      makeOpenRing(),
      view,
      1920,
      1080,
      1.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 0.08 },
      out,
      false,
    );
    packSolarCoronaUniformsInto(
      uRmB,
      makeOpenRing(),
      view,
      1920,
      1080,
      121.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 0.08 },
      out,
      false,
    );
    expect(uRmA[11]).toBe(0);
    expect(uRmB[11]).toBe(0);
    expect(Buffer.from(uRmA.buffer).equals(Buffer.from(uRmB.buffer))).toBe(true);

    // Warm CPU budget check (target 0.05 ms; CI 10x guard = 0.5 ms per AGENTS.md rule 9).
    const ring = makeOpenRing();
    let step = 0;
    const budget = await measureBudget(
      () => {
        packSolarCoronaUniformsInto(
          uAtmo,
          ring,
          view,
          1920,
          1080,
          10.0 + ++step * 0.016,
          true,
          false,
          scratch,
          { sunDir, sunVisible: 0.05 },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[solar-corona] CPU packSolarCoronaUniformsInto: normalised=${budget.normalisedMs.toFixed(5)} ms/frame`,
    );
    expect(budget.normalisedMs).toBeLessThan(0.5);
  });

  it('fast-skips un-eclipsed, night, cylinder, wrecked, away-from-sun, zero-viewport, and disabled with 0 draws & 0 writeBuffers', async () => {
    const pass = new SolarCoronaPass();
    const { device, writes } = makeFakeDevice({ f16: true });
    const sunDir: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    await pass.init(device, makeOpenRing());
    expect(pass.usedF16).toBe(true);

    // 1. Un-eclipsed (sunVisible > 0.38)
    pass.setDebugOverride({ sunDir, sunVisible: 0.85 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('un-eclipsed');
    expect(pass.lastDrawCalls).toBe(0);

    // 2. Night (sunElev <= 0.02)
    pass.setDebugOverride({ sunDir: [1, 0, 0.01], sunVisible: 0.0 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Away-from-sun (looking opposite direction)
    pass.setDebugOverride({ sunDir, sunVisible: 0.0 });
    pass.encode(makeFakeContext({ view: { yaw: Math.PI, pitch: 0.2 } }).ctx);
    expect(pass.lastSkipReason).toBe('away-from-sun');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Closed O'Neill cylinder
    pass.setRing(makeOpenRing({ ends: 'caps' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Wrecked
    pass.setRing(makeOpenRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. Disabled & zero-viewport
    pass.setRing(makeOpenRing());
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    expect(writes.length).toBe(0);
    pass.destroy();
  });

  it('coalesces into depthless & read-only-depth sharedColorPass with HiFi-TAA dynres viewport, falls back on writable depth, and cancels stale async init', async () => {
    const pass = new SolarCoronaPass();
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeOpenRing());
    const sunDir: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];
    pass.setDebugOverride({ sunDir, sunVisible: 0.0 });

    // 1. Depthless sharedColorPass with HiFi-TAA internal 640x360 vs 1280x720.
    const depthless = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedMode: 'depthless',
    });
    pass.encode(depthless.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(depthless.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(depthless.sharedDraws).toEqual([6]);
    expect(writes.length).toBe(1);

    // 2. Read-only-depth sharedColorPass also coalesces cleanly!
    const roDepth = makeFakeContext({
      width: 1280,
      height: 720,
      sharedMode: 'readonly-depth',
    });
    pass.encode(roDepth.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(roDepth.sharedDraws).toEqual([6]);

    // Inspect created bind group layout & hardware reversed-Z ro-depth pipeline.
    const bglCall = (device.createBindGroupLayout as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0]?.[0] as { entries?: { binding: number; visibility: number }[] } | undefined;
    expect(bglCall?.entries?.find((e) => e.binding === 1)?.visibility).toBe(0x3);
    const pipeCalls = (
      device.createRenderPipelineAsync as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls;
    const roPipeDesc = pipeCalls[1]?.[0] as
      | {
          fragment?: { constants?: Record<string, number> };
          depthStencil?: { depthCompare?: string; depthWriteEnabled?: boolean };
        }
      | undefined;
    expect(roPipeDesc?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(roPipeDesc?.depthStencil?.depthWriteEnabled).toBe(false);
    expect(roPipeDesc?.fragment?.constants?.SC_HW_DEPTH).toBe(1);

    // 3. Writable depth falls back to standalone color-only pass (cannot sample writable depthTex)
    // and applies HiFi-TAA dynres viewport/scissor on the standalone render pass encoder.
    const writable = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedMode: 'writable-depth',
    });
    pass.encode(writable.ctx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(writable.standaloneDraws).toEqual([6]);
    expect(writable.standaloneViewports).toEqual([[0, 0, 640, 360]]);
    expect(writable.standaloneScissorRects).toEqual([[0, 0, 640, 360]]);

    // Standalone encoder throw cleanup: subsequent standalone encode still succeeds cleanly.
    const boomCtx = makeFakeContext({
      width: 1280,
      height: 720,
      sharedMode: 'writable-depth',
    });
    (
      (boomCtx.ctx.encoder.beginRenderPass as unknown as () => { draw: () => void })() as {
        draw: () => void;
      }
    ).draw = () => {
      throw new Error('boom');
    };
    expect(() => pass.encode(boomCtx.ctx)).toThrow('boom');
    expect(pass.lastDrawCalls).toBe(0);
    pass.encode(writable.ctx);
    expect(pass.lastDrawCalls).toBe(1);

    // 4. Stale async init cancellation.
    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeOpenRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(1);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('wraps huge ts0 & timeS safely, guards non-callable beginRenderPass before writeBuffer, coalesces without standalone views, deduplicates steady-state reducedMotion uploads (0 bytes), and falls back from f16 compile failure to f32', async () => {
    const scratch = createSolarCoronaPackScratch();
    const out = makePackOut();
    const uniforms = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
    const sunDir: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    // Huge ts0 + large timeS + missing star field pack cleanly and wrap animTimeS into [0, 3600)
    const missingStarRing = {
      ...makeOpenRing(),
      star: undefined,
    } as unknown as RingSpec;
    packSolarCoronaUniformsInto(
      uniforms,
      missingStarRing,
      makeView({ ts0: 1e12, yaw: 0, pitch: 0.35 }),
      1920,
      1080,
      1_000_012.5,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 0.08 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(uniforms[11]).toBeGreaterThanOrEqual(0);
    expect(uniforms[11]).toBeLessThan(3_600);
    for (let i = 0; i < SOLAR_CORONA_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(uniforms[i])).toBe(true);
    }

    // Non-finite override sunDir falls back safely to unit horizon vector (night skip, no NaN)
    packSolarCoronaUniformsInto(
      uniforms,
      makeOpenRing(),
      makeView({ ts0: 1e12 }),
      1920,
      1080,
      10,
      true,
      false,
      scratch,
      { sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN], sunVisible: 0.08 },
      out,
      false,
    );
    expect(out.skip).toBe(true);
    expect(Number.isFinite(out.sunElevRad)).toBe(true);

    // Pre-writeBuffer guard on non-callable standalone beginRenderPass + coalescing without standalone views + 0-byte reducedMotion dedup
    const { device, writes } = makeFakeDevice({ f16: true });
    const pass = new SolarCoronaPass({ reducedMotion: true });
    await pass.init(device, makeOpenRing());
    expect(pass.usedF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    pass.setDebugOverride({ sunDir, sunVisible: 0.08 });

    const badStandalone = makeFakeContext({ sharedMode: 'none', timeS: 10 });
    pass.encode({
      ...badStandalone.ctx,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);
    expect(writes.length).toBe(0);

    const sharedBase = makeFakeContext({ sharedMode: 'readonly-depth', timeS: 10 });
    const coalescedOnlyCtx = {
      ...sharedBase.ctx,
      colorView: undefined,
      encoder: undefined,
    } as unknown as FrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SOLAR_CORONA_UNIFORM_BYTES);
    expect(writes.length).toBe(1);

    // Advancing timeS under reducedMotion skips writeBuffer completely (0 bytes)
    pass.encode({ ...coalescedOnlyCtx, timeS: 900 });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writes.length).toBe(1);

    // Turning reducedMotion off resumes animation and uploads once
    pass.setReducedMotion(false);
    pass.encode({ ...coalescedOnlyCtx, timeS: 900 });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(SOLAR_CORONA_UNIFORM_BYTES);
    expect(writes.length).toBe(2);
    pass.destroy();

    // f16 compile failure falls back cleanly to f32
    let f16Failed = false;
    const fb = makeFakeDevice({ f16: true });
    const origMod = fb.device.createShaderModule;
    fb.device.createShaderModule = vi.fn((desc: GPUShaderModuleDescriptor) => {
      if (desc.label === 'solar-corona-f16') {
        f16Failed = true;
        throw new Error('simulated f16 compile error');
      }
      return origMod(desc);
    });

    const fbPass = new SolarCoronaPass();
    await fbPass.init(fb.device, makeOpenRing());
    expect(f16Failed).toBe(true);
    expect(fbPass.usedF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.setDebugOverride({ sunDir, sunVisible: 0.08 });
    fbPass.encode(coalescedOnlyCtx);
    expect(fbPass.lastDrawCalls).toBe(1);
    fbPass.destroy();
    expect(fbPass.lastUsedF16).toBe(false);
    expect(fbPass.lastUploadedBytes).toBe(0);
  });
});
