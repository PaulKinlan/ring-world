import { PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { packSubsunGlitterInto, wrapSubsunGlitterAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildSubsunGlitterShaderWgsl,
  createSubsunGlitterPass,
  flag,
  SUBSUN_GLITTER_HDR_CAP,
  SUBSUN_GLITTER_PASS_ORDER,
  SUBSUN_GLITTER_SHADER_F16_WGSL,
  SUBSUN_GLITTER_SHADER_WGSL,
} from './pass.ts';
import {
  createSubsunGlitterPackResult,
  createSubsunGlitterScratch,
  isSubsunGlitterInOneillWindow,
  isSubsunGlitterVacuum,
  resolveSubsunGlitterHabitatMode,
  SUBSUN_GLITTER_UNIFORM_FLOATS,
} from './types.ts';

function makeView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 1200,
    u: 0,
    h: 1200,
    yaw: 0,
    pitch: -0.65,
    fovRad: 1.15,
    timeS: 10.0,
    ...overrides,
  } as unknown as ViewState;
}

function makeMockDevice(hasF16: boolean) {
  const createdShaders: string[] = [];
  const destroyed: string[] = [];
  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'pl' })),
    createShaderModule: vi.fn((desc: { code: string }) => {
      createdShaders.push(desc.code);
      return { label: 'sm' };
    }),
    createRenderPipelineAsync: vi.fn(async (desc: { label?: string }) => ({
      label: desc.label ?? 'rp',
    })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => ({
      label: desc.label ?? 'buf',
      size: desc.size,
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
    queue: { writeBuffer: vi.fn() },
  };
  return { device: device as unknown as GPUDevice, createdShaders, destroyed };
}

describe('SubsunGlitterPass (?flags=subsun-glitter, order 315)', () => {
  it('registers behind ?flags=subsun-glitter at verified-unused order PASS_ORDER.clouds + 5 (315)', () => {
    const all = [{ id: 'subsun-glitter', module: localPassModule }] satisfies PassEntry[];
    expect(flag).toBe('subsun-glitter');
    expect(SUBSUN_GLITTER_PASS_ORDER).toBe(PASS_ORDER.clouds + 5);
    expect(SUBSUN_GLITTER_PASS_ORDER).toBe(315);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'subsun-glitter')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'subsun-glitter')).toBe(true);
    expect(SUBSUN_GLITTER_HDR_CAP).toBeLessThanOrEqual(0.65);
  });

  it('keeps WGSL power-free, derivative-free, strictly ordered smoothstep(lo < hi), and dual f16/f32 clean', () => {
    const f32Code = buildSubsunGlitterShaderWgsl(false);
    const f16Code = buildSubsunGlitterShaderWgsl(true);
    expect(f32Code).toBe(SUBSUN_GLITTER_SHADER_WGSL);
    expect(f16Code).toBe(SUBSUN_GLITTER_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');
    expect(f16Code).toContain('alias sgf16 = f16;');
    expect(f32Code).toContain('alias sgf16 = f32;');

    for (const src of [f32Code, f16Code]) {
      expect(src).toContain('clampSubsunGlitterHdr(');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('@interpolate(flat, either) subDir');
      expect(src).toContain('frame.viewport.z');
      const matches = src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g);
      let checked = 0;
      for (const m of matches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(6);
    }
  });

  it('normalizes O’Neill Option B even 6 & odd 3 Land-Strip moisture zones', () => {
    const base = debugRing();
    const optionA: RingSpec = {
      ...base,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24_000,
      ends: 'caps',
      bands: 0,
    };
    const optionB6: RingSpec = { ...optionA, bands: 6 };
    const optionB3: RingSpec = { ...optionA, bands: 3 };
    const circ = optionB6.circumferenceM;

    expect(resolveSubsunGlitterHabitatMode(base)).toBe('open-ring');
    expect(resolveSubsunGlitterHabitatMode(optionA)).toBe('oneill-option-a');
    expect(resolveSubsunGlitterHabitatMode(optionB6)).toBe('oneill-option-b');
    expect(resolveSubsunGlitterHabitatMode(optionB3)).toBe('oneill-option-b');

    for (const r of [optionB6, optionB3]) {
      expect(isSubsunGlitterInOneillWindow(r, circ * (1 / 12))).toBe(false);
      expect(isSubsunGlitterInOneillWindow(r, circ * (3 / 12))).toBe(true);
      expect(isSubsunGlitterInOneillWindow(r, circ * (7 / 12))).toBe(true);
    }
  });

  it('enforces night, vacuum, underground, space, looking-away & wrecked fast-skips and packs within CPU budget', async () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.03 },
    };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    expect(isSubsunGlitterVacuum(ring)).toBe(false);
    expect(isSubsunGlitterVacuum(vacuumRing)).toBe(true);

    const scratch = createSubsunGlitterScratch();
    const res = createSubsunGlitterPackResult();
    const uniforms = new Float32Array(SUBSUN_GLITTER_UNIFORM_FLOATS);
    // Sun ahead & above (+x, +z) -> specular subsun directly ahead & below (+x, -z)!
    const sunAhead = { sunDir: [0.76, 0.0, 0.65] as const, sunVisible: 1.0, skyLight: 1.0 };

    // Night skip (sun below horizon)
    packSubsunGlitterInto(
      ring,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      { sunDir: [0.76, 0, -0.2], sunVisible: 0 },
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('night');

    // Vacuum skip
    packSubsunGlitterInto(
      vacuumRing,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('vacuum');

    // Underground skip (< -2 m)
    packSubsunGlitterInto(
      ring,
      makeView({ h: -5 }),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('underground');

    // Space skip (> 18 km)
    packSubsunGlitterInto(
      ring,
      makeView({ h: 20_000 }),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('space');

    // Wrecked skip
    packSubsunGlitterInto(
      wreckedRing,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('wrecked');

    // Looking away from subsun hemisphere (yaw = PI, pitch = +0.6 looking behind & upward)
    packSubsunGlitterInto(
      ring,
      makeView({ yaw: Math.PI, pitch: 0.6 }),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('looking-away');

    // Active downward subsun view packs within CPU budget (< 0.05 ms real; 10x CI = 0.50 ms).
    const N = 200;
    const view = makeView({ yaw: 0, pitch: -0.7, h: 1200 });
    const budget = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packSubsunGlitterInto(
            ring,
            view,
            10 + k * 0.016,
            1920,
            1080,
            true,
            false,
            sunAhead,
            scratch,
            res,
            uniforms,
            false,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    expect(res.active).toBe(true);
    expect(res.skipReason).toBe('ok');
    expect(res.strength).toBeGreaterThan(0.5);
    // Verify specular mirror vector: subsunZ === -abs(sunZ) < 0!
    expect(uniforms[14]).toBeLessThan(-0.6);
    const perFrameRaw = budget.ms / N;
    const perFrameNorm = budget.normalisedMs / N;
    console.info(
      `packSubsunGlitterInto raw=${perFrameRaw.toFixed(4)}ms norm=${perFrameNorm.toFixed(4)}ms (factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameNorm).toBeLessThan(0.5);
  });

  it('compiles shader-f16 & f32 fallback, applies scaled viewport on coalesced & standalone paths, freezes reducedMotion, and cleans up in destroy()', async () => {
    const ring = debugRing();
    for (const hasF16 of [true, false]) {
      const { device, createdShaders, destroyed } = makeMockDevice(hasF16);
      const pass = createSubsunGlitterPass();
      pass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.getStats().usingF16).toBe(hasF16);
      expect(createdShaders[0]?.includes('enable f16;')).toBe(hasF16);

      const sharedSetViewport = vi.fn();
      const sharedDraw = vi.fn();
      const sharedPass = {
        setViewport: sharedSetViewport,
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: sharedDraw,
      };
      const baseCtx: HifiFrameContext = {
        device,
        encoder: {
          beginRenderPass: vi.fn(() => {
            throw new Error('should coalesce');
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        timeS: 51.0,
        dtS: 0.016,
        quality: 'high',
        origin: { absS: 1200, u: 0, h: 1200 },
        ring,
        view: makeView({ yaw: 0, pitch: -0.7, h: 1200, timeS: 51.0 }),
        targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedPass as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      };

      pass.encode(baseCtx);
      expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(sharedDraw).toHaveBeenCalledWith(3, 1);
      expect(pass.getStats().lastCoalesced).toBe(true);
      expect(pass.getLastUniforms()[20]).toBeCloseTo(51.0, 4);

      pass.setReducedMotion(true);
      const standaloneSetViewport = vi.fn();
      const standaloneDraw = vi.fn();
      const standaloneEnd = vi.fn();
      const standaloneCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: undefined,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: standaloneSetViewport,
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: standaloneDraw,
            end: standaloneEnd,
          })),
        } as unknown as GPUCommandEncoder,
      };
      pass.encode(standaloneCtx);
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(standaloneDraw).toHaveBeenCalledWith(3, 1);
      expect(standaloneEnd).toHaveBeenCalledTimes(1);
      expect(pass.getStats().lastCoalesced).toBe(false);
      expect(pass.getLastUniforms()[20]).toBe(0);
      expect(pass.getLastUniforms()[21]).toBe(1);

      // Second steady reducedMotion frame deduplicates upload to exact 0 B!
      pass.encode({ ...standaloneCtx, timeS: 120.0 });
      expect(pass.getStats().lastUploadedBytes).toBe(0);
      expect(device.queue.writeBuffer).toHaveBeenCalledTimes(2);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(destroyed).toContain('subsun-glitter.uniforms');
    }
  });

  it('guards missing standalone encoder/colorView before queue.writeBuffer', async () => {
    const ring = debugRing();
    const { device } = makeMockDevice(true);
    const pass = createSubsunGlitterPass();
    pass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    await pass.init(device, ring);

    const baseCtx: HifiFrameContext = {
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      width: 1920,
      height: 1080,
      timeS: 51.0,
      dtS: 0.016,
      quality: 'high',
      origin: { absS: 1200, u: 0, h: 1200 },
      ring,
      view: makeView({ yaw: 0, pitch: -0.7, h: 1200, timeS: 51.0 }),
    };

    pass.encode(baseCtx);
    pass.encode({
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
    });
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(pass.getStats().drawCalls).toBe(0);
    expect(device.queue.writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('handles extreme ts0 overflow, negative timeS wrapping, trimmed mixed-case wrecked, and shader-f16->f32 compile fallback', async () => {
    const ring = debugRing();
    const wrapped = wrapSubsunGlitterAbsS({ ts0: 1e305, s: 66.25 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const scratch = createSubsunGlitterScratch();
    const res = createSubsunGlitterPackResult();
    const uniforms = new Float32Array(SUBSUN_GLITTER_UNIFORM_FLOATS);
    const sunAhead = { sunDir: [0.76, 0.0, 0.65] as const, sunVisible: 1.0, skyLight: 1.0 };

    packSubsunGlitterInto(
      ring,
      makeView({ ts0: 1e305, s: 66.25, pitch: -0.7 }),
      -35.5,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(true);
    expect(uniforms[20]).toBeGreaterThanOrEqual(0);
    expect(uniforms[20]).toBeLessThan(3600);
    expect(Number.isFinite(uniforms[26])).toBe(true);

    const wreckedMixed = { ...ring, condition: ' WRECKED ' } as unknown as RingSpec;
    packSubsunGlitterInto(
      wreckedMixed,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      sunAhead,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.skipReason).toBe('wrecked');

    let attempts = 0;
    const f16RejectDev = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('simulated f16 compile rejection');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createSubsunGlitterPass();
    await pass.init(f16RejectDev, ring);
    expect(attempts).toBe(3); // 1 rejected f16 + 2 f32 pipelines
    expect(pass.usingF16).toBe(false);
    expect(pass.getStats().usingF16).toBe(false);
    pass.destroy();
  });
});
