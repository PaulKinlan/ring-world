import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createEcologyPass, {
  ECOLOGY_PASS_ORDER,
  ECOLOGY_SHADER_WGSL,
  type EcologyPass,
  flag,
} from './pass.ts';
import {
  computeEcologyBlendInto,
  computeEcologyCameraWrapInto,
  ECOLOGY_ALTITUDE_FADE_END_M,
  ECOLOGY_BOX_XY_M,
  ECOLOGY_BOX_Z_M,
  ECOLOGY_FLAG,
  ECOLOGY_HERO_COUNT,
  ECOLOGY_LAPTOP_COUNT,
  ECOLOGY_UNIFORM_BYTES,
  ECOLOGY_UNIFORM_FLOATS,
  ECOLOGY_WCAG_MAX_PULSE_HZ,
  ecologyInstanceCountForQuality,
  packEcologyUniformsInto,
  seedToEcologyU32,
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
  const destroyedBuffers: string[] = [];
  let seq = 0;
  const rpEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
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
    createBuffer: vi.fn((desc: { label?: string }) => {
      if (options.failBuffer) throw new Error('OOM');
      const label = `${desc.label ?? 'buf'}-${++seq}`;
      return {
        destroy: vi.fn(() => {
          destroyedBuffers.push(label);
        }),
      };
    }),
    queue: { writeBuffer: vi.fn() },
  };
  return {
    device: device as unknown as GPUDevice,
    raw: device,
    rpEncoder,
    sharedEncoder,
    destroyedBuffers,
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
      s: 120,
      u: 40,
      h: 4,
      yaw: 0.25,
      pitch: 0.05,
      fovRad: 1.15,
      timeS: 10,
      prevTs0: 0,
      prevS: 120,
      prevU: 40,
      prevH: 4,
      tick: 1,
      tickTimeMs: 0,
    },
    origin: { ts0: 0, s: 120, u: 40, h: 4 },
    ring: debugRing(),
    timeS: 10,
    quality: 'high',
    width: 1280,
    height: 720,
    ...overrides,
  } as HifiFrameContext;
}

describe('render-ecology CPU math, WGSL source, discovery, and pass lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('auto-discovers strictly behind ?flags=ecology between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'ecology');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(ECOLOGY_FLAG);
    expect(flag).toBe(ECOLOGY_FLAG);
    expect(ECOLOGY_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(ECOLOGY_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ecology')).toBe(false);
    expect(enabledPasses(all, new Set([ECOLOGY_FLAG])).some((p) => p.id === 'ecology')).toBe(true);
    expect(ECOLOGY_SHADER_WGSL).toContain('fn vs');
    expect(ECOLOGY_SHADER_WGSL).toContain('fn fs');
  });

  it('computes seasonal blend cleanly, zeroes vacuum/high-altitude, and enforces reducedMotion', () => {
    const ring = debugRing();
    const vacuum = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const out = {
      sporeGain: 0,
      bloomGain: 0,
      mistGain: 0,
      stressMix: 0,
      seasonSin: 0,
      seasonCos: 1,
      pulseHz: 0,
      driftScale: 1,
    };

    computeEcologyBlendInto(vacuum, 1, 1, 2, null, false, null, out);
    expect(out.bloomGain + out.sporeGain + out.mistGain).toBe(0);

    computeEcologyBlendInto(ring, 1, 1, ECOLOGY_ALTITUDE_FADE_END_M + 10, null, false, null, out);
    expect(out.bloomGain + out.sporeGain + out.mistGain).toBe(0);

    computeEcologyBlendInto(
      ring,
      0.85,
      1,
      5,
      {
        totalProducer: 0.9,
        totalConsumer: 0.6,
        damage: 0.25,
        growthScale: 1.2,
        wetnessScale: 1.4,
        seasonPhaseDeg: 90,
      },
      false,
      null,
      out,
    );
    expect(out.bloomGain).toBeGreaterThan(0.2);
    expect(out.sporeGain).toBeGreaterThan(0.2);
    expect(out.mistGain).toBeGreaterThan(0.1);
    expect(out.pulseHz).toBe(ECOLOGY_WCAG_MAX_PULSE_HZ);
    expect(out.pulseHz).toBeLessThanOrEqual(0.25);
    expect(out.driftScale).toBe(1);
    expect(out.seasonSin).toBeCloseTo(1, 5);

    computeEcologyBlendInto(ring, 0.85, 1, 5, null, true, null, out);
    expect(out.pulseHz).toBe(0);
    expect(out.driftScale).toBe(0.15);

    const wrap = computeEcologyCameraWrapInto(
      ECOLOGY_BOX_XY_M * 3 + ECOLOGY_BOX_XY_M * 0.5,
      -ECOLOGY_BOX_XY_M * 0.25,
      ECOLOGY_BOX_Z_M * 1.25,
      { sFrac: 0, uFrac: 0, hFrac: 0 },
    );
    expect(wrap.sFrac).toBeCloseTo(0.5, 5);
    expect(wrap.uFrac).toBeCloseTo(0.75, 5);
    expect(wrap.hFrac).toBeCloseTo(0.25, 5);

    const packed = packEcologyUniformsInto(
      new Float32Array(ECOLOGY_UNIFORM_FLOATS),
      wrap,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      seedToEcologyU32(ring.seed),
      out,
      [1, 0.95, 0.9],
      [0, 0, 0],
      true,
    );
    expect(packed.byteLength).toBe(ECOLOGY_UNIFORM_BYTES);
    for (let i = 0; i < packed.length; i++) {
      expect(Number.isFinite(packed[i])).toBe(true);
    }
    expect(packed[15]).toBe(1); // reducedMotion = 1
  });

  it('guards #initToken stale preemption, OOM rollback, sync pipeline fallback, partial targets, and try/finally cleanup', async () => {
    const ring = debugRing();

    // 1. #initToken cancels stale async init when destroy() interrupts.
    let resolvePipe!: () => void;
    const delayed = new Promise<void>((r) => {
      resolvePipe = r;
    });
    const m1 = makeMockDevice({ delayPipeline: delayed });
    const p1 = createEcologyPass() as EcologyPass;
    const initProm = p1.init(m1.device, ring);
    p1.destroy();
    resolvePipe();
    await initProm;
    expect(m1.raw.createBuffer).not.toHaveBeenCalled();

    // 2. OOM on paramsBuffer after pipeline throws cleanly without leak.
    const m2 = makeMockDevice({ failBuffer: true });
    const p2 = createEcologyPass() as EcologyPass;
    await expect(p2.init(m2.device, ring)).rejects.toThrow('OOM');

    // 3. Sync pipeline fallback + inactive / vacuum / zero-viewport skips + coalescing partial targets.
    const m3 = makeMockDevice({ syncOnly: true });
    const p3 = createEcologyPass() as EcologyPass;
    await p3.init(m3.device, ring);
    const ctx = makeCtx(m3.rpEncoder, {
      quality: 'high',
      sharedColorPass: {
        encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
      targets: { internalWidth: Number.NaN } as unknown as HifiFrameContext['targets'],
    });
    p3.encode(ctx);
    expect(p3.lastActive).toBe(true);
    expect(p3.lastCoalesced).toBe(true);
    expect(p3.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(m3.sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);

    // hasDepth=true without hasReadOnlyDepth rejects coalescing and renders standalone laptop instance count.
    p3.encode(
      makeCtx(m3.rpEncoder, {
        quality: 'low',
        sharedColorPass: {
          encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    expect(p3.lastCoalesced).toBe(false);
    expect(p3.lastInstanceCount).toBe(ECOLOGY_LAPTOP_COUNT);

    // hasDepth=true with hasReadOnlyDepth=true coalesces cleanly into the shared read-only depth pass (#2080).
    p3.encode(
      makeCtx(m3.rpEncoder, {
        quality: 'low',
        sharedColorPass: {
          encoder: m3.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      }),
    );
    expect(p3.lastCoalesced).toBe(true);
    expect(p3.lastInstanceCount).toBe(ECOLOGY_LAPTOP_COUNT);

    // Inactive gate suppresses all GPU work.
    p3.setActive(false);
    p3.encode(ctx);
    expect(p3.lastInstanceCount).toBe(0);
    expect(p3.lastSkipReason).toBe('inactive');

    // 4. Standalone draw throw closes render pass inside try/finally cleanly.
    const m4 = makeMockDevice({ throwOnDraw: true });
    const p4 = createEcologyPass() as EcologyPass;
    await p4.init(m4.device, ring);
    expect(() => p4.encode(makeCtx(m4.rpEncoder))).toThrow('draw failure');
    expect(m4.rpEncoder.end).toHaveBeenCalledTimes(1);
    p3.destroy();
    p4.destroy();
  });

  it('meets Rule-9 CPU encode budget via measureBudget', async () => {
    const m = makeMockDevice();
    const pass = createEcologyPass() as EcologyPass;
    const ring = debugRing();
    await pass.init(m.device, ring);
    const ctx = makeCtx(m.rpEncoder, {
      sharedColorPass: {
        encoder: m.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    });
    pass.setEcologyState({
      totalProducer: 0.85,
      totalConsumer: 0.65,
      damage: 0.1,
      growthScale: 1.1,
      wetnessScale: 1.2,
      seasonPhaseDeg: 135,
    });

    const stats = await measureBudget(
      () => {
        pass.encode(ctx);
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );
    console.info(
      `[render-ecology] encode CPU: best=${stats.ms.toFixed(4)} ms (${stats.normalisedMs.toFixed(4)} ms norm, factor ${stats.runnerFactor.toFixed(2)}, real budget 0.25 ms)`,
    );
    // Real budget: <= 0.25 ms; 10x CI ceiling per Rule 9.
    expect(stats.normalisedMs).toBeLessThan(0.25 * 10);
    pass.destroy();
  });

  it('guards WGSL pulseFreq clamp, strict [0,1) wrap, prototype quality key, 0-target fallback, extreme ts0 & isolated teardown (#2104)', async () => {
    expect(ECOLOGY_SHADER_WGSL).toContain('clamp(eco.box.w / 0.25, 0.0, 1.0)');
    expect(ecologyInstanceCountForQuality('toString' as unknown as 'low')).toBe(
      ECOLOGY_LAPTOP_COUNT,
    );

    const wrap = computeEcologyCameraWrapInto(-1e-17, -ECOLOGY_BOX_XY_M, -ECOLOGY_BOX_Z_M, {
      sFrac: 0,
      uFrac: 0,
      hFrac: 0,
    });
    expect(wrap.sFrac).toBe(0);
    expect(Object.is(wrap.sFrac, -0)).toBe(false);
    expect(wrap.uFrac).toBe(0);
    expect(Object.is(wrap.uFrac, -0)).toBe(false);
    expect(wrap.hFrac).toBe(0);
    expect(Object.is(wrap.hFrac, -0)).toBe(false);

    const packed = packEcologyUniformsInto(
      new Float32Array(ECOLOGY_UNIFORM_FLOATS),
      null as unknown as { sFrac: number; uFrac: number; hFrac: number },
      0,
      0,
      0,
      Number.NaN,
      {
        sporeGain: Number.NaN,
        bloomGain: 2,
        mistGain: -1,
        stressMix: Number.POSITIVE_INFINITY,
        seasonSin: Number.NaN,
        seasonCos: Number.NEGATIVE_INFINITY,
        pulseHz: -5,
        driftScale: -2,
      },
      [-1, Number.NaN, 2],
      null as unknown as readonly [number, number, number],
      false,
    );
    for (let i = 0; i < packed.length; i++) {
      expect(Number.isFinite(packed[i]), `packed[${i}]`).toBe(true);
    }
    expect(packed[7]).toBe(0);
    expect(packed[24]).toBe(0);
    expect(packed[25]).toBe(1);

    // 0/negative targets.internalWidth/Height fall back to ctx.width/ctx.height, and extreme ts0 wraps finitely.
    const written: Float32Array[] = [];
    let destroyCalls = 0;
    const endThrowRp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(() => {
        throw new Error('simulated rp.end throw');
      }),
    };
    let lastDesc: GPURenderPassDescriptor | undefined;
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
      queue: {
        writeBuffer: vi.fn((_buf: GPUBuffer, _off: number, data: ArrayBufferView) => {
          written.push(new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4));
        }),
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createEcologyPass() as EcologyPass;
    await pass.init(device, ring);
    pass.encode(
      makeCtx(endThrowRp, {
        width: 1440,
        height: 900,
        targets: {
          internalWidth: 0,
          internalHeight: -4,
          outputWidth: 1440,
          outputHeight: 900,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
        view: {
          ts0: 1e308,
          s: 14,
          u: 0,
          h: 4,
          yaw: 0,
          pitch: 0,
          fovRad: 1.15,
          timeS: 10,
          prevTs0: 0,
          prevS: 0,
          prevU: 0,
          prevH: 4,
          tick: 1,
          tickTimeMs: 0,
        } as unknown as HifiFrameContext['view'],
      }),
    );
    expect(pass.lastActive).toBe(true);
    expect(sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1440, 900, 0, 1);
    const uBuf = written[0];
    expect(uBuf).toBeDefined();
    expect(Number.isFinite(uBuf?.[0])).toBe(true);
    expect(uBuf?.[0]).toBeGreaterThanOrEqual(0);
    expect(uBuf?.[0]).toBeLessThan(1);

    // Throwing rp.end() still clears #colorAttachment.view and applies standalone dynres viewport/scissor.
    expect(() =>
      pass.encode(
        makeCtx(endThrowRp, {
          width: 1280,
          height: 720,
          targets: {
            internalWidth: 960,
            internalHeight: 540,
            outputWidth: 1280,
            outputHeight: 720,
          } as unknown as HifiFrameContext['targets'],
          encoder: {
            beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
              lastDesc = desc;
              return endThrowRp;
            }),
          } as unknown as GPUCommandEncoder,
          colorView: { tag: 'color-end-throw' } as unknown as GPUTextureView,
        }),
      ),
    ).toThrow(/simulated rp\.end throw/);
    expect(endThrowRp.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(endThrowRp.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(Array.from(lastDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

    // Missing frameUniforms skips cleanly without throwing.
    pass.encode(makeCtx(endThrowRp, { frameUniforms: undefined as unknown as GPUBuffer }));
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // destroy() isolates throwing buffer.destroy() and resets state idempotently.
    expect(() => pass.destroy()).not.toThrow();
    expect(destroyCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(() => pass.destroy()).not.toThrow();
  });

  it('guards missing depthView, encoder, layout, and uncoalesced color targets before buffer writes or bindGroup rebuilds', async () => {
    const mock = makeMockDevice();
    const pass = createEcologyPass() as EcologyPass;
    const ring = debugRing();
    await pass.init(mock.device, ring);

    // 1. Missing depthView / encoder skips immediately with zero writeBuffer or createBindGroup calls.
    pass.encode(makeCtx(mock.rpEncoder, { depthView: undefined as unknown as GPUTextureView }));
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(makeCtx(mock.rpEncoder, { encoder: undefined as unknown as GPUCommandEncoder }));
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // 2. Missing colorView + non-coalescible / missing sharedColorPass.encoder skips BEFORE writeBuffer & createBindGroup.
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: undefined,
      }),
    );
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: { encoder: undefined as unknown as GPURenderPassEncoder, hasDepth: false },
      }),
    );
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: false,
        },
      }),
    );
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(
      makeCtx(mock.rpEncoder, {
        encoder: {} as unknown as GPUCommandEncoder,
        sharedColorPass: undefined,
      }),
    );
    expect(pass.lastActive).toBe(false);
    expect(pass.lastSkipReason).toBe('uninitialized');

    expect(mock.raw.queue.writeBuffer).not.toHaveBeenCalled();
    expect(mock.raw.createBindGroup).not.toHaveBeenCalled();

    // 3. Domain skip reasons ('vacuum', 'inactive') remain intact ahead of target checks.
    pass.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    pass.encode(makeCtx(mock.rpEncoder, { colorView: undefined as unknown as GPUTextureView }));
    expect(pass.lastSkipReason).toBe('vacuum');

    pass.setRing(ring);
    pass.setActive(false);
    pass.encode(makeCtx(mock.rpEncoder, { colorView: undefined as unknown as GPUTextureView }));
    expect(pass.lastSkipReason).toBe('inactive');

    // 4. Re-activating with valid read-only-depth sharedColorPass draws & coalesces cleanly.
    pass.setActive(true);
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      }),
    );
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    expect(mock.raw.queue.writeBuffer).toHaveBeenCalledTimes(1);
    expect(mock.raw.createBindGroup).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
