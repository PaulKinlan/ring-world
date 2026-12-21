import { PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createSignalCairnsPass, {
  buildSignalCairnsShaderWgsl,
  flag,
  SIGNAL_CAIRNS_HDR_CAP,
  SIGNAL_CAIRNS_PASS_ORDER,
  SIGNAL_CAIRNS_SHADER_F16_WGSL,
  SIGNAL_CAIRNS_SHADER_WGSL,
  type SignalCairnsPass,
} from './pass.ts';
import {
  createSignalCairnPackScratch,
  isSignalCairnInOneillWindow,
  packSignalCairnsInto,
  SIGNAL_BEACON_MAX_DISTANCE_M,
  SIGNAL_CAIRN_KIND_BEACON,
  SIGNAL_CAIRN_KIND_LAP,
  SIGNAL_CAIRN_KIND_TRAIL,
  SIGNAL_CAIRN_MAX_DISTANCE_M,
  SIGNAL_CAIRN_MAX_INSTANCES,
  SIGNAL_CAIRN_WCAG_PULSE_HZ,
  SIGNAL_CAIRNS_FLAG,
  SIGNAL_CAIRNS_UNIFORM_BYTES,
  SIGNAL_CAIRNS_UNIFORM_FLOATS,
  type SignalCairnRenderInput,
  safeSignalCairnDeltaS,
  signalCairnOneillBandPairCount,
  wrapSignalCairnAbsS,
} from './types.ts';

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
}

function makeMockDevice(
  options: {
    failBuffer?: boolean;
    delayPipeline?: Promise<void>;
    throwOnDraw?: boolean;
    syncOnly?: boolean;
  } = {},
) {
  const rpEncoder = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(() => {
      if (options.throwOnDraw) throw new Error('draw failure');
    }),
    end: vi.fn(),
  };
  const sharedEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
  };
  const device = {
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})),
    createRenderPipelineAsync: options.syncOnly
      ? undefined
      : vi.fn(async () => {
          await options.delayPipeline;
          return {};
        }),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => {
      if (options.failBuffer) throw new Error('OOM');
      return { destroy: vi.fn() };
    }),
    queue: { writeBuffer: vi.fn() },
  };
  return {
    device: device as unknown as GPUDevice,
    raw: device,
    rpEncoder,
    sharedEncoder,
  };
}

function makeCtx(
  rpEncoder: ReturnType<typeof makeMockDevice>['rpEncoder'],
  overrides: Partial<HifiFrameContext> = {},
): HifiFrameContext {
  return {
    device: {} as GPUDevice,
    encoder: {
      beginRenderPass: vi.fn(() => rpEncoder),
    } as unknown as GPUCommandEncoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: {
      ts0: 0,
      s: 40,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.15,
      timeS: 10,
      prevTs0: 0,
      prevS: 40,
      prevU: 0,
      prevH: 2,
      tick: 1,
      tickTimeMs: 0,
    },
    origin: { ts0: 0, s: 40, u: 0, h: 2 },
    ring: debugRing(),
    timeS: 10,
    quality: 'high',
    width: 1280,
    height: 720,
    ...overrides,
  } as HifiFrameContext;
}

describe('render-signal-cairns packing, seam wrap, WGSL, and lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('auto-discovers strictly behind ?flags=signal-cairns between clouds and resolve', () => {
    const all = [{ id: 'signal-cairns', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'signal-cairns');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SIGNAL_CAIRNS_FLAG);
    expect(flag).toBe(SIGNAL_CAIRNS_FLAG);
    expect(SIGNAL_CAIRNS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(SIGNAL_CAIRNS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'signal-cairns')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'signal-cairns')).toBe(true);
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('fn vs');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('fn fs');
  });

  it('handles toroidal s = 0 seam wrap, distance horizons (20 km vs 500 km), back-to-front sorting, and reducedMotion', () => {
    const ring = debugRing();
    const camPos: RingPos = { ts0: 0, s: 10, u: 0, h: 2 };
    const wrapNearSeamS = ring.circumferenceM - 20; // 30 m behind camera across s=0!
    const tsAtSeam = Math.floor(wrapNearSeamS / TILE_BASE_M);
    const remS = wrapNearSeamS - tsAtSeam * TILE_BASE_M;

    const items: SignalCairnRenderInput[] = [
      { kind: 'cairn', pos: { ts0: tsAtSeam, s: remS, u: 0, h: 0 }, charge: 0.9 },
      { kind: 'cairn', pos: { ts0: 0, s: SIGNAL_CAIRN_MAX_DISTANCE_M + 2000, u: 0, h: 0 } }, // beyond 20 km
      { kind: 'beacon', pos: { ts0: 0, s: 35_000, u: 0, h: 0 }, charge: 0.8 }, // well inside 500 km
      { kind: 'beacon', pos: { ts0: 0, s: SIGNAL_BEACON_MAX_DISTANCE_M + 50_000, u: 0, h: 0 } }, // beyond 500 km
    ];

    const u = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
    const scratch = createSignalCairnPackScratch();
    const res = { instanceCount: 0 };

    packSignalCairnsInto(
      u,
      scratch,
      ring,
      camPos,
      Number.NaN,
      0,
      Number.NaN,
      [0, 0, 1],
      [1, 1, 1],
      0.7,
      false,
      items,
      res,
    );
    expect(res.instanceCount).toBe(2);
    expect(u[15]).toBe(SIGNAL_CAIRN_WCAG_PULSE_HZ);
    // Far beacon (35 km) sorted before near seam cairn (~30 m):
    expect(u[19]).toBe(1); // kind=beacon
    expect(u[27]).toBe(0); // kind=cairn
    expect(Math.abs(u[24] ?? 0)).toBeCloseTo(30, 0);

    // reducedMotion zeros pulseHz cleanly.
    packSignalCairnsInto(
      u,
      scratch,
      ring,
      camPos,
      0,
      0,
      10,
      [0, 0, 1],
      [1, 1, 1],
      0.7,
      true,
      items,
      res,
    );
    expect(u[7]).toBe(1);
    expect(u[15]).toBe(0);
  });

  it('guards #initToken preemption, OOM rollback, empty/inactive skips, partial targets, and try/finally cleanup', async () => {
    const ring = debugRing();

    let resolvePipe!: () => void;
    const delayed = new Promise<void>((r) => {
      resolvePipe = r;
    });
    const m1 = makeMockDevice({ delayPipeline: delayed });
    const p1 = createSignalCairnsPass() as SignalCairnsPass;
    const initProm = p1.init(m1.device, ring);
    p1.destroy();
    resolvePipe();
    await initProm;
    expect(m1.raw.createBuffer).not.toHaveBeenCalled();

    const m2 = makeMockDevice({ failBuffer: true });
    const p2 = createSignalCairnsPass() as SignalCairnsPass;
    await expect(p2.init(m2.device, ring)).rejects.toThrow('OOM');

    const m3 = makeMockDevice({ syncOnly: true });
    const p3 = createSignalCairnsPass() as SignalCairnsPass;
    await p3.init(m3.device, ring);
    const ctx = makeCtx(m3.rpEncoder, {
      sharedColorPass: {
        encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
      targets: { internalWidth: Number.NaN } as unknown as HifiFrameContext['targets'],
    });

    // Empty cairns skips at zero GPU work.
    p3.encode(ctx);
    expect(p3.lastSkipReason).toBe('empty');
    expect(p3.lastInstanceCount).toBe(0);

    // Populated cairn draws and coalesces with partial-targets fallback.
    p3.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 120, u: 10, h: 0 }, charge: 1 }]);
    p3.encode(ctx);
    expect(p3.lastActive).toBe(true);
    expect(p3.lastCoalesced).toBe(true);
    expect(p3.lastInstanceCount).toBe(1);
    expect(m3.sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);

    // Writable depth host falls back standalone; read-only depth host coalesces (#2080).
    p3.encode(
      makeCtx(m3.rpEncoder, {
        sharedColorPass: {
          encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    expect(p3.lastCoalesced).toBe(false);

    p3.encode(
      makeCtx(m3.rpEncoder, {
        sharedColorPass: {
          encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      }),
    );
    expect(p3.lastCoalesced).toBe(true);

    p3.setActive(false);
    p3.encode(ctx);
    expect(p3.lastSkipReason).toBe('inactive');

    const m4 = makeMockDevice({ throwOnDraw: true });
    const p4 = createSignalCairnsPass() as SignalCairnsPass;
    await p4.init(m4.device, ring);
    p4.setCairns([{ kind: 'cairn', pos: { ts0: 0, s: 60, u: 0, h: 0 } }]);
    expect(() => p4.encode(makeCtx(m4.rpEncoder))).toThrow('draw failure');
    expect(m4.rpEncoder.end).toHaveBeenCalledTimes(1);
    p3.destroy();
    p4.destroy();
  });

  it('meets Rule-9 pack & encode CPU budget for 64 cairns/beacons via measureBudget', async () => {
    const m = makeMockDevice();
    const pass = createSignalCairnsPass() as SignalCairnsPass;
    const ring = debugRing();
    await pass.init(m.device, ring);
    const items: SignalCairnRenderInput[] = Array.from(
      { length: SIGNAL_CAIRN_MAX_INSTANCES + 16 },
      (_, i) => ({
        kind: i % 3 === 0 ? 'beacon' : 'cairn',
        pos: { ts0: 0, s: 55 + i * 25, u: (i % 5) * 4 - 8, h: 0 },
        charge: 0.9,
        scale: 1,
      }),
    );
    pass.setCairns(items);
    const ctx = makeCtx(m.rpEncoder, {
      sharedColorPass: {
        encoder: m.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    });

    const stats = await measureBudget(
      () => {
        pass.encode(ctx);
      },
      { rounds: 20, warmups: 5 },
    );
    console.info(
      `[render-signal-cairns] encode(80->64): best=${stats.ms.toFixed(4)} ms (${stats.normalisedMs.toFixed(4)} ms norm, factor ${stats.runnerFactor.toFixed(2)}, real budget 0.30 ms)`,
    );
    // Real budget: <= 0.30 ms; 10x CI ceiling per Rule 9.
    expect(stats.normalisedMs).toBeLessThan(0.3 * 10);
    pass.destroy();
  });

  it('guards WGSL clamps, nullish/negative packer inputs, 0-target fallback, non-array setCairns & throwing end/destroy', async () => {
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('clamp(cairns.starTint.w, 0.0, 0.25)');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('clamp(cairns.sunDir.w, 0.0, 1.0)');

    const ring = debugRing();
    const u = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
    const scratch = createSignalCairnPackScratch();
    const res = { instanceCount: 9 };
    packSignalCairnsInto(
      u,
      scratch,
      ring,
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
      0,
      0,
      null as unknown as readonly [number, number, number],
      [-1, Number.NaN, 2],
      0.5,
      false,
      null as unknown as SignalCairnRenderInput[],
      res,
    );
    expect(res.instanceCount).toBe(0);

    packSignalCairnsInto(
      u,
      scratch,
      ring,
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
      0,
      0,
      null as unknown as readonly [number, number, number],
      [-1, Number.NaN, 2],
      0.5,
      false,
      [{ kind: 'cairn', pos: { ts0: 0, s: 25, u: 0, h: 0 } }],
      res,
    );
    expect(res.instanceCount).toBe(1);
    expect(u[12]).toBe(0);
    expect(u[13]).toBe(1);
    expect(u[14]).toBe(2);

    let destroyCalls = 0;
    const endThrowRp = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(() => {
        throw new Error('simulated cairns rp.end throw');
      }),
    };
    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const device = {
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({
        destroy: vi.fn(() => {
          destroyCalls++;
          throw new Error('device lost');
        }),
      })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createSignalCairnsPass() as SignalCairnsPass;
    await pass.init(device, ring);
    pass.setCairns(null as unknown as SignalCairnRenderInput[]);
    pass.encode(makeCtx(endThrowRp));
    expect(pass.lastSkipReason).toBe('empty');

    pass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 80, u: 0, h: 0 } }]);
    pass.encode(
      makeCtx(endThrowRp, {
        width: 1440,
        height: 900,
        targets: {
          internalWidth: 0,
          internalHeight: -2,
          outputWidth: 1440,
          outputHeight: 900,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
      }),
    );
    expect(pass.lastActive).toBe(true);
    expect(sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1440, 900, 0, 1);

    let lastDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode(
        makeCtx(endThrowRp, {
          encoder: {
            beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
              lastDesc = desc;
              return endThrowRp;
            }),
          } as unknown as GPUCommandEncoder,
          colorView: { tag: 'cairns-end-throw' } as unknown as GPUTextureView,
        }),
      ),
    ).toThrow(/simulated cairns rp\.end throw/);
    expect(Array.from(lastDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

    expect(() => pass.destroy()).not.toThrow();
    expect(destroyCalls).toBe(1);
    expect(() => pass.destroy()).not.toThrow();
  });

  it('specializes (kindMode, reducedMotion, hasCharge) pipelines lazily and guards against destroy() races', async () => {
    const ring = debugRing();
    const deferredResolvers: Array<() => void> = [];
    let holdDeferred = false;

    const rpEncoder = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const asyncDescs: GPURenderPipelineDescriptor[] = [];
    const device = {
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label })),
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        asyncDescs.push(desc);
        if (holdDeferred) {
          await new Promise<void>((resolve) => {
            deferredResolvers.push(resolve);
          });
        }
        return {
          label: desc.label,
          depthCompare: desc.depthStencil?.depthCompare,
          vertexConstants: desc.vertex.constants,
          fragmentConstants: desc.fragment?.constants,
        };
      }),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('override CAIRN_KIND_MODE: u32 = 0u;');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('override CAIRN_REDUCED_MOTION: bool = false;');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('override CAIRN_HAS_CHARGE: bool = true;');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('fn stoneBoxEdge');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('metaGlowFade');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('stoneLitFade');

    const pass = createSignalCairnsPass() as SignalCairnsPass;
    await pass.init(device, ring);
    pass.setActive(true);
    expect(asyncDescs.length).toBe(2);

    // Default (mixed, reducedMotion=false, hasCharge=true) hits pre-warmed base slot with 0 new compiles.
    pass.setCairns([
      { kind: 'cairn', pos: { ts0: 0, s: 80, u: 0, h: 0 }, charge: 0.7 },
      { kind: 'beacon', pos: { ts0: 0, s: 90, u: 0, h: 0 }, charge: 0.9 },
    ]);
    pass.encode(makeCtx(rpEncoder));
    expect(asyncDescs.length).toBe(2);
    expect(rpEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({ label: 'signal-cairns' });

    // Cairn-only charged batch triggers async warm for k1-r0-c1 while using fallback on the first frame.
    pass.setCairns([{ kind: 'cairn', pos: { ts0: 0, s: 80, u: 0, h: 0 }, charge: 0.8 }]);
    pass.encode(makeCtx(rpEncoder));
    expect(rpEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({ label: 'signal-cairns' });

    // Duplicate call before promise settles does not double-schedule.
    pass.encode(makeCtx(rpEncoder));
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(asyncDescs.length).toBe(4);
    const cairnDesc = asyncDescs[2];
    expect(cairnDesc).toBeDefined();
    if (!cairnDesc) return;
    expect(cairnDesc.label).toBe('signal-cairns-k1-r0-c1');
    expect(cairnDesc.vertex.constants).toEqual({
      CAIRN_KIND_MODE: 1,
      CAIRN_REDUCED_MOTION: 0,
      CAIRN_HAS_CHARGE: 1,
    });
    expect(cairnDesc.fragment?.constants).toEqual({
      CAIRN_KIND_MODE: 1,
      CAIRN_HAS_CHARGE: 1,
    });
    expect(cairnDesc.fragment?.constants).not.toHaveProperty('CAIRN_REDUCED_MOTION');

    // Subsequent standalone & readOnlyDepth sharedColorPass draws switch onto specialized pipelines.
    pass.encode(makeCtx(rpEncoder));
    expect(rpEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({
      label: 'signal-cairns-k1-r0-c1',
    });
    pass.encode(
      makeCtx(rpEncoder, {
        sharedColorPass: {
          encoder: sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      }),
    );
    expect(sharedEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({
      label: 'signal-cairns-k1-r0-c1 (ro-depth)',
      depthCompare: 'always',
    });

    // Beacon-only, reducedMotion=true, charge=0 warms k2-r1-c0 and ignores stale resolves after destroy().
    holdDeferred = true;
    pass.setReducedMotion(true);
    pass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 120, u: 0, h: 0 }, charge: 0 }]);
    pass.encode(makeCtx(rpEncoder));
    expect(asyncDescs.length).toBe(5);
    const beaconDesc = asyncDescs[4];
    expect(beaconDesc).toBeDefined();
    if (!beaconDesc) return;
    expect(beaconDesc.vertex.constants).toEqual({
      CAIRN_KIND_MODE: 2,
      CAIRN_REDUCED_MOTION: 1,
      CAIRN_HAS_CHARGE: 0,
    });
    expect(beaconDesc.fragment?.constants).toEqual({
      CAIRN_KIND_MODE: 2,
      CAIRN_HAS_CHARGE: 0,
    });

    pass.destroy();
    holdDeferred = false;
    await pass.init(device, ring);
    pass.setActive(true);
    pass.setReducedMotion(true);
    pass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 120, u: 0, h: 0 }, charge: 0 }]);
    // Resolve stale k2-r1-c0 async compile from before destroy() -> must NOT populate new init slot.
    deferredResolvers.shift()?.();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    pass.encode(makeCtx(rpEncoder));
    expect(rpEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({ label: 'signal-cairns' });
    pass.destroy();
  });

  it('excludes O’Neill Option B glass strips (even 6 & odd 3), enforces WGSL hygiene, shader-f16, standalone viewport & waitForPendingPipelines()', async () => {
    // 1. WGSL hygiene: zero pow(), zero derivatives, strictly ascending smoothstep(lo < hi).
    expect(SIGNAL_CAIRNS_HDR_CAP).toBe(2.2);
    expect(buildSignalCairnsShaderWgsl(true)).toBe(SIGNAL_CAIRNS_SHADER_F16_WGSL);
    expect(SIGNAL_CAIRNS_SHADER_F16_WGSL).toContain('enable f16;');
    for (const src of [SIGNAL_CAIRNS_SHADER_WGSL, SIGNAL_CAIRNS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      for (const m of src.matchAll(
        /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      expect(src).toContain('CAIRN_HDR_CAP');
      expect(src).toContain('veinLine');
    }

    // 2. O'Neill Option B even 6 & odd 3 glass-strip exclusion (open rings & Option A unaffected).
    const base = debugRing();
    const circM = Math.round(2 * Math.PI * 3_200);
    const optB6: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: circM,
      widthM: 32_000,
    };
    const optB3: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      widthM: 32_000,
    };
    const optA: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 1,
      circumferenceM: circM,
      widthM: 32_000,
    };

    const landPos = { ts0: 0, s: circM * 0.08, u: 0, h: 0 };
    const glassPos = { ts0: 0, s: circM * 0.25, u: 0, h: 0 };
    expect(isSignalCairnInOneillWindow(base, glassPos)).toBe(false);
    expect(isSignalCairnInOneillWindow(optA, glassPos)).toBe(false);
    expect(isSignalCairnInOneillWindow(optB6, landPos)).toBe(false);
    expect(isSignalCairnInOneillWindow(optB6, glassPos)).toBe(true);
    expect(isSignalCairnInOneillWindow(optB3, landPos)).toBe(false);
    expect(isSignalCairnInOneillWindow(optB3, glassPos)).toBe(true);

    const uniforms = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
    const scratch = createSignalCairnPackScratch();
    const out = { instanceCount: 0 };
    packSignalCairnsInto(
      uniforms,
      scratch,
      optB6,
      { ts0: 0, s: circM * 0.08, u: 0, h: 2 },
      0,
      0,
      99,
      [0, 0, 1],
      [1, 1, 1],
      1,
      true,
      [
        { kind: 'cairn', pos: { ts0: 0, s: circM * 0.08 + 20, u: 0, h: 0 } },
        { kind: 'beacon', pos: glassPos },
      ],
      out,
    );
    expect(out.instanceCount).toBe(1);
    expect(uniforms[3]).toBe(0); // reducedMotion locks timeS === 0

    // 3. Hardware shader-f16, standalone applySharedColorViewport, and waitForPendingPipelines().
    const releaseSpecs: Array<() => void> = [];
    const rpStandalone = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label })),
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        if (desc.label?.includes('k1-r0-c1')) {
          await new Promise<void>((resolve) => {
            releaseSpecs.push(resolve);
          });
        }
        return { label: desc.label };
      }),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createSignalCairnsPass() as SignalCairnsPass;
    await pass.init(device, base);
    expect(pass.usingF16).toBe(true);
    pass.setCairns([{ kind: 'cairn', pos: { ts0: 0, s: 40, u: 0, h: 0 }, charge: 0.8 }]);
    pass.encode(makeCtx(rpStandalone, { width: 960, height: 540 }));
    expect(rpStandalone.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(rpStandalone.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);

    let settled = false;
    const waiter = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    for (let k = 0; k < 6; k++) {
      while (releaseSpecs.length > 0) releaseSpecs.shift()?.();
      await Promise.resolve();
    }
    await waiter;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Pre-writeBuffer standalone target/encoder guards & coalescing without standalone colorView/encoder.
    const writeBuffer = device.queue.writeBuffer as ReturnType<typeof vi.fn>;
    writeBuffer.mockClear();
    pass.encode(
      makeCtx(rpStandalone, {
        colorView: undefined as unknown as GPUTextureView,
      }),
    );
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.encode(
      makeCtx(rpStandalone, {
        encoder: {} as unknown as GPUCommandEncoder,
      }),
    );
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    const sharedEnc2 = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    pass.encode(
      makeCtx(rpStandalone, {
        colorView: undefined as unknown as GPUTextureView,
        encoder: undefined as unknown as GPUCommandEncoder,
        sharedColorPass: {
          encoder: sharedEnc2 as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      }),
    );
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    // Identical uniforms as previous frame are bit-exact deduplicated (0 bytes uploaded).
    expect(writeBuffer).toHaveBeenCalledTimes(0);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(sharedEnc2.draw).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('hardens overflow-safe wrap, defaulted Option B bands, shader-f16 compile fallback, Metal-3 WGSL hygiene & 0-byte upload dedup without WebGPU globals', async () => {
    // Metal-3 fast-math WGSL hygiene: zero self-equality/self-inequality, zero discard.
    for (const src of [SIGNAL_CAIRNS_SHADER_WGSL, SIGNAL_CAIRNS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('clampCairnHdr(');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
    }

    const ring = debugRing();
    const circ = ring.circumferenceM;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrapped = wrapSignalCairnAbsS({ ts0: hugeTs0, s: 12.5 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);
    const delta = safeSignalCairnDeltaS({ ts0: hugeTs0, s: 10 }, { ts0: hugeTs0, s: 25 }, circ);
    expect(delta).toBeCloseTo(15, 6);

    // Defaulted Option B generator ('  ONEILL-BANDED-V1  ', omitted bands -> 3), explicit bands: 0 -> 0.
    const cylDefault = {
      ...ring,
      ends: 'caps' as const,
      generator: '  ONEILL-BANDED-V1  ',
      bands: undefined,
    } as unknown as RingSpec;
    expect(signalCairnOneillBandPairCount(cylDefault)).toBe(3);
    expect(
      isSignalCairnInOneillWindow(cylDefault, { ts0: 0, s: circ * (3 / 12), u: 0, h: 0 }),
    ).toBe(true);
    expect(signalCairnOneillBandPairCount({ ...cylDefault, bands: 0 } as unknown as RingSpec)).toBe(
      0,
    );

    // Headless init without DOM GPUShaderStage/GPUBufferUsage + shader-f16 compile failure -> f32 fallback.
    vi.unstubAllGlobals();
    let moduleAttempts = 0;
    const writeBuffer = vi.fn();
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: vi.fn((desc: { code: string }) => {
        moduleAttempts++;
        return { isF16: desc.code.includes('enable f16;') };
      }),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(
        async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
          if (desc.vertex?.module?.isF16) {
            throw new Error('simulated f16 compile failure');
          }
          return { label: 'f32-fallback' };
        },
      ),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createSignalCairnsPass() as SignalCairnsPass;
    await pass.init(fallbackDevice, ring);
    expect(moduleAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);

    pass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 80, u: 0, h: 0 }, charge: 1 }]);
    pass.setReducedMotion(true);
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const ctx = {
      device: fallbackDevice,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0 },
      width: 1280,
      height: 720,
      timeS: 10,
      sharedColorPass: {
        encoder: sharedEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Steady-state second frame uploads 0 bytes.
    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.authoredVisibility.onlyLocal = true;
    pass.encode(ctx);
    expect(pass.lastInstanceCount).toBe(0);
    pass.setCairns([
      { kind: 'beacon', pos: { ts0: 0, s: 80, u: 0, h: 0 }, ownedByLocal: true },
      { kind: 'beacon', pos: { ts0: 0, s: 90, u: 0, h: 0 }, ownedByLocal: false },
    ]);
    pass.encode(ctx);
    expect(pass.lastInstanceCount).toBe(1);
    pass.authoredVisibility.onlyLocal = false;
    pass.encode(ctx);
    expect(pass.lastInstanceCount).toBe(2);
    pass.destroy();
  });

  it('packs VOut varyings & stone/lantern SDF shading into shader-f16 with zero h-suffix literals and hue-preserving star clamp (#736)', () => {
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toBe(buildSignalCairnsShaderWgsl(false));
    expect(SIGNAL_CAIRNS_SHADER_F16_WGSL).toBe(buildSignalCairnsShaderWgsl(true));
    expect(SIGNAL_CAIRNS_SHADER_WGSL).not.toContain('enable f16;');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('alias sc_v2 = vec2<f32>;');
    expect(SIGNAL_CAIRNS_SHADER_WGSL).toContain('alias sc_v4 = vec4<f32>;');
    expect(SIGNAL_CAIRNS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(SIGNAL_CAIRNS_SHADER_F16_WGSL).toContain('alias sc_v2 = vec2<f16>;');
    expect(SIGNAL_CAIRNS_SHADER_F16_WGSL).toContain('alias sc_v4 = vec4<f16>;');

    for (const src of [SIGNAL_CAIRNS_SHADER_WGSL, SIGNAL_CAIRNS_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('@location(0) uv: sc_v2,');
      expect(noComments).toContain('@location(1) @interpolate(flat, either) metaGlowFade: sc_v4,');
      expect(noComments).toContain('@location(2) @interpolate(flat, either) stoneLitFade: sc_v3,');
      expect(noComments).toContain(
        'fn stoneBoxEdge(p: sc_v2, center: sc_v2, halfSize: sc_v2) -> sc_f',
      );
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }
  });

  it('packs kind: "lap" with its own arch colour/crest, full-ring distance, non-eviction under >64 cairns, and mixed-kind pipeline (#4981)', async () => {
    expect(SIGNAL_CAIRN_KIND_TRAIL).toBe(0);
    expect(SIGNAL_CAIRN_KIND_BEACON).toBe(1);
    expect(SIGNAL_CAIRN_KIND_LAP).toBe(2);
    expect(SIGNAL_CAIRNS_UNIFORM_BYTES).toBe(2112);

    // WGSL includes lap kind tag, overhead arch-tilt billboarding, diamond crest, and rose-violet hue.
    for (const src of [SIGNAL_CAIRNS_SHADER_WGSL, SIGNAL_CAIRNS_SHADER_F16_WGSL]) {
      expect(src).toContain('let isLap = CAIRN_KIND_MODE == 0u && inst.posKind.w > 1.5;');
      expect(src).toContain('let isLap = CAIRN_KIND_MODE == 0u && in.metaGlowFade.x > sc_f(1.5);');
      expect(src).toContain('archTilt');
      expect(src).toContain('camFacingUp');
      expect(src).toContain('sc_v3(sc_f(0.96), sc_f(0.36), sc_f(0.78))');
    }

    // 1. Full-ring visibility on a craft-lap ring (31,457 km): lap cairn at opposite zenith (ds = C/2)
    // stays packed while an ordinary beacon at the same distance (> 500 km) is culled.
    const smallRing: RingSpec = {
      ...debugRing(),
      circumferenceM: 31_457_280,
      radiusM: 31_457_280 / (2 * Math.PI),
    };
    const oppositeS = smallRing.circumferenceM / 2;
    const oppTs0 = Math.floor(oppositeS / TILE_BASE_M);
    const oppRemS = oppositeS - oppTs0 * TILE_BASE_M;
    const u = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
    const scratch = createSignalCairnPackScratch();
    const res = { instanceCount: 0 };

    packSignalCairnsInto(
      u,
      scratch,
      smallRing,
      { ts0: 0, s: 0, u: 0, h: 2 },
      0,
      0,
      10,
      [0, 0, 1],
      [1, 1, 1],
      0.7,
      false,
      [
        { kind: 'beacon', pos: { ts0: oppTs0, s: oppRemS, u: 0, h: 0 }, charge: 1 },
        { kind: 'lap', pos: { ts0: oppTs0, s: oppRemS, u: 0, h: 0 }, charge: 1, scale: 1.25 },
      ],
      res,
    );
    expect(res.instanceCount).toBe(1);
    expect(u[19]).toBe(SIGNAL_CAIRN_KIND_LAP);
    expect(u[18]).toBeCloseTo(2 * smallRing.radiusM, -2); // directly overhead (+Z = 2R)

    // 2. Active lap cairn is never evicted when > 64 closer ordinary cairns exist.
    const ring = debugRing();
    const crowded: SignalCairnRenderInput[] = [
      { kind: 'lap', pos: { ts0: 0, s: 12_000, u: 0, h: 0 }, charge: 1, scale: 1.25 },
      ...Array.from({ length: SIGNAL_CAIRN_MAX_INSTANCES + 8 }, (_, i) => ({
        kind: 'cairn' as const,
        pos: { ts0: 0, s: 10 + i * 5, u: 0, h: 0 },
      })),
    ];
    packSignalCairnsInto(
      u,
      scratch,
      ring,
      { ts0: 0, s: 0, u: 0, h: 2 },
      0,
      0,
      10,
      [0, 0, 1],
      [1, 1, 1],
      0.7,
      false,
      crowded,
      res,
    );
    expect(res.instanceCount).toBe(SIGNAL_CAIRN_MAX_INSTANCES);
    // Back-to-front sorted: the distant lap cairn is first (index 0) and was never evicted!
    expect(u[19]).toBe(SIGNAL_CAIRN_KIND_LAP);

    // 3. Banded O'Neill cylinder: explicit lap cairn at s = 0 is preserved while glass-strip beacons stay culled.
    const circCyl = Math.round(2 * Math.PI * 3_200);
    const bandedCyl: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      circumferenceM: circCyl,
      radiusM: 3_200,
      widthM: 32_000,
    };
    packSignalCairnsInto(
      u,
      scratch,
      bandedCyl,
      { ts0: 0, s: 25, u: 0, h: 2 },
      0,
      0,
      10,
      [0, 0, 1],
      [1, 1, 1],
      0.7,
      false,
      [
        { kind: 'lap', pos: { ts0: 0, s: 0, u: 0, h: 0 }, charge: 1 },
        { kind: 'beacon', pos: { ts0: 0, s: circCyl * 0.25, u: 0, h: 0 }, charge: 1 },
      ],
      res,
    );
    expect(res.instanceCount).toBe(1);
    expect(u[19]).toBe(SIGNAL_CAIRN_KIND_LAP);

    // 4. SignalCairnsPass keeps kindMode = 0 (base mixed pipeline) for lap-only batches so isLap never folds false.
    const asyncDescs: GPURenderPipelineDescriptor[] = [];
    const rpEncoder = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const dev = {
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label })),
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        asyncDescs.push(desc);
        return { label: desc.label, vertexConstants: desc.vertex.constants };
      }),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;
    const pass = createSignalCairnsPass() as SignalCairnsPass;
    await pass.init(dev, ring);
    pass.setCairns([{ kind: 'lap', pos: { ts0: 0, s: 80, u: 0, h: 0 }, charge: 1 }]);
    pass.encode(makeCtx(rpEncoder));
    expect(asyncDescs.length).toBe(2); // Uses pre-warmed base k0-r0-c1 slot, 0 extra compiles!
    expect(rpEncoder.setPipeline.mock.calls.at(-1)?.[0]).toMatchObject({ label: 'signal-cairns' });
    pass.destroy();
  });
});
