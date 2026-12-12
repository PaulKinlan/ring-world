// Node unit & contract tests for Archlight & Nocturnal Moonbow (`?flags=lunar-moonbow`, order 388).

import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  createLunarMoonbowScratch,
  estimateNocturnalHumidity,
  lunarMoonbowOneillBandPairCount,
  packLunarMoonbowInto,
  resolveMoonbowHabitat,
  wrapLunarMoonbowAbsS,
} from './model.ts';
import {
  buildLunarMoonbowShaderWgsl,
  createLunarMoonbowPass,
  flag,
  LUNAR_MOONBOW_SHADER_F16_WGSL,
  LUNAR_MOONBOW_SHADER_WGSL,
  LunarMoonbowPass,
} from './pass.ts';
import {
  LUNAR_MOONBOW_FLAG,
  LUNAR_MOONBOW_MAX_HDR_CAP,
  LUNAR_MOONBOW_MIN_FOREGROUND_DIST_M,
  LUNAR_MOONBOW_PASS_ORDER,
  LUNAR_MOONBOW_UNIFORM_BYTES,
  LUNAR_MOONBOW_UNIFORM_FLOATS,
  type LunarMoonbowViewInput,
} from './types.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
  };
}

function makeOneillRing(bands: number, overrides: Partial<RingSpec> = {}): RingSpec {
  return makeOpenRing({
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
    ...overrides,
  });
}

function makeView(overrides: Partial<LunarMoonbowViewInput> = {}): LunarMoonbowViewInput {
  return {
    ts0: 0,
    s: 1_250,
    u: 40,
    h: 120,
    yaw: 0,
    pitch: 0.28,
    fovRad: 1.15,
    ...overrides,
  };
}

function createFakeGpu() {
  const writeBuffers: Array<{ size: number; data: Float32Array }> = [];
  const draws: Array<{ vertexCount: number; instanceCount: number; coalesced: boolean }> = [];
  const viewports: Array<{ w: number; h: number }> = [];
  let destroyedBuffers = 0;

  const device = {
    features: {
      has: (feat: string) => feat === 'shader-f16',
    },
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
        const copy = new Float32Array(src.slice(byteOffset, byteOffset + size));
        writeBuffers.push({ size, data: copy });
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    ring: RingSpec,
    view: LunarMoonbowViewInput,
    opts: {
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      shared?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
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
      draw: (vertexCount: number, instanceCount = 1) => {
        draws.push({ vertexCount, instanceCount, coalesced: true });
      },
    } as unknown as GPURenderPassEncoder;

    const sharedColorPass =
      sharedMode === 'none'
        ? undefined
        : {
            encoder: sharedEnc,
            hasDepth: sharedMode === 'writable-depth',
            hasReadOnlyDepth: sharedMode === 'readonly-depth',
          };

    return {
      ring,
      view: { ...view, timeS: opts.timeS ?? 10 },
      timeS: opts.timeS ?? 10,
      width: opts.width ?? 1280,
      height: opts.height ?? 720,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {
        beginRenderPass: () => ({
          setViewport: (_x: number, _y: number, w: number, h: number) => {
            viewports.push({ w, h });
          },
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (vertexCount: number, instanceCount = 1) => {
            draws.push({ vertexCount, instanceCount, coalesced: false });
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
    writeBuffers,
    draws,
    viewports,
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('lunar-moonbow pass & model', () => {
  it('exports auto-discovery flag, unused order 388, and valid f32/f16 WGSL invariants', () => {
    expect(flag).toBe(LUNAR_MOONBOW_FLAG);
    expect(flag).toBe('lunar-moonbow');
    expect(LUNAR_MOONBOW_PASS_ORDER).toBe(388);
    expect(LUNAR_MOONBOW_UNIFORM_BYTES).toBe(144);

    const pass = createLunarMoonbowPass();
    expect(pass).toBeInstanceOf(LunarMoonbowPass);
    expect(pass.name).toBe('lunar-moonbow');
    expect(pass.order).toBe(388);

    const f32 = LUNAR_MOONBOW_SHADER_WGSL;
    const f16 = LUNAR_MOONBOW_SHADER_F16_WGSL;
    expect(f16).toContain('enable f16;');
    expect(f32).not.toContain('enable f16;');
    expect(buildLunarMoonbowShaderWgsl(true)).toBe(f16);
    expect(f32).not.toMatch(/\bpow\s*\(/);
    expect(f32).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
    expect(f32).not.toMatch(/\bdiscard\b/);
    expect(f32).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
    expect(f32).toContain('clampLunarMoonbowHdr');
    expect(f16).toContain('clampLunarMoonbowHdr');

    // Angular & horizon early-outs must run BEFORE textureLoad(depthTex) inside fn fs(.
    const fsBody = f32.slice(f32.indexOf('fn fs('));
    const idxHorizon = fsBody.indexOf('horizonVis <= 0.002');
    const idxCone = fsBody.indexOf('cosAnti < lm.archDeg.z');
    const idxDepthLoad = fsBody.indexOf('textureLoad(depthTex');
    expect(idxHorizon).toBeGreaterThan(0);
    expect(idxCone).toBeGreaterThan(idxHorizon);
    expect(idxDepthLoad).toBeGreaterThan(idxCone);

    // Reversed-Z foreground occlusion guard (<= minDist -> 0) and Option B sky mask present.
    expect(fsBody).toContain('linearDist <= minDist');
    expect(fsBody).toContain('lmOptionBSkyMask(rd)');
  });

  it('normalizes open-ring, Option B (even 6 & odd 3 bands), and skips Option A opaque cylinders', () => {
    const open = makeOpenRing();
    const optB6 = makeOneillRing(6);
    const optB3 = makeOneillRing(3);
    const optA = makeOneillRing(1);

    expect(resolveMoonbowHabitat(open)).toEqual({ mode: 'open-ring', bandPairs: 0 });
    expect(resolveMoonbowHabitat(optB6)).toEqual({ mode: 'oneill-option-b', bandPairs: 3 });
    expect(resolveMoonbowHabitat(optB3)).toEqual({ mode: 'oneill-option-b', bandPairs: 3 });
    expect(resolveMoonbowHabitat(optA)).toBeNull();
  });

  it('enforces all strict 0-draw skip gates (disabled, daylight, dry-clear, vacuum, wrecked, option-a, zero-viewport, invalid-view, away)', async () => {
    const gpu = createFakeGpu();
    const ring = makeOpenRing();
    const pass = createLunarMoonbowPass();
    await pass.init(gpu.device, ring);

    // Nocturnal archlight behind camera (-x) -> antiLight points along +x (yaw = 0).
    const nightOverride = {
      sunElevRad: -0.45,
      archLightDir: [-0.88, 0, 0.47] as const,
      humidity: 0.78,
    };
    const view = makeView({ yaw: 0, pitch: 0.25 });

    // 1. Disabled
    pass.setActive(false);
    pass.setDebugOverride(nightOverride);
    pass.encode(gpu.makeCtx(ring, view));
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setActive(true);

    // 2. Daylight (sunElevRad >= -0.02)
    pass.setDebugOverride({ ...nightOverride, sunElevRad: 0.15 });
    pass.encode(gpu.makeCtx(ring, view));
    expect(pass.lastSkipReason).toBe('daylight');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Dry / clear (arid generator or low humidity)
    pass.setDebugOverride({ ...nightOverride, humidity: 0.05 });
    pass.encode(gpu.makeCtx(ring, view));
    expect(pass.lastSkipReason).toBe('dry-clear');
    expect(pass.lastDrawCalls).toBe(0);

    const desertRing = { ...ring, generator: 'desert-dunes-v1' } as unknown as RingSpec;
    expect(estimateNocturnalHumidity(desertRing, 0.2, 0, 80)).toBeLessThan(0.12);
    pass.setDebugOverride({ sunElevRad: -0.45, archLightDir: [-0.88, 0, 0.47] });
    pass.encode(gpu.makeCtx(desertRing, view));
    expect(pass.lastSkipReason).toBe('dry-clear');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Vacuum (density <= 0.02)
    pass.setDebugOverride(nightOverride);
    pass.encode(
      gpu.makeCtx(makeOpenRing({ atmosphere: { ...ring.atmosphere, density: 0.01 } }), view),
    );
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Wrecked
    const wreckedRing = { ...ring, condition: 'wrecked' } as unknown as RingSpec;
    pass.encode(gpu.makeCtx(wreckedRing, view));
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. Option A opaque closed cylinder
    pass.encode(gpu.makeCtx(makeOneillRing(1), view));
    expect(pass.lastSkipReason).toBe('option-a');
    expect(pass.lastDrawCalls).toBe(0);

    // 7. Zero viewport
    pass.encode(gpu.makeCtx(ring, view, { width: 0, height: 720 }));
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    // 8. Invalid view (NaN pitch)
    pass.encode(gpu.makeCtx(ring, makeView({ pitch: Number.NaN })));
    expect(pass.lastSkipReason).toBe('invalid-view');
    expect(pass.lastDrawCalls).toBe(0);

    // 9. Looking directly away from antiLight (yaw = PI faces lightDir = -x)
    pass.encode(gpu.makeCtx(ring, makeView({ yaw: Math.PI, pitch: 0.25 })));
    expect(pass.lastSkipReason).toBe('away');
    expect(pass.lastDrawCalls).toBe(0);

    // Confirm zero GPU buffer writes or draw calls occurred across all 9 skip gates (and 0 lazy boot buffers allocated)!
    expect(gpu.writeBuffers.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.destroy();
    expect(gpu.destroyedBuffers).toBe(0);
  });

  it('packs active open-ring & Option B uniforms, freezes bit-for-bit under reducedMotion, and coalesces with HiFi-TAA dynres viewport', async () => {
    const gpu = createFakeGpu();
    const ring = makeOpenRing();
    const optB = makeOneillRing(6);
    const pass = createLunarMoonbowPass({ reducedMotion: true });
    await pass.init(gpu.device, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);

    const nightOverride = {
      sunElevRad: -0.5,
      archLightDir: [-0.88, 0, 0.47] as const,
      humidity: 0.8,
    };
    pass.setDebugOverride(nightOverride);
    const view = makeView({ yaw: 0, pitch: 0.12 });

    // Reduced motion at t = 10s vs t = 950s must produce byte-identical uniforms and dedup the 2nd GPU upload to 0 bytes.
    const scratchCheck = createLunarMoonbowScratch();
    const uCheckA = new Float32Array(LUNAR_MOONBOW_UNIFORM_FLOATS);
    const uCheckB = new Float32Array(LUNAR_MOONBOW_UNIFORM_FLOATS);
    packLunarMoonbowInto(
      ring,
      view,
      10,
      960,
      540,
      true,
      true,
      nightOverride,
      scratchCheck,
      uCheckA,
      false,
    );
    packLunarMoonbowInto(
      ring,
      view,
      950,
      960,
      540,
      true,
      true,
      nightOverride,
      scratchCheck,
      uCheckB,
      false,
    );
    expect(new Uint8Array(uCheckA.buffer)).toEqual(new Uint8Array(uCheckB.buffer));

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        shared: 'readonly-depth',
        timeS: 10,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastHabitatMode).toBe('open-ring');
    expect(pass.lastBandPairs).toBe(0);
    expect(pass.lastUploadedBytes).toBe(LUNAR_MOONBOW_UNIFORM_BYTES);
    expect(gpu.viewports[0]).toEqual({ w: 960, h: 540 });

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        shared: 'readonly-depth',
        timeS: 950,
      }),
    );
    expect(gpu.writeBuffers.length).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    const w0 = gpu.writeBuffers[0];
    expect(w0).toBeDefined();
    if (!w0) return;
    expect(w0.data[19]).toBeCloseTo(LUNAR_MOONBOW_MAX_HDR_CAP, 5);
    expect(w0.data[20]).toBe(0); // animTimeS === 0
    expect(w0.data[22]).toBeCloseTo(LUNAR_MOONBOW_MIN_FOREGROUND_DIST_M, 5);
    expect(w0.data[31]).toBe(0); // motionScale === 0

    // Option B (6 bands -> 3 pairs) with standalone fallback when shared pass has writable depth.
    gpu.viewports.length = 0;
    pass.setRing(optB);
    pass.setReducedMotion(false);
    pass.encode(
      gpu.makeCtx(optB, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        shared: 'writable-depth',
        timeS: 42,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastUploadedBytes).toBe(LUNAR_MOONBOW_UNIFORM_BYTES);
    expect(gpu.viewports).toEqual([{ w: 960, h: 540 }]);
    const w1 = gpu.writeBuffers[1];
    expect(w1).toBeDefined();
    if (!w1) return;
    expect(w1.data[30]).toBe(3);
    expect(w1.data[31]).toBe(1);

    pass.destroy();
  });

  it('meets warm CPU uniform packing budget (< 0.05 ms target, 0.5 ms Rule-9 10x cap)', async () => {
    const ring = makeOpenRing();
    const view = makeView({ yaw: 0, pitch: 0.12 });
    const scratch = createLunarMoonbowScratch();
    const uniforms = new Float32Array(LUNAR_MOONBOW_UNIFORM_FLOATS);
    const override = {
      sunElevRad: -0.5,
      archLightDir: [-0.88, 0, 0.47] as const,
      humidity: 0.8,
    };

    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packLunarMoonbowInto(
          ring,
          view,
          10 + i * 0.016,
          1920,
          1080,
          true,
          false,
          override,
          scratch,
          uniforms,
          false,
        );
      }
    });
    const perFrameMs = normalisedMs / 64;
    // Real budget: < 0.05 ms/frame; Rule-9 test cap: 10x = 0.50 ms/frame.
    console.info(`cpu.lunar-moonbow packLunarMoonbowInto = ${perFrameMs.toFixed(4)} ms/frame`);
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('declares VS depthTex Early-Z zCutoff, binds depthTex to VERTEX|FRAGMENT, and picks ro-depth pipeline when hasReadOnlyDepth is true', async () => {
    for (const src of [LUNAR_MOONBOW_SHADER_WGSL, LUNAR_MOONBOW_SHADER_F16_WGSL]) {
      const vsBody = src.slice(src.indexOf('fn vs('), src.indexOf('fn fs('));
      expect(vsBody).toContain('textureDimensions(depthTex, 0)');
      expect(vsBody).toContain(
        'out.pos = vec4<f32>(ndc, select(zCutoff, 2.0, depthTexMissing), 1.0);',
      );
    }

    const gpu = createFakeGpu();
    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const origCreateBgl = gpu.device.createBindGroupLayout.bind(gpu.device);
    gpu.device.createBindGroupLayout = ((desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push([...desc.entries]);
      return origCreateBgl(desc);
    }) as GPUDevice['createBindGroupLayout'];

    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const pipelines: GPURenderPipeline[] = [];
    const origCreatePipe = gpu.device.createRenderPipelineAsync.bind(gpu.device);
    gpu.device.createRenderPipelineAsync = (async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      await origCreatePipe(desc);
      const pipe = {
        label: desc.label ?? `lm-${pipelineDescs.length}`,
      } as unknown as GPURenderPipeline;
      pipelines.push(pipe);
      return pipe;
    }) as GPUDevice['createRenderPipelineAsync'];

    const ring = makeOpenRing();
    const pass = createLunarMoonbowPass();
    await pass.init(gpu.device, ring);
    expect(pipelineDescs).toHaveLength(0);
    await pass.warmupGpu();

    expect(bglEntries[0]?.find((e) => e.binding === 1)?.visibility).toBe(0x3);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    pass.setDebugOverride({
      sunElevRad: -0.5,
      archLightDir: [-0.88, 0, 0.47],
      humidity: 0.85,
      strength: 0.95,
    });
    const view = makeView({ yaw: 0, pitch: 0.12 });

    const roUsed: GPURenderPipeline[] = [];
    const roCtx = gpu.makeCtx(ring, view, { shared: 'readonly-depth' }) as unknown as {
      sharedColorPass?: {
        encoder: GPURenderPassEncoder;
        hasDepth: boolean;
        hasReadOnlyDepth: boolean;
      };
    };
    const roEnc = roCtx.sharedColorPass?.encoder;
    expect(roEnc).toBeDefined();
    if (roEnc && roCtx.sharedColorPass) {
      roCtx.sharedColorPass.hasDepth = true;
      roCtx.sharedColorPass.hasReadOnlyDepth = true;
      const origSet = roEnc.setPipeline.bind(roEnc);
      roEnc.setPipeline = ((p: GPURenderPipeline) => {
        roUsed.push(p);
        origSet(p);
      }) as GPURenderPassEncoder['setPipeline'];
    }
    pass.encode(roCtx as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(roUsed[0]).toBe(pipelines[1]);

    const depthlessUsed: GPURenderPipeline[] = [];
    const dlCtx = gpu.makeCtx(ring, view, { shared: 'none' });
    const origBegin = dlCtx.encoder.beginRenderPass.bind(dlCtx.encoder);
    dlCtx.encoder.beginRenderPass = ((desc: GPURenderPassDescriptor) => {
      const rp = origBegin(desc);
      const origSet = rp.setPipeline.bind(rp);
      rp.setPipeline = ((p: GPURenderPipeline) => {
        depthlessUsed.push(p);
        origSet(p);
      }) as GPURenderPassEncoder['setPipeline'];
      return rp;
    }) as GPUCommandEncoder['beginRenderPass'];
    pass.encode(dlCtx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(depthlessUsed[0]).toBe(pipelines[0]);

    pass.destroy();
  });

  it('handles overflow-safe ts0 wrap, defaulted oneill-banded-v1, coalesced path without standalone colorView, and async-to-sync + shader-f16 fallback', async () => {
    const ring = makeOpenRing();
    const wrapped = wrapLunarMoonbowAbsS({ ts0: 1e305, s: 75 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapLunarMoonbowAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    const defaultedOptB = makeOpenRing({
      ends: 'caps',
      bands: undefined,
      generator: '  ONeill-Banded-V1 ',
      radiusM: 4_000,
      widthM: 32_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
    });
    expect(lunarMoonbowOneillBandPairCount(defaultedOptB)).toBe(3);
    expect(resolveMoonbowHabitat(defaultedOptB)).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(lunarMoonbowOneillBandPairCount({ ...defaultedOptB, bands: 40 })).toBeLessThanOrEqual(
      12,
    );
    expect(
      estimateNocturnalHumidity(
        { ...ring, generator: '  DESERT-DUNES-V1  ' } as unknown as RingSpec,
        0.2,
        0,
        80,
      ),
    ).toBeLessThan(0.12);

    // Async-to-sync and shader-f16 -> f32 fallback in init().
    const gpu = createFakeGpu();
    const shaderCodes: string[] = [];
    gpu.device.createShaderModule = ((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    }) as unknown as GPUDevice['createShaderModule'];
    gpu.device.createRenderPipelineAsync = (async () => {
      throw new Error('async pipeline failed');
    }) as unknown as GPUDevice['createRenderPipelineAsync'];
    let syncAttempts = 0;
    gpu.device.createRenderPipeline = (() => {
      syncAttempts += 1;
      if (syncAttempts === 1) throw new Error('f16 pipeline rejected');
      return {};
    }) as unknown as GPUDevice['createRenderPipeline'];

    const pass = createLunarMoonbowPass();
    await pass.init(gpu.device, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    expect(shaderCodes[0]).toContain('enable f16;');
    expect(shaderCodes[1]).not.toContain('enable f16;');

    pass.setDebugOverride({
      sunElevRad: -0.5,
      archLightDir: [-0.88, 0, 0.47],
      humidity: 0.85,
      strength: 0.95,
    });
    const view = makeView({ yaw: 0, pitch: 0.12 });

    // Invalid standalone encoder skips BEFORE writeBuffer.
    const badStandalone = gpu.makeCtx(ring, view, { shared: 'none' });
    (badStandalone as { encoder: unknown }).encoder = {};
    pass.encode(badStandalone);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(gpu.writeBuffers.length).toBe(0);

    // Coalesced sharedColorPass succeeds without standalone colorView or encoder.
    const coalescedNoColor = gpu.makeCtx(ring, view, { shared: 'readonly-depth' });
    (coalescedNoColor as { colorView: unknown }).colorView = undefined;
    (coalescedNoColor as { encoder: unknown }).encoder = undefined;
    pass.encode(coalescedNoColor);
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    pass.destroy();
  });
});
