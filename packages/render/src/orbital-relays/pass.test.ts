import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createOrbitalRelaysPackResult,
  createOrbitalRelaysScratch,
  orbitalRelaysOneillBandPairCount,
  orbitalRelaysWindowMask,
  packOrbitalRelaysInto,
  resolveOrbitalRelaysHabitatMode,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  flag,
  ORBITAL_RELAYS_PASS_ORDER,
  ORBITAL_RELAYS_SHADER_F16_WGSL,
  ORBITAL_RELAYS_SHADER_WGSL,
  OrbitalRelaysPass,
} from './pass.ts';
import {
  ORBITAL_RELAYS_FLAG,
  ORBITAL_RELAYS_UNIFORM_BYTES,
  ORBITAL_RELAYS_UNIFORM_FLOATS,
} from './types.ts';

function makeOpenRing(condition?: string): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261210n,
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

describe('OrbitalRelaysPass (M6 ?flags=orbital-relays)', () => {
  it('auto-discovers behind ?flags=orbital-relays at unused order 333 (PASS_ORDER.clouds + 23)', () => {
    expect(flag).toBe(ORBITAL_RELAYS_FLAG);
    expect(ORBITAL_RELAYS_PASS_ORDER).toBe(PASS_ORDER.clouds + 23);
    expect(ORBITAL_RELAYS_PASS_ORDER).toBe(333);
    expect(ORBITAL_RELAYS_PASS_ORDER).toBeGreaterThan(331);
    expect(ORBITAL_RELAYS_PASS_ORDER).toBeLessThan(335);

    const discovered = [{ id: 'orbital-relays', module: localPassModule }] satisfies PassEntry[];
    const withFlag = enabledPasses(discovered, new Set([ORBITAL_RELAYS_FLAG]));
    const withoutFlag = enabledPasses(discovered, new Set());
    const found = withFlag.find((p) => p.id === 'orbital-relays');
    expect(found).toBeDefined();
    expect(found?.module.flag).toBe(ORBITAL_RELAYS_FLAG);
    expect(found?.module.default().order).toBe(333);
    expect(withoutFlag.some((p) => p.id === 'orbital-relays')).toBe(false);
  });

  it('classifies open-ring, O’Neill Option A, and Option B (normalizing even 6 & odd 3 bands)', () => {
    expect(resolveOrbitalRelaysHabitatMode(makeOpenRing())).toEqual({
      mode: 'open-ring',
      bandPairs: 0,
    });
    expect(resolveOrbitalRelaysHabitatMode(makeOneillRing('option-a'))).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });
    expect(resolveOrbitalRelaysHabitatMode(makeOneillRing('option-b', 6))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveOrbitalRelaysHabitatMode(makeOneillRing('option-b', 3))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
  });

  it('fast-skips wrecked, underground, disabled, and zero-viewport zero-alloc', () => {
    const scratch = createOrbitalRelaysScratch();
    const out = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
    const res = createOrbitalRelaysPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0 };

    const rActive = packOrbitalRelaysInto(
      makeOpenRing(),
      view,
      50,
      1280,
      720,
      false,
      null,
      scratch,
      out,
      false,
      res,
    );
    expect(rActive).toBe(res);
    expect(rActive.active).toBe(true);
    expect(out[11]).toBe(0);

    expect(
      packOrbitalRelaysInto(
        makeOpenRing('wrecked'),
        view,
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('wrecked');

    expect(
      packOrbitalRelaysInto(
        makeOpenRing(),
        { ...view, h: -10 },
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('underground');

    expect(
      packOrbitalRelaysInto(
        makeOpenRing(),
        view,
        50,
        1280,
        720,
        false,
        { enabled: false },
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('disabled');

    expect(
      packOrbitalRelaysInto(makeOpenRing(), view, 50, 0, 720, false, null, scratch, out, false, res)
        .reason,
    ).toBe('zero-viewport');
  });

  it('freezes animTimeS to exact 0 under reducedMotion and masks O’Neill Option B interior vs exterior', () => {
    const optB = makeOneillRing('option-b', 6);
    const scratch = createOrbitalRelaysScratch();
    const outA = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
    const outB = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
    const view = { ...emptyViewState(), h: 10, yaw: 0, pitch: 0.45, fovRad: 1.0 };

    packOrbitalRelaysInto(optB, view, 12, 1280, 720, true, null, scratch, outA, false);
    packOrbitalRelaysInto(optB, view, 888, 1280, 720, true, null, scratch, outB, false);
    expect(outA[13]).toBe(0);
    expect(outA[19]).toBe(1);
    expect(outA[11]).toBe(1);
    expect(Array.from(outA)).toEqual(Array.from(outB));

    // Interior surface view -> Option B bandPairs = 3.
    expect(outA[22]).toBe(3);
    // Exterior orbital view (`h > 0.65 * R`) -> unmasked (`0`).
    packOrbitalRelaysInto(
      optB,
      { ...view, h: 2_600 },
      12,
      1280,
      720,
      false,
      null,
      scratch,
      outB,
      false,
    );
    expect(outB[22]).toBe(0);

    expect(orbitalRelaysWindowMask(0, 1, 0, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(orbitalRelaysWindowMask(0, 0, 1, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(orbitalRelaysWindowMask(0, 0, 1, 0, 0.99, 5, 0.08, 3)).toBeGreaterThan(0.95);
  });

  it('pairs standalone beginRenderPass with applySharedColorViewport and meets WGSL hygiene', async () => {
    for (const src of [ORBITAL_RELAYS_SHADER_WGSL, ORBITAL_RELAYS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      for (const m of src.matchAll(
        /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      const fsBody = src.slice(src.indexOf('fn fs_main')).replace(/\/\/.*$/gm, '');
      const depthIdx = fsBody.indexOf('textureLoad(depthTex');
      const bandIdx = fsBody.indexOf('ray.z < orp.band.x');
      const laneIdx = fsBody.indexOf('abs(laneY) > 0.36');
      const winIdx = fsBody.indexOf('or_oneill_window_mask(ray)');
      expect(bandIdx).toBeGreaterThan(0);
      expect(laneIdx).toBeGreaterThan(0);
      expect(winIdx).toBeGreaterThan(0);
      expect(bandIdx).toBeLessThan(depthIdx);
      expect(laneIdx).toBeLessThan(depthIdx);
      expect(winIdx).toBeLessThan(depthIdx);
    }
    expect(ORBITAL_RELAYS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(ORBITAL_RELAYS_UNIFORM_BYTES).toBe(128);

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

    const pass = new OrbitalRelaysPass();
    const ring = makeOpenRing();
    await pass.init(fakeDevice, ring);
    expect(pass.usingF16).toBe(true);

    pass.encode({
      device: fakeDevice,
      encoder: { beginRenderPass: () => fakePass },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0 },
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

  it('compiles OR_EARLY_Z equal read-only depth pipeline, emits draw(6), and handles sync fallback & teardown', async () => {
    for (const src of [ORBITAL_RELAYS_SHADER_WGSL, ORBITAL_RELAYS_SHADER_F16_WGSL]) {
      expect(src).toContain('override OR_EARLY_Z: bool = false;');
      expect(src).toContain('fn or_include_bound_pt(');
    }

    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const syncDevice = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return { label: desc.label };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const drawCalls: number[][] = [];
    const sharedEncoder = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: (...args: number[]) => drawCalls.push(args),
    } as unknown as GPURenderPassEncoder;

    const pass = new OrbitalRelaysPass();
    const ring = makeOpenRing();
    await pass.init(syncDevice, ring);
    expect(pass.usingF16).toBe(false);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'equal',
    });
    expect(pipelineDescs[1]?.vertex.constants).toBeUndefined();
    expect(pipelineDescs[1]?.fragment?.constants).toEqual({ OR_EARLY_Z: 1 });

    pass.encode({
      device: syncDevice,
      encoder: {
        beginRenderPass: () => {
          throw new Error('should coalesce');
        },
      },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0 },
      ring,
      timeS: 20,
      width: 1280,
      height: 720,
      quality: 'high',
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext);

    expect(pass.lastCoalesced).toBe(true);
    expect(drawCalls).toEqual([[6, 1, 0, 0]]);
    pass.destroy();
  });

  it('packs uniforms well inside CPU budget (real target < 0.05 ms/call)', async () => {
    const ring = makeOpenRing();
    const scratch = createOrbitalRelaysScratch();
    const out = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
    const res = createOrbitalRelaysPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0 };

    const m = await measureBudget(() => {
      packOrbitalRelaysInto(ring, view, 42, 1920, 1080, false, null, scratch, out, false, res);
    });
    console.info(`packOrbitalRelaysInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('normalizes defaulted Option B 3L+3W, eliminates f16 overflow/bare normalize, coalesces without standalone colorView, and uploads 0 B on steady-state reducedMotion', async () => {
    const baseOptB = makeOneillRing('option-b', 6);
    const defaultedOptB = {
      ...baseOptB,
      ends: 'caps' as const,
      generator: ' ONEILL-BANDED-V1 ',
      bands: undefined,
    } as unknown as RingSpec;
    const nanBandsOptB = { ...defaultedOptB, bands: Number.NaN } as unknown as RingSpec;
    const explicitOptA = { ...defaultedOptB, bands: 1 } as unknown as RingSpec;

    expect(orbitalRelaysOneillBandPairCount(defaultedOptB)).toBe(3);
    expect(orbitalRelaysOneillBandPairCount(nanBandsOptB)).toBe(3);
    expect(orbitalRelaysOneillBandPairCount(explicitOptA)).toBe(0);
    expect(resolveOrbitalRelaysHabitatMode(defaultedOptB)).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveOrbitalRelaysHabitatMode(explicitOptA)).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });

    // WGSL hardening: f32 NaN-safe HDR cap, no bare normalize, f32 denominators (no or_f(45000.0) overflow), depth dims guard.
    for (const src of [ORBITAL_RELAYS_SHADER_WGSL, ORBITAL_RELAYS_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampOrbitalRelaysHdr(');
      expect(src).not.toContain('normalize(in.rawRay)');
      expect(src).not.toContain('or_f(45000.0)');
      expect(src).not.toContain('or_f(22000.0)');
      expect(src).toContain('if (dim.x > 0u && dim.y > 0u)');
    }

    let writeBufferCalls = 0;
    const fakeDevice = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeBufferCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new OrbitalRelaysPass({ reducedMotion: true });
    const ring = makeOpenRing();
    await pass.init(fakeDevice, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.reducedMotion).toBe(true);

    let sharedDraws = 0;
    const sharedEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    // Coalesces into sharedColorPass even when standalone colorView & encoder are omitted!
    const sharedCtx = {
      device: fakeDevice,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0, timeS: 10 },
      ring,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(ORBITAL_RELAYS_UNIFORM_BYTES);
    expect(writeBufferCalls).toBe(1);

    // Frame 2 under reducedMotion with large advancing timeS draws with 0 bytes uploaded!
    pass.encode({
      ...sharedCtx,
      timeS: 40_000,
      view: { ...sharedCtx.view, timeS: 40_000 },
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBufferCalls).toBe(1);
    expect(sharedDraws).toBe(2);

    // Turning reducedMotion off resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({
      ...sharedCtx,
      timeS: 40_010,
      view: { ...sharedCtx.view, timeS: 40_010 },
    } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(ORBITAL_RELAYS_UNIFORM_BYTES);
    expect(writeBufferCalls).toBe(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
