import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  createRimLaunchPackResult,
  createRimLaunchScratch,
  packRimLaunchPlumesInto,
  resolveRimLaunchHabitatMode,
  rimLaunchWindowMask,
} from './model.ts';
import {
  flag,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  RIM_LAUNCH_PLUMES_SHADER_F16_WGSL,
  RIM_LAUNCH_PLUMES_SHADER_WGSL,
  RimLaunchPlumesPass,
} from './pass.ts';
import {
  RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_UNIFORM_BYTES,
  RIM_LAUNCH_PLUMES_UNIFORM_FLOATS,
} from './types.ts';

function makeOpenRing(density = 1.0, condition?: string): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261210n,
    atmosphere: { ...base.atmosphere, density },
    ...(condition ? { condition } : {}),
  } as RingSpec;
}

function makeOneillRing(variant: 'option-a' | 'option-b', bands?: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261210n,
    ends: 'caps',
    bands: variant === 'option-a' ? 1 : (bands ?? 6),
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
  };
}

describe('RimLaunchPlumesPass (M6 ?flags=rim-launch-plumes)', () => {
  it('auto-discovers behind ?flags=rim-launch-plumes at unused order 339 (PASS_ORDER.clouds + 29)', () => {
    expect(flag).toBe(RIM_LAUNCH_PLUMES_FLAG);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 29);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBe(339);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBeGreaterThan(337);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBeLessThan(PASS_ORDER.post);

    const discovered = discoverPasses();
    const withFlag = enabledPasses(discovered, new Set([RIM_LAUNCH_PLUMES_FLAG]));
    const withoutFlag = enabledPasses(discovered, new Set());
    const found = withFlag.find((p) => p.id === 'rim-launch-plumes');
    expect(found).toBeDefined();
    expect(found?.module.flag).toBe(RIM_LAUNCH_PLUMES_FLAG);
    expect(found?.module.default().order).toBe(339);
    expect(withoutFlag.some((p) => p.id === 'rim-launch-plumes')).toBe(false);
  });

  it('classifies open-ring, O’Neill Option A, and Option B (normalizing even 6 & odd 3 bands)', () => {
    expect(resolveRimLaunchHabitatMode(makeOpenRing())).toEqual({
      mode: 'open-ring',
      bandPairs: 0,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-a'))).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-b', 6))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-b', 3))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
  });

  it('fast-skips wrecked, underground, disabled, and zero-viewport, and supports atmospheric & vacuum rings zero-alloc', () => {
    const scratch = createRimLaunchScratch();
    const out = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const res = createRimLaunchPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    const rAtmo = packRimLaunchPlumesInto(
      makeOpenRing(1.0),
      view,
      50,
      1280,
      720,
      false,
      null,
      scratch,
      out,
      res,
    );
    expect(rAtmo).toBe(res);
    expect(rAtmo.active).toBe(true);
    expect(rAtmo.airFactor).toBeGreaterThan(0.95);

    const rVacuum = packRimLaunchPlumesInto(
      makeOpenRing(0.0),
      view,
      50,
      1280,
      720,
      false,
      null,
      scratch,
      out,
      res,
    );
    expect(rVacuum.active).toBe(true);
    expect(rVacuum.airFactor).toBe(0);

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0, 'wrecked'),
        view,
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        res,
      ).reason,
    ).toBe('wrecked');

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0),
        { ...view, h: -10 },
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        res,
      ).reason,
    ).toBe('underground');

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0),
        view,
        50,
        1280,
        720,
        false,
        { enabled: false },
        scratch,
        out,
        res,
      ).reason,
    ).toBe('disabled');

    expect(
      packRimLaunchPlumesInto(makeOpenRing(1.0), view, 50, 0, 720, false, null, scratch, out, res)
        .reason,
    ).toBe('zero-viewport');
  });

  it('freezes animTimeS to exact 0 under reducedMotion and masks O’Neill Option B interior vs exterior', () => {
    const optB = makeOneillRing('option-b', 6);
    const scratch = createRimLaunchScratch();
    const outA = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const outB = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const view = { ...emptyViewState(), h: 10, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    packRimLaunchPlumesInto(optB, view, 12, 1280, 720, true, null, scratch, outA);
    packRimLaunchPlumesInto(optB, view, 888, 1280, 720, true, null, scratch, outB);
    expect(outA[13]).toBe(0);
    expect(outA[31]).toBe(1);
    expect(Array.from(outA)).toEqual(Array.from(outB));

    // Interior surface view -> Option B bandPairs = 3.
    expect(outA[23]).toBe(3);
    // Exterior orbital view (`h > 0.65 * R`) -> unmasked (`0`).
    packRimLaunchPlumesInto(optB, { ...view, h: 2_600 }, 12, 1280, 720, false, null, scratch, outB);
    expect(outB[23]).toBe(0);

    expect(rimLaunchWindowMask(0, 1, 0, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(rimLaunchWindowMask(0, 0, 1, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(rimLaunchWindowMask(0, 0, 1, 0, 0.99, 5, 0.08, 3)).toBeGreaterThan(0.95);
  });

  it('pairs standalone beginRenderPass with applySharedColorViewport and meets WGSL hygiene', async () => {
    for (const src of [RIM_LAUNCH_PLUMES_SHADER_WGSL, RIM_LAUNCH_PLUMES_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      for (const m of src.matchAll(
        /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      const fsBody = src.slice(src.indexOf('fn fs_main')).replace(/\/\/.*$/gm, '');
      const depthIdx = fsBody.indexOf('textureLoad(depthTex');
      const bandIdx = fsBody.indexOf('ray.z < rl.band.x');
      const winIdx = fsBody.indexOf('rl_oneill_window_mask(ray)');
      expect(bandIdx).toBeGreaterThan(0);
      expect(winIdx).toBeGreaterThan(0);
      expect(bandIdx).toBeLessThan(depthIdx);
      expect(winIdx).toBeLessThan(depthIdx);
    }
    expect(RIM_LAUNCH_PLUMES_SHADER_F16_WGSL).toContain('enable f16;');
    expect(RIM_LAUNCH_PLUMES_UNIFORM_BYTES).toBe(128);

    let viewportArgs: number[] | null = null;
    let scissorArgs: number[] | null = null;
    let draws = 0;
    const fakePass = {
      setViewport: (...a: number[]) => {
        viewportArgs = a;
      },
      setScissorRect: (...a: number[]) => {
        scissorArgs = a;
      },
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        draws++;
      },
      end: () => {},
    };
    const fakeDevice = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const pass = new RimLaunchPlumesPass();
    const ring = makeOpenRing(1.0);
    await pass.init(fakeDevice, ring);
    expect(pass.usingF16).toBe(true);

    pass.encode({
      device: fakeDevice,
      encoder: { beginRenderPass: () => fakePass },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 },
      ring,
      timeS: 20,
      width: 1280,
      height: 720,
      quality: 'high',
    } as unknown as FrameContext);

    expect(draws).toBe(1);
    expect(pass.lastDrawCalls).toBe(1);
    expect(viewportArgs).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(scissorArgs).toEqual([0, 0, 1280, 720]);
    pass.destroy();
  });

  it('packs uniforms well inside CPU budget (real target < 0.05 ms/call)', async () => {
    const ring = makeOpenRing(1.0);
    const scratch = createRimLaunchScratch();
    const out = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const res = createRimLaunchPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    const m = await measureBudget(() => {
      packRimLaunchPlumesInto(ring, view, 42, 1920, 1080, false, null, scratch, out, res);
    });
    console.info(`packRimLaunchPlumesInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });
});
