import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  computeParhelicCircleStrength,
  createParhelicCirclePackScratch,
  PARHELIC_CIRCLE_BAND_HALF_DZ,
  PARHELIC_CIRCLE_FLAG,
  PARHELIC_CIRCLE_HDR_CAP,
  PARHELIC_CIRCLE_PASS_ORDER,
  PARHELIC_CIRCLE_UNIFORM_BYTES,
  PARHELIC_CIRCLE_UNIFORM_FLOATS,
  type ParhelicCirclePackResult,
  type ParhelicCircleViewInput,
  packParhelicCircleUniformsInto,
  wrapParhelicCircleAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createParhelicCirclePass, {
  buildParhelicCircleShaderWgsl,
  flag,
  PARHELIC_CIRCLE_SHADER_F16_WGSL,
  PARHELIC_CIRCLE_SHADER_WGSL,
  ParhelicCirclePass,
} from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x360a1120n,
    ends: 'rim',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeView(overrides: Partial<ParhelicCircleViewInput> = {}): ParhelicCircleViewInput {
  return {
    ts0: 0,
    s: 150,
    u: 0,
    h: 120,
    yaw: Math.PI, // Looking directly toward 180-deg Anthelion opposite the sun!
    pitch: 0.32,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): ParhelicCirclePackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    strength: 0,
    sunElevRad: 0,
    sinSunElev: 0,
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
  view?: Partial<ParhelicCircleViewInput>;
}) {
  const sharedDraws: number[] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: number[] = [];
  const standaloneViewports: [number, number, number, number][] = [];
  const standaloneScissors: [number, number, number, number][] = [];
  const standaloneDescs: unknown[] = [];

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
      standaloneScissors.push([x, y, w, h]);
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
      beginRenderPass: vi.fn((desc: unknown) => {
        standaloneDescs.push(desc);
        return standalonePass;
      }),
    } as unknown as GPUCommandEncoder,
    sharedColorPass:
      mode === 'none'
        ? undefined
        : {
            encoder: sharedEncoder as unknown as GPURenderPassEncoder,
            hasDepth: mode === 'writable-depth' || mode === 'readonly-depth',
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
    standaloneScissors,
    standaloneDescs,
  };
}

describe('ParhelicCirclePass', () => {
  it('auto-discovers behind ?flags=parhelic-circle at unused order 380 (PASS_ORDER.clouds + 70)', () => {
    expect(flag).toBe(PARHELIC_CIRCLE_FLAG);
    expect(PARHELIC_CIRCLE_PASS_ORDER).toBe(PASS_ORDER.clouds + 70);
    expect(PARHELIC_CIRCLE_PASS_ORDER).toBe(380);
    expect(PARHELIC_CIRCLE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 69);
    expect(PARHELIC_CIRCLE_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'parhelic-circle', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'parhelic-circle')).toBe(false);
    expect(
      enabledPasses(all, new Set([PARHELIC_CIRCLE_FLAG])).some((p) => p.id === 'parhelic-circle'),
    ).toBe(true);

    const created = createParhelicCirclePass();
    expect(created.name).toBe('parhelic-circle');
    expect(created.order).toBe(PARHELIC_CIRCLE_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with elevation-band early-out before depthTex, zero power/atan2/acos/derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildParhelicCircleShaderWgsl(false);
    const f16 = buildParhelicCircleShaderWgsl(true);

    expect(f32).toBe(PARHELIC_CIRCLE_SHADER_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\batan2\s*\(|\basin\s*\(|\bacos\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);

      const fsBody = src.slice(src.indexOf('fn fs('));
      const earlyIdx = fsBody.indexOf('absDz > bandHalf');
      const depthIdx = fsBody.indexOf('textureLoad(depthTex');
      expect(earlyIdx).toBeGreaterThan(-1);
      expect(depthIdx).toBeGreaterThan(earlyIdx);
      expect(fsBody).toContain('sceneDepth > 1e-6');

      const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
      let match: RegExpExecArray | null = re.exec(src);
      let checked = 0;
      while (match) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
        checked++;
        match = re.exec(src);
      }
      expect(checked).toBeGreaterThanOrEqual(1);
      expect(fsBody).toContain('smoothstep(0.045, bandHalf,');
    }
  });

  it('activates across 360 deg at constant solar elevation, bounds ribbon tightly, enforces HDR cap (0.24), and freezes 0-byte under reducedMotion', async () => {
    expect(computeParhelicCircleStrength(0.04, 1.0, 1.0)).toBe(0);
    expect(computeParhelicCircleStrength(0.32, 1.0, 1.0)).toBeGreaterThan(0.9);
    expect(computeParhelicCircleStrength(0.75, 1.0, 1.0)).toBe(0);

    const scratch = createParhelicCirclePackScratch();
    const out = makePackOut();
    const u = new Float32Array(PARHELIC_CIRCLE_UNIFORM_FLOATS);
    const sunElev = 0.32;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];

    // Active at ALL azimuths (0 deg solar, 120 deg parhelion, 180 deg anthelion, 240 deg parhelion)!
    for (const yaw of [0, (2 * Math.PI) / 3, Math.PI, (4 * Math.PI) / 3]) {
      packParhelicCircleUniformsInto(
        u,
        makeOpenRing(),
        makeView({ yaw, pitch: sunElev }),
        1920,
        1080,
        8.0,
        true,
        false,
        scratch,
        { sunDir, sunVisible: 1.0 },
        out,
        false,
      );
      expect(out.skip).toBe(false);
      expect(out.strength).toBeGreaterThan(0.8);
      expect(u[14]).toBeCloseTo(Math.sin(sunElev), 5);
      expect(u[19]).toBeCloseTo(PARHELIC_CIRCLE_HDR_CAP, 5);
      expect(u[24]).toBeCloseTo(PARHELIC_CIRCLE_BAND_HALF_DZ, 5);
      const ribbonH = (u[23] ?? 1) - (u[21] ?? -1);
      expect(ribbonH).toBeGreaterThan(0.1);
      expect(ribbonH).toBeLessThan(1.5);
    }

    // Exact 0-byte reducedMotion freeze across +80 s.
    const uRmA = new Float32Array(PARHELIC_CIRCLE_UNIFORM_FLOATS);
    const uRmB = new Float32Array(PARHELIC_CIRCLE_UNIFORM_FLOATS);
    packParhelicCircleUniformsInto(
      uRmA,
      makeOpenRing(),
      makeView({ yaw: Math.PI, pitch: sunElev }),
      1920,
      1080,
      1.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    packParhelicCircleUniformsInto(
      uRmB,
      makeOpenRing(),
      makeView({ yaw: Math.PI, pitch: sunElev }),
      1920,
      1080,
      81.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    expect(uRmA[11]).toBe(0);
    expect(uRmB[11]).toBe(0);
    expect(Buffer.from(uRmA.buffer).equals(Buffer.from(uRmB.buffer))).toBe(true);

    // Warm CPU budget check (target 0.05 ms; CI 10x guard = 0.5 ms per AGENTS.md rule 9).
    const ring = makeOpenRing();
    const view = makeView({ yaw: Math.PI, pitch: sunElev });
    let step = 0;
    const budget = await measureBudget(
      () => {
        packParhelicCircleUniformsInto(
          u,
          ring,
          view,
          1920,
          1080,
          8.0 + ++step * 0.016,
          true,
          false,
          scratch,
          { sunDir, sunVisible: 1.0 },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[parhelic-circle] CPU packParhelicCircleUniformsInto: normalised=${budget.normalisedMs.toFixed(5)} ms/frame`,
    );
    expect(budget.normalisedMs).toBeLessThan(0.5);
  });

  it('fast-skips low-sun, high-sun, vacuum, wrecked, cylinder, away-from-parhelic-band, zero-viewport, and disabled with 0 draws & 0 writeBuffers', async () => {
    const pass = new ParhelicCirclePass();
    const { device, writes } = makeFakeDevice({ f16: true });
    const sunDir: readonly [number, number, number] = [Math.cos(0.32), 0, Math.sin(0.32)];

    await pass.init(device, makeOpenRing());
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);

    // 1. Low-sun (< 0.06 rad) & shadowed (sunVisible <= 0.08)
    pass.setDebugOverride({ sunDir: [1, 0, 0.03], sunVisible: 1.0 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('low-sun');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setDebugOverride({ sunDir, sunVisible: 0.04 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('low-sun');
    expect(pass.lastDrawCalls).toBe(0);

    // 2. High-sun (> 0.72 rad)
    pass.setDebugOverride({ sunDir: [Math.cos(0.85), 0, Math.sin(0.85)], sunVisible: 1.0 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Away-from-parhelic-band (looking straight down at ground -> maxRayZ < sinSunElev - 0.085)
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });
    pass.encode(makeFakeContext({ view: { pitch: -0.95 } }).ctx);
    expect(pass.lastSkipReason).toBe('away-from-parhelic-band');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Vacuum, wrecked, closed O'Neill cylinder
    pass.setRing(makeOpenRing({ atmosphere: { density: 0.01, tintRGB: [0, 0, 0], haze: 0 } }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setRing(makeOpenRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setRing(makeOpenRing({ ends: 'caps' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Disabled & zero-viewport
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
    const pass = new ParhelicCirclePass();
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeOpenRing());
    await pass.warmupGpu();
    const sunDir: readonly [number, number, number] = [Math.cos(0.32), 0, Math.sin(0.32)];
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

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

    const roDepth = makeFakeContext({
      width: 1280,
      height: 720,
      sharedMode: 'readonly-depth',
    });
    pass.encode(roDepth.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);

    const writable = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedMode: 'writable-depth',
    });
    pass.encode(writable.ctx);
    pass.encode(writable.ctx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(writable.standaloneDraws).toEqual([6, 6]);
    expect(writable.standaloneViewports).toEqual([
      [0, 0, 640, 360],
      [0, 0, 640, 360],
    ]);
    expect(writable.standaloneScissors).toEqual([
      [0, 0, 640, 360],
      [0, 0, 640, 360],
    ]);
    expect(writable.standaloneDescs[0]).toBe(writable.standaloneDescs[1]);

    const slow = makeFakeDevice({ delayMs: 25 });
    await pass.init(slow.device, makeOpenRing());
    const pending = pass.warmupGpu();
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(1);
  });

  it('declares PC_HW_DEPTH override + VS depthTex Early-Z, binds depthTex to VERTEX|FRAGMENT, and switches between ro-depth and depthless pipelines', async () => {
    for (const isF16 of [false, true]) {
      const src = buildParhelicCircleShaderWgsl(isF16);
      expect(src).toContain('override PC_HW_DEPTH: bool = false;');
      const vsBody = src.slice(src.indexOf('fn vs('), src.indexOf('fn fs('));
      expect(vsBody).toContain('textureDimensions(depthTex, 0)');
      expect(src.slice(src.indexOf('fn fs('))).toContain('if (!PC_HW_DEPTH)');
    }

    const { device } = makeFakeDevice({ f16: true });
    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const origBgl = device.createBindGroupLayout.bind(device);
    device.createBindGroupLayout = ((desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push([...desc.entries]);
      return origBgl(desc);
    }) as GPUDevice['createBindGroupLayout'];

    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const pipelines: GPURenderPipeline[] = [];
    const origPipe = device.createRenderPipelineAsync.bind(device);
    device.createRenderPipelineAsync = (async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      await origPipe(desc);
      const pipe = {
        label: desc.label ?? `pc-${pipelineDescs.length}`,
      } as unknown as GPURenderPipeline;
      pipelines.push(pipe);
      return pipe;
    }) as GPUDevice['createRenderPipelineAsync'];

    const pass = new ParhelicCirclePass();
    await pass.init(device, makeOpenRing());
    expect(pipelineDescs).toHaveLength(0);
    await pass.warmupGpu();

    expect(bglEntries[0]?.find((e) => e.binding === 1)?.visibility).toBe(0x3);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(Boolean(pipelineDescs[0]?.fragment?.constants?.PC_HW_DEPTH)).toBe(false);
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(pipelineDescs[1]?.fragment?.constants?.PC_HW_DEPTH).toBe(1);

    const sunDir: readonly [number, number, number] = [Math.cos(0.32), 0, Math.sin(0.32)];
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const roUsed: GPURenderPipeline[] = [];
    const roFake = makeFakeContext({ sharedMode: 'readonly-depth', view: { pitch: 0.32 } });
    const roEnc = (roFake.ctx as { sharedColorPass?: { encoder: GPURenderPassEncoder } })
      .sharedColorPass?.encoder;
    expect(roEnc).toBeDefined();
    if (roEnc) {
      const origSet = roEnc.setPipeline.bind(roEnc);
      roEnc.setPipeline = ((p: GPURenderPipeline) => {
        roUsed.push(p);
        origSet(p);
      }) as GPURenderPassEncoder['setPipeline'];
    }
    pass.encode(roFake.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(roUsed[0]).toBe(pipelines[1]);

    const dlUsed: GPURenderPipeline[] = [];
    const dlFake = makeFakeContext({ sharedMode: 'depthless', view: { pitch: 0.32 } });
    const dlEnc = (dlFake.ctx as { sharedColorPass?: { encoder: GPURenderPassEncoder } })
      .sharedColorPass?.encoder;
    expect(dlEnc).toBeDefined();
    if (dlEnc) {
      const origSet = dlEnc.setPipeline.bind(dlEnc);
      dlEnc.setPipeline = ((p: GPURenderPipeline) => {
        dlUsed.push(p);
        origSet(p);
      }) as GPURenderPassEncoder['setPipeline'];
    }
    pass.encode(dlFake.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(dlUsed[0]).toBe(pipelines[0]);

    pass.destroy();
  });

  it('enforces hue-preserving Metal-3 WGSL, overflow-safe wrap, floorMod animTime, f16->f32 fallback & 0-byte uniform dedup', async () => {
    for (const src of [PARHELIC_CIRCLE_SHADER_WGSL, PARHELIC_CIRCLE_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampParhelicCircleHdr');
      expect(src).not.toContain('select(0.0, 2.0, depthTexMissing)');
    }

    const ring = makeOpenRing();
    const wrapped = wrapParhelicCircleAbsS({ ts0: 1e305, s: 17 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    // f16 -> f32 compile fallback + coalesced draw without standalone colorView/encoder + 0-byte uniform dedup.
    let writeCalls = 0;
    let firstPipeFail = true;
    const fbDevice = {
      features: { has: (name: string) => name === 'shader-f16' },
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        if (firstPipeFail) {
          firstPipeFail = false;
          throw new Error('f16 fail');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new ParhelicCirclePass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(false);
    pass.setDebugOverride({ sunDir: [Math.cos(0.32), 0, Math.sin(0.32)], sunVisible: 1.0 });

    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const v = makeView();
    const coalescedOnlyCtx = {
      ring,
      width: 1280,
      height: 720,
      timeS: 10,
      depthView: { id: 'depth' } as unknown as GPUTextureView,
      view: { ...v, timeS: 10 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false },
    } as unknown as FrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(PARHELIC_CIRCLE_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    pass.encode({ ...coalescedOnlyCtx, timeS: 90, view: { ...v, timeS: 90 } } as never);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    pass.destroy();
  });
});
