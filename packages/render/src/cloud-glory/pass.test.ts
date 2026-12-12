import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  CLOUD_GLORY_MAX_HDR_CAP,
  CLOUD_GLORY_MIN_AIR_DENSITY,
  CLOUD_GLORY_MIN_ALT_M,
  CLOUD_GLORY_MIN_DOT_FWD,
  CLOUD_GLORY_MIN_SUN_VIS,
  CLOUD_GLORY_MIN_SUN_Z,
  CLOUD_GLORY_UNIFORM_BYTES,
  CLOUD_GLORY_UNIFORM_FLOATS,
  type CloudGlorySkipReason,
  computeCloudGloryStrength,
  createCloudGloryPackScratch,
  packCloudGloryUniformsInto,
  wrapCloudGloryAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createCloudGloryPass, {
  buildCloudGloryShaderWgsl,
  CLOUD_GLORY_PASS_ORDER,
  CLOUD_GLORY_SHADER_F16_WGSL,
  CLOUD_GLORY_SHADER_WGSL,
  CLOUD_GLORY_VERTEX_COUNT,
  type CloudGloryPass,
  flag,
} from './pass.ts';

function makeMockGpuHarness(hasF16 = false, failF16Compile = false) {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let lastDrawVertexCount = 0;
  let beginPassCalls = 0;
  const shaderCodes: string[] = [];
  const pipelineDescs: GPURenderPipelineDescriptor[] = [];
  const fakeDevice = {
    features: { has: (f: string) => hasF16 && f === 'shader-f16' },
    createShaderModule: (desc: { code: string }) => {
      if (failF16Compile && desc.code.includes('enable f16;')) {
        throw new Error('simulated f16 compile failure');
      }
      shaderCodes.push(desc.code);
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      return {};
    },
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      return {};
    },
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    opts: {
      h?: number;
      yaw?: number;
      pitch?: number;
      timeS?: number;
      sharedMode?: 'none' | 'depthless' | 'readonly-depth';
      omitStandaloneTargets?: boolean;
    } = {},
  ) =>
    ({
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: opts.h ?? 500,
        yaw: opts.yaw ?? Math.PI,
        pitch: opts.pitch ?? -0.55,
        fovRad: 1.15,
      },
      timeS: opts.timeS ?? 0,
      width: 1920,
      height: 1080,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: opts.omitStandaloneTargets ? undefined : ({} as GPUTextureView),
      encoder: opts.omitStandaloneTargets
        ? undefined
        : {
            beginRenderPass: () => {
              beginPassCalls++;
              return {
                setViewport: () => {},
                setScissorRect: () => {},
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: (vCount: number) => {
                  drawCalls++;
                  lastDrawVertexCount = vCount;
                },
                end: () => {},
              };
            },
          },
      sharedColorPass:
        opts.sharedMode && opts.sharedMode !== 'none'
          ? {
              hasDepth: opts.sharedMode === 'readonly-depth',
              hasReadOnlyDepth: opts.sharedMode === 'readonly-depth',
              encoder: {
                setViewport: () => {},
                setScissorRect: () => {},
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: (vCount: number) => {
                  drawCalls++;
                  lastDrawVertexCount = vCount;
                },
              },
            }
          : undefined,
    }) as unknown as Parameters<CloudGloryPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    shaderCodes,
    pipelineDescs,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls, lastDrawVertexCount }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
      lastDrawVertexCount = 0;
    },
  };
}

describe('CloudGloryPass (Node unit)', () => {
  it('auto-discovers behind ?flags=cloud-glory at order 344 between clouds and resolve', () => {
    const all = [{ id: 'cloud-glory', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'cloud-glory');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CLOUD_GLORY_PASS_ORDER).toBe(PASS_ORDER.clouds + 34);
    expect(CLOUD_GLORY_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CLOUD_GLORY_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-glory')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'cloud-glory')).toBe(true);
  });

  it('enforces altitude/night/airless/behind/off-screen skips, left-handed camRight, and 0-byte reducedMotion freeze', () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: CLOUD_GLORY_MIN_AIR_DENSITY },
    };

    expect(computeCloudGloryStrength(ring, CLOUD_GLORY_MIN_ALT_M, 1, 0.5)).toBe(0);
    expect(computeCloudGloryStrength(ring, 500, 1, 0.5)).toBeGreaterThan(0.7);
    expect(computeCloudGloryStrength(ring, 500, CLOUD_GLORY_MIN_SUN_VIS, 0.5)).toBe(0);
    expect(computeCloudGloryStrength(ring, 500, 1, CLOUD_GLORY_MIN_SUN_Z)).toBe(0);

    const uniforms = new Float32Array(CLOUD_GLORY_UNIFORM_FLOATS);
    const scratch = createCloudGloryPackScratch();
    const res = {
      skip: false,
      reason: 'ok' as CloudGlorySkipReason,
      strength: 0,
      dotFwd: 0,
      antiNdcX: 0,
      antiNdcY: 0,
    };

    // Sun at +x, +z (elev 0.55 rad) -> anti-solar is (-cos(0.55), 0, -sin(0.55)),
    // which aligns directly with camera at yaw = pi, pitch = -0.55.
    const sunElev = 0.55;
    const sunDir = [Math.cos(sunElev), 0, Math.sin(sunElev)] as const;
    const alignedView = { ts0: 0, s: 0, u: 0, h: 550, yaw: Math.PI, pitch: -sunElev, fovRad: 1.15 };

    // 1. Airless skip.
    packCloudGloryUniformsInto(
      uniforms,
      vacuumRing,
      alignedView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('vacuum');

    // 2. Low-altitude skip (<= 120 m).
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      { ...alignedView, h: CLOUD_GLORY_MIN_ALT_M },
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('low-altitude');

    // 3. Night skip.
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      alignedView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir, sunVisible: CLOUD_GLORY_MIN_SUN_VIS },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('night');

    // 4. Below-horizon skip.
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      alignedView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [1, 0, 0.04], sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('below-horizon');

    // 5. Behind-camera skip (looking toward the sun instead of anti-solar).
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      { ...alignedView, yaw: 0, pitch: 0.4 },
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('behind-camera');
    expect(res.dotFwd).toBeLessThanOrEqual(CLOUD_GLORY_MIN_DOT_FWD);

    // 6. Off-screen skip (in front hemisphere dotFwd > 0.25, but pitched far above anti-solar).
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      { ...alignedView, pitch: 0.48 },
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('off-screen');
    expect(res.dotFwd).toBeGreaterThan(CLOUD_GLORY_MIN_DOT_FWD);

    // 7. Active pack at yaw = 0 (sun at -x -> anti-solar at +x) verifies left-handed camRight = (0, 1, 0),
    //    HDR cap <= 0.30, and exact 0-byte reducedMotion freeze across advancing timeS.
    const backSun = [-Math.cos(sunElev), 0, Math.sin(sunElev)] as const;
    const yaw0View = { ts0: 0, s: 0, u: 0, h: 550, yaw: 0, pitch: -sunElev, fovRad: 1.15 };
    packCloudGloryUniformsInto(
      uniforms,
      ring,
      yaw0View,
      1920,
      1080,
      14.2,
      true,
      scratch,
      { sunDir: backSun, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(uniforms[4]).toBeCloseTo(0, 6);
    expect(uniforms[5]).toBeCloseTo(1, 6);
    expect(uniforms[6]).toBeCloseTo(0, 6);
    expect(uniforms[11]).toBe(0);
    expect(uniforms[19]).toBeCloseTo(CLOUD_GLORY_MAX_HDR_CAP, 5);
    const snap = new Uint8Array(uniforms.buffer.slice(0));

    packCloudGloryUniformsInto(
      uniforms,
      ring,
      yaw0View,
      1920,
      1080,
      789.4,
      true,
      scratch,
      { sunDir: backSun, sunVisible: 1 },
      res,
      false,
    );
    expect(new Uint8Array(uniforms.buffer)).toEqual(snap);

    // 8. Overflow-safe wrapCloudGloryAbsS stays finite at ts0 = 1e305 and normalizes -0 -> 0.
    const wrappedHuge = wrapCloudGloryAbsS({ ts0: 1e305, s: 250 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapCloudGloryAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);
  });

  it('fast-skips with 0 GPU work, coalesces into depthless/readOnlyDepth sharedColorPass, selects conditional f16 with fallback, dedups steady-state uploads, and audits WGSL', async () => {
    const f16Wgsl = buildCloudGloryShaderWgsl(true);
    const f32Wgsl = buildCloudGloryShaderWgsl(false);
    expect(f16Wgsl).toBe(CLOUD_GLORY_SHADER_F16_WGSL);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias cg_f = f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias cg_f = f32;');
    expect(CLOUD_GLORY_VERTEX_COUNT).toBe(36);

    for (const src of [CLOUD_GLORY_SHADER_WGSL, f16Wgsl, f32Wgsl]) {
      expect(src).toContain('fn vs(');
      expect(src).toContain('fn fs(');
      expect(src).toContain('override CG_EARLY_Z: bool = false;');
      expect(src).toContain('textureLoad(depthTex');
      expect(src).toContain('!(sceneDepth > 1e-6)');
      expect(src).toContain('fn clampCloudGloryHdr(');
      expect(src).not.toContain('pow(');
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth|discard)\b/);
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    const pass = createCloudGloryPass() as CloudGloryPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const f16Harness = makeMockGpuHarness(true);
    await pass.init(f16Harness.fakeDevice, ring);
    expect(f16Harness.pipelineDescs.length).toBe(0);
    await pass.warmupGpu();
    expect(pass.usesF16).toBe(true);
    expect(f16Harness.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);
    expect(f16Harness.pipelineDescs.length).toBe(2);
    expect(f16Harness.pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(f16Harness.pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);
    expect(f16Harness.pipelineDescs[1]?.depthStencil?.depthCompare).toBe('less');
    expect(f16Harness.pipelineDescs[1]?.fragment?.constants).toEqual({ CG_EARLY_Z: 1 });

    const harness = makeMockGpuHarness(false);
    await pass.init(harness.fakeDevice, ring);
    await pass.warmupGpu();
    expect(pass.usesF16).toBe(false);
    expect(harness.shaderCodes[0]).not.toContain('enable f16;');

    const sunDir = [Math.cos(0.55), 0, Math.sin(0.55)] as const;
    pass.setDebugOverride({ sunDir, sunVisible: 1 });

    // Low altitude -> 0 GPU writes/draws.
    pass.encode(harness.makeCtx({ h: 60 }));
    expect(pass.lastSkipReason).toBe('low-altitude');
    expect(harness.getCounts()).toEqual({
      writeBufferCalls: 0,
      drawCalls: 0,
      beginPassCalls: 0,
      lastDrawVertexCount: 0,
    });

    // High altitude + readOnlyDepth sharedColorPass (even without standalone colorView/encoder!) -> coalesces cleanly.
    pass.encode(
      harness.makeCtx({ h: 550, sharedMode: 'readonly-depth', omitStandaloneTargets: true }),
    );
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(CLOUD_GLORY_UNIFORM_BYTES);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().beginPassCalls).toBe(0);
    expect(harness.getCounts().lastDrawVertexCount).toBe(CLOUD_GLORY_VERTEX_COUNT);

    // Steady-state / reducedMotion frame with identical uniforms uploads 0 bytes.
    pass.setReducedMotion(true);
    pass.encode(harness.makeCtx({ h: 550, timeS: 10, sharedMode: 'readonly-depth' }));
    const writesBeforeDedup = harness.getCounts().writeBufferCalls;
    pass.encode(harness.makeCtx({ h: 550, timeS: 90, sharedMode: 'readonly-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(harness.getCounts().writeBufferCalls).toBe(writesBeforeDedup);
    pass.setReducedMotion(false);

    // Missing standalone targets returns cleanly BEFORE writeBuffer.
    harness.resetCounts();
    pass.encode(
      harness.makeCtx({ h: 550, timeS: 33, sharedMode: 'none', omitStandaloneTargets: true }),
    );
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(harness.getCounts().writeBufferCalls).toBe(0);

    // Standalone pass also emits 36-vertex dodecagon.
    harness.resetCounts();
    pass.encode(harness.makeCtx({ h: 550, sharedMode: 'none' }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(harness.getCounts().beginPassCalls).toBe(1);
    expect(harness.getCounts().lastDrawVertexCount).toBe(CLOUD_GLORY_VERTEX_COUNT);

    // shader-f16 -> f32 compile fallback degrades cleanly.
    const fallbackHarness = makeMockGpuHarness(true, true);
    const fallbackPass = createCloudGloryPass() as CloudGloryPass;
    await fallbackPass.init(fallbackHarness.fakeDevice, ring);
    await fallbackPass.warmupGpu();
    expect(fallbackPass.usesF16).toBe(false);
    fallbackPass.destroy();

    // Inactive -> 0 GPU work.
    harness.resetCounts();
    pass.setActive(false);
    pass.encode(harness.makeCtx({ h: 550, sharedMode: 'depthless' }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts()).toEqual({
      writeBufferCalls: 0,
      drawCalls: 0,
      beginPassCalls: 0,
      lastDrawVertexCount: 0,
    });

    // Lifecycle & mid-warmup destroy cancellation.
    pass.destroy();
    pass.destroy();

    const triggerResolves: Array<() => void> = [];
    const slowDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolves.push(() => resolve({}));
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    await pass.init(slowDevice, ring);
    const warmupPromise = pass.warmupGpu();
    pass.destroy();
    while (triggerResolves.length > 0) triggerResolves.shift()?.();
    await warmupPromise;
    pass.encode(harness.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
