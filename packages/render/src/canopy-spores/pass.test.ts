// Node unit & contract tests for Sunlit Woodland Golden Pollen & Dusk Forest Spores
// (`?flags=canopy-spores`, order 399).

import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildCanopySporesShaderWgsl,
  CANOPY_SPORES_SHADER_F16_WGSL,
  CANOPY_SPORES_SHADER_WGSL,
  CanopySporesPass,
  createCanopySporesPass,
  flag,
} from './pass.ts';
import {
  CANOPY_SPORES_FLAG,
  CANOPY_SPORES_MAX_HDR_CAP,
  CANOPY_SPORES_MAX_HIGH,
  CANOPY_SPORES_MAX_LOW,
  CANOPY_SPORES_PASS_ORDER,
  CANOPY_SPORES_UNIFORM_BYTES,
  type CanopySporesHeightSampler,
  type CanopySporesViewInput,
  classifyCanopySporesBiome,
  createCanopySporesScratch,
  isCanopySporesInOneillWindow,
  packCanopySporesInto,
} from './placement.ts';

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'oneill-banded-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<CanopySporesViewInput> = {}): CanopySporesViewInput {
  return {
    ts0: 0,
    s: 1_200,
    u: 0,
    h: 52,
    yaw: 0,
    pitch: 0.05,
    fovRad: 1.2,
    ...overrides,
  };
}

const woodlandSampler: CanopySporesHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 38 + 20 * Math.sin(worldS * 0.025) * Math.cos(uM * 0.025);
};

const oceanOnlySampler: CanopySporesHeightSampler = () => -15;

function createFakeGpu() {
  const writes: Array<{ size: number; data: Float32Array }> = [];
  const draws: Array<{ vertices: number; instances: number; coalesced: boolean }> = [];
  const viewports: Array<{ w: number; h: number }> = [];
  let destroyedBuffers = 0;

  const device = {
    features: { has: (feat: string) => feat === 'shader-f16' },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: (desc: { size: number }) => ({
      size: desc.size,
      destroy: () => {
        destroyedBuffers++;
      },
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (
        _buf: unknown,
        _offset: number,
        src: ArrayBuffer,
        byteOffset: number,
        size: number,
      ) => {
        writes.push({ size, data: new Float32Array(src.slice(byteOffset, byteOffset + size)) });
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    ring: RingSpec,
    view: CanopySporesViewInput,
    opts: {
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      quality?: 'low' | 'high';
      shared?: 'none' | 'depth' | 'readonly-depth' | 'depthless';
      timeS?: number;
    } = {},
  ): FrameContext => {
    const sharedMode = opts.shared ?? 'none';
    const sharedEnc = {
      setViewport: (_x: number, _y: number, w: number, h: number) => {
        viewports.push({ w, h });
      },
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: (vertices: number, instances = 1) => {
        draws.push({ vertices, instances, coalesced: true });
      },
    } as unknown as GPURenderPassEncoder;

    const sharedColorPass =
      sharedMode === 'none'
        ? undefined
        : {
            encoder: sharedEnc,
            hasDepth: sharedMode === 'depth' || sharedMode === 'readonly-depth',
            hasReadOnlyDepth: sharedMode === 'readonly-depth',
          };

    return {
      ring,
      view: { ...view, timeS: opts.timeS ?? 12 },
      timeS: opts.timeS ?? 12,
      width: opts.width ?? 1280,
      height: opts.height ?? 720,
      quality: opts.quality ?? 'high',
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (vertices: number, instances = 1) => {
            draws.push({ vertices, instances, coalesced: false });
          },
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
      sharedColorPass,
      targets:
        opts.internalWidth !== undefined && opts.internalHeight !== undefined
          ? { internalWidth: opts.internalWidth, internalHeight: opts.internalHeight }
          : undefined,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    writes,
    draws,
    viewports,
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('canopy-spores pass & placement', () => {
  it('exports auto-discovery flag, unused order 399, and valid f32/f16 WGSL invariants', () => {
    expect(flag).toBe(CANOPY_SPORES_FLAG);
    expect(flag).toBe('canopy-spores');
    expect(CANOPY_SPORES_PASS_ORDER).toBe(399);
    expect(CANOPY_SPORES_UNIFORM_BYTES).toBe(80);

    const pass = createCanopySporesPass();
    expect(pass).toBeInstanceOf(CanopySporesPass);
    expect(pass.name).toBe('canopy-spores');
    expect(pass.order).toBe(399);

    const f32 = CANOPY_SPORES_SHADER_WGSL;
    const f16 = CANOPY_SPORES_SHADER_F16_WGSL;
    expect(f16).toContain('enable f16;');
    expect(f32).not.toContain('enable f16;');
    expect(buildCanopySporesShaderWgsl(true)).toBe(f16);
    expect(f32).toContain('cylinderCamRelPos(');
    expect(f32).not.toMatch(/\bpow\s*\(/);
    expect(f32).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('classifies woodland/lush/barren generators and strictly excludes O’Neill Option B glass window strips (even 6 & odd 3 bands)', () => {
    expect(classifyCanopySporesBiome(makeRing('cloud-forest-v1'))).toBe('lush-rich');
    expect(classifyCanopySporesBiome(makeRing('terraced-garden-v1'))).toBe('lush-rich');
    expect(classifyCanopySporesBiome(makeRing('karst-towers-v1'))).toBe('lush-rich');
    expect(classifyCanopySporesBiome(makeRing('braided-delta-v1'))).toBe('lush-rich');
    expect(classifyCanopySporesBiome(makeRing('ring-v1'))).toBe('woodland');
    expect(classifyCanopySporesBiome(makeRing('oneill-banded-v1'))).toBe('woodland');
    expect(classifyCanopySporesBiome(makeRing('archipelago-v1'))).toBe('woodland');
    expect(classifyCanopySporesBiome(makeRing('alpine-fjord-v1'))).toBe('woodland');
    expect(classifyCanopySporesBiome(makeRing('desert-dunes-v1'))).toBe('barren-skip');
    expect(classifyCanopySporesBiome(makeRing('salt-flats-v1'))).toBe('barren-skip');
    expect(classifyCanopySporesBiome(makeRing('glacial-icecap-v1'))).toBe('barren-skip');
    expect(classifyCanopySporesBiome(makeRing('volcanic-caldera-v1'))).toBe('barren-skip');

    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const circ = cyl.circumferenceM;
      // Middle of Land Strip 1 (sNorm = 1/12 => phase = 0.25 < 0.5) -> safe.
      expect(isCanopySporesInOneillWindow(cyl, circ * (1 / 12), 12)).toBe(false);
      // Middle of Window Strip 1 (sNorm = 3/12 => phase = 0.75 >= 0.5) -> excluded.
      expect(isCanopySporesInOneillWindow(cyl, circ * (3 / 12), 12)).toBe(true);
      // Near land/window boundary within 1.5% margin -> excluded.
      expect(isCanopySporesInOneillWindow(cyl, circ * (0.5 / 3 - 0.002), 12)).toBe(true);
    }
  });

  it('enforces all strict 0-draw skip gates (disabled, barren-skip, deep-night, vacuum, wrecked, high-altitude, no-woodland, zero-viewport)', async () => {
    const gpu = createFakeGpu();
    const lushRing = makeRing('cloud-forest-v1');
    const pass = createCanopySporesPass({ heightSampler: woodlandSampler });
    await pass.init(gpu.device, lushRing);

    const view = makeView();

    // 1. Disabled
    pass.setActive(false);
    pass.setDebugOverride({ sunElevRad: 0.4 });
    pass.encode(gpu.makeCtx(lushRing, view));
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setActive(true);

    // 2. Barren generators
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'glacial-icecap-v1',
      'volcanic-caldera-v1',
    ]) {
      pass.encode(gpu.makeCtx(makeRing(gen), view));
      expect(pass.lastSkipReason).toBe('barren-skip');
      expect(pass.lastDrawCalls).toBe(0);
    }

    // 3. Deep night (< -0.18 rad)
    pass.setDebugOverride({ sunElevRad: -0.35 });
    pass.encode(gpu.makeCtx(lushRing, view));
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Vacuum (density <= 0.02)
    pass.setDebugOverride({ sunElevRad: 0.4 });
    pass.encode(
      gpu.makeCtx(
        makeRing('cloud-forest-v1', {
          atmosphere: { ...lushRing.atmosphere, density: 0.01 },
        }),
        view,
      ),
    );
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Wrecked
    const wreckedRing = { ...lushRing, condition: 'wrecked' } as unknown as RingSpec;
    pass.encode(gpu.makeCtx(wreckedRing, view));
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. High altitude (> 120 m AGL) — first frame probes once; second steady frame in same cell takes 0 probes!
    pass.encode(gpu.makeCtx(lushRing, makeView({ h: 300 })));
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastProbes).toBe(1);
    pass.encode(gpu.makeCtx(lushRing, makeView({ h: 305 })));
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);

    // 7. No woodland (deep ocean only)
    pass.setHeightSampler(oceanOnlySampler);
    pass.encode(gpu.makeCtx(lushRing, makeView({ h: 25 })));
    expect(pass.lastSkipReason).toBe('no-woodland');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setHeightSampler(woodlandSampler);

    // 8. Zero viewport
    pass.encode(gpu.makeCtx(lushRing, view, { width: 0, height: 720 }));
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.destroy();
    expect(gpu.destroyedBuffers).toBe(2);
  });

  it('uses warm-frame 0-probe cell & AGL cache, blends day pollen -> dusk spores, freezes 0-byte under reducedMotion, and coalesces with HiFi-TAA dynres viewport', async () => {
    const gpu = createFakeGpu();
    const ring = makeRing('cloud-forest-v1');
    const pass = createCanopySporesPass({
      reducedMotion: true,
      heightSampler: woodlandSampler,
    });
    await pass.init(gpu.device, ring);
    expect(pass.usingF16).toBe(true);

    const view = makeView();
    pass.setDebugOverride({ sunElevRad: 0.42 });

    // Cold frame populates cache; warm frame hits 0-probe cache with byte-identical uniforms across +500 s.
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        timeS: 10,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCacheHit).toBe(false);
    expect(pass.lastProbes).toBeGreaterThan(0);
    expect(pass.lastSporeCount).toBeGreaterThan(0);
    expect(pass.lastSporeCount).toBeLessThanOrEqual(CANOPY_SPORES_MAX_HIGH);
    expect(pass.lastDuskBlend).toBeCloseTo(0, 4);
    expect(gpu.viewports[0]).toEqual({ w: 960, h: 540 });

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        timeS: 510,
      }),
    );
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    const u0 = gpu.writes[0];
    const u1 = gpu.writes[2];
    expect(u0).toBeDefined();
    expect(u1).toBeDefined();
    if (!u0 || !u1) return;
    expect(new Uint8Array(u0.data.buffer)).toEqual(new Uint8Array(u1.data.buffer));
    expect(u0.data[2]).toBe(0); // animTimeS === 0
    expect(u0.data[3]).toBe(0); // motionScale === 0
    expect(u0.data[8]).toBeCloseTo(CANOPY_SPORES_MAX_HDR_CAP, 5);

    // Dusk sun elevation (-0.06 rad) shifts duskBlend -> 1, low quality caps <= 64, standalone fallback on depthless.
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunElevRad: -0.06 });
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1280,
        height: 720,
        quality: 'low',
        shared: 'depthless',
        timeS: 30,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDuskBlend).toBeCloseTo(1, 4);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastSporeCount).toBeLessThanOrEqual(CANOPY_SPORES_MAX_LOW);

    pass.destroy();
  });

  it('meets warm CPU spore packing budget (< 0.05 ms target, 0.5 ms Rule-9 10x cap)', async () => {
    const ring = makeRing('cloud-forest-v1');
    const view = makeView();
    const scratch = createCanopySporesScratch();
    const override = { sunElevRad: 0.42 };

    packCanopySporesInto(
      ring,
      view,
      10,
      1920,
      1080,
      true,
      false,
      true,
      woodlandSampler,
      override,
      scratch,
    );

    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packCanopySporesInto(
          ring,
          view,
          10 + i * 0.016,
          1920,
          1080,
          true,
          false,
          true,
          woodlandSampler,
          override,
          scratch,
        );
      }
    });
    const perFrameMs = normalisedMs / 64;
    // Real budget: < 0.05 ms/frame; Rule-9 test cap: 10x = 0.50 ms/frame.
    console.info(`cpu.canopy-spores warm packCanopySporesInto = ${perFrameMs.toFixed(4)} ms/frame`);
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('scales standalone fallback viewport under HiFi-TAA dynres, skips missing beginRenderPass cleanly, and clears views when end() throws', async () => {
    const ring = makeRing('cloud-forest-v1');
    const pass = createCanopySporesPass({ heightSampler: woodlandSampler });
    const gpu = createFakeGpu();
    await pass.init(gpu.device, ring);

    const view = makeView();
    pass.setDebugOverride({ sunElevRad: 0.42 });

    const standaloneVp: Array<{ w: number; h: number }> = [];
    const baseCtx = gpu.makeCtx(ring, view, {
      width: 1920,
      height: 1080,
      internalWidth: 960,
      internalHeight: 540,
      quality: 'high',
      shared: 'none',
      timeS: 12,
    }) as HifiFrameContext;

    pass.encode({
      ...baseCtx,
      encoder: {
        beginRenderPass: () => ({
          setViewport: (_x: number, _y: number, w: number, h: number) =>
            standaloneVp.push({ w, h }),
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(standaloneVp).toEqual([{ w: 960, h: 540 }]);

    const writesBeforeGuard = gpu.writes.length;
    pass.encode({
      ...baseCtx,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(gpu.writes.length).toBe(writesBeforeGuard);

    let clearedAfterThrow = false;
    let capturedDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('synthetic end error');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      }),
    ).toThrow('synthetic end error');
    const colorAtt = Array.from(capturedDesc?.colorAttachments ?? [])[0];
    clearedAfterThrow =
      colorAtt?.view === undefined && capturedDesc?.depthStencilAttachment?.view === undefined;
    expect(clearedAfterThrow).toBe(true);

    pass.destroy();
  });
});
