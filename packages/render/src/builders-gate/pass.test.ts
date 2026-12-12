import {
  emptyViewState,
  type FrameContext,
  fromAbsS,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  buildersGateOneillBandPairCount,
  buildersGateWindowMask,
  createBuildersGatePackResult,
  createBuildersGateScratch,
  isBuildersGatePosInOneillWindow,
  packBuildersGateInto,
  resolveBuildersGateHabitatMode,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  BUILDERS_GATE_MAX_HDR,
  BUILDERS_GATE_PASS_ORDER,
  BUILDERS_GATE_SHADER_F16_WGSL,
  BUILDERS_GATE_SHADER_WGSL,
  BuildersGatePass,
  createBuildersGatePass,
  flag,
} from './pass.ts';
import {
  BUILDERS_GATE_FLAG,
  BUILDERS_GATE_UNIFORM_BYTES,
  BUILDERS_GATE_UNIFORM_FLOATS,
} from './types.ts';

function makeOpenRing(seed = 42n): RingSpec {
  const base = debugRing();
  return { ...base, seed };
}

function makeOneillRing(variant: 'option-a' | 'option-b', bandCount?: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 108n,
    ends: 'caps',
    bands: variant === 'option-a' ? 1 : (bandCount ?? 6),
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
  };
}

describe('BuildersGatePass (M6 ?flags=builders-gate)', () => {
  it('auto-discovers behind ?flags=builders-gate at unused order 337 (PASS_ORDER.clouds + 27)', () => {
    expect(flag).toBe(BUILDERS_GATE_FLAG);
    expect(BUILDERS_GATE_PASS_ORDER).toBe(PASS_ORDER.clouds + 27);
    expect(BUILDERS_GATE_PASS_ORDER).toBe(337);
    expect(BUILDERS_GATE_PASS_ORDER).toBeGreaterThan(335);
    expect(BUILDERS_GATE_PASS_ORDER).toBeLessThan(PASS_ORDER.post);

    const discovered = [{ id: 'builders-gate', module: localPassModule }] satisfies PassEntry[];
    const withFlag = enabledPasses(discovered, new Set([BUILDERS_GATE_FLAG]));
    const withoutFlag = enabledPasses(discovered, new Set());
    const found = withFlag.find((p) => p.id === 'builders-gate');
    expect(found).toBeDefined();
    expect(found?.module.flag).toBe(BUILDERS_GATE_FLAG);
    expect(found?.module.default().order).toBe(337);
    expect(withoutFlag.some((p) => p.id === 'builders-gate')).toBe(false);
  });

  it('classifies open-ring, O’Neill Option A, and Option B (normalizing even 6 & odd 3 bands)', () => {
    expect(resolveBuildersGateHabitatMode(makeOpenRing())).toEqual({
      mode: 'open-ring',
      bandPairs: 0,
    });
    expect(resolveBuildersGateHabitatMode(makeOneillRing('option-a'))).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });
    expect(resolveBuildersGateHabitatMode(makeOneillRing('option-b', 6))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveBuildersGateHabitatMode(makeOneillRing('option-b', 3))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
  });

  it('culls 0-draw when looking away, underground, disabled, or zero-viewport, and reuses resultOut zero-alloc', () => {
    const ring = makeOpenRing();
    const scratch = createBuildersGateScratch();
    const out = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
    const res = createBuildersGatePackResult();

    // Looking directly at explicit gateDir `(1, 0, 0)` -> active.
    const viewLookAt = { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 };
    const rActive = packBuildersGateInto(
      ring,
      viewLookAt,
      100,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0], charge: 0.8 },
      scratch,
      out,
      false,
      res,
    );
    expect(rActive).toBe(res);
    expect(rActive.active).toBe(true);
    expect(rActive.reason).toBe('active');
    expect(rActive.charge).toBeCloseTo(0.8, 5);

    // Looking strictly away (`yaw = Math.PI`) -> CPU frustum cull skip.
    const viewAway = { ...viewLookAt, yaw: Math.PI };
    const rAway = packBuildersGateInto(
      ring,
      viewAway,
      100,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0], charge: 0.8 },
      scratch,
      out,
      false,
      res,
    );
    expect(rAway).toBe(res);
    expect(rAway.active).toBe(false);
    expect(rAway.reason).toBe('behind-camera');

    // Underground (`h = -15`) with `jumpProgress = 0` -> underground skip.
    const rUnder = packBuildersGateInto(
      ring,
      { ...viewLookAt, h: -15 },
      100,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0] },
      scratch,
      out,
      false,
      res,
    );
    expect(rUnder.active).toBe(false);
    expect(rUnder.reason).toBe('underground');

    // Disabled -> disabled skip.
    const rDisabled = packBuildersGateInto(
      ring,
      viewLookAt,
      100,
      1280,
      720,
      false,
      { enabled: false },
      scratch,
      out,
      false,
      res,
    );
    expect(rDisabled.active).toBe(false);
    expect(rDisabled.reason).toBe('disabled');

    // Zero viewport -> zero-viewport skip.
    const rZero = packBuildersGateInto(
      ring,
      viewLookAt,
      100,
      0,
      720,
      false,
      { gateDir: [1, 0, 0] },
      scratch,
      out,
      false,
      res,
    );
    expect(rZero.active).toBe(false);
    expect(rZero.reason).toBe('zero-viewport');
  });

  it('freezes animTimeS to exact 0 under reducedMotion and dilates aperture cleanly with jumpProgress', () => {
    const ring = makeOpenRing();
    const scratch = createBuildersGateScratch();
    const outA = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
    const outB = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
    const view = { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 };

    packBuildersGateInto(
      ring,
      view,
      12.5,
      1280,
      720,
      true,
      { gateDir: [1, 0, 0] },
      scratch,
      outA,
      false,
    );
    packBuildersGateInto(
      ring,
      view,
      999.9,
      1280,
      720,
      true,
      { gateDir: [1, 0, 0] },
      scratch,
      outB,
      false,
    );
    expect(outA[24]).toBe(0);
    expect(outA[27]).toBe(1);
    expect(Array.from(outA)).toEqual(Array.from(outB));

    const rIdle = packBuildersGateInto(
      ring,
      view,
      10,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0], jumpProgress: 0 },
      scratch,
      outA,
      false,
    );
    const rJump = packBuildersGateInto(
      ring,
      view,
      10,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0], jumpProgress: 1 },
      scratch,
      outB,
      false,
    );
    expect(rJump.angularRadiusRad).toBeGreaterThan(rIdle.angularRadiusRad * 3.0);
    expect(outB[23]).toBeCloseTo(1, 5);
  });

  it('evaluates O’Neill Option B barrel Window Strip aperture mask and unmasks orbital exterior', () => {
    const optB = makeOneillRing('option-b', 6);
    const scratch = createBuildersGateScratch();
    const out = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);

    // Interior surface view (`h = 10 m`): `optionBBandPairs === 3`.
    packBuildersGateInto(
      optB,
      { ...emptyViewState(), h: 10, yaw: 0, pitch: 0, fovRad: 1.1 },
      10,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0] },
      scratch,
      out,
      false,
    );
    expect(out[31]).toBe(3);

    // Orbital exterior view (`h = 2600 m > 0.65 * 3200 m`): unmasked (`optionBBandPairs === 0`).
    packBuildersGateInto(
      optB,
      { ...emptyViewState(), h: 2_600, yaw: 0, pitch: 0, fovRad: 1.1 },
      10,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0] },
      scratch,
      out,
      false,
    );
    expect(out[31]).toBe(0);

    // Analytic barrel mask: axial ray hits end-cap -> 0; window strip -> > 0.9.
    expect(buildersGateWindowMask(0, 1, 0, 0, 0.99, 5, 0.25, 3)).toBe(0);
    // Straight up (`ray = (0, 0, 1)`) from `camSNorm = 0.25` hits `sNorm = 0.75` -> `bandPhase = 0.25` (land -> 0)
    // vs `camSNorm = 0.08` hits `sNorm = 0.58` -> `bandPhase = 0.74` (window -> ~1).
    expect(buildersGateWindowMask(0, 0, 1, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(buildersGateWindowMask(0, 0, 1, 0, 0.99, 5, 0.08, 3)).toBeGreaterThan(0.95);
  });

  it('pairs standalone beginRenderPass with applySharedColorViewport and meets WGSL hygiene', async () => {
    // WGSL hygiene: zero pow(), zero derivatives, strictly ascending smoothstep(lo < hi).
    for (const src of [BUILDERS_GATE_SHADER_WGSL, BUILDERS_GATE_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      for (const m of src.matchAll(
        /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
    expect(BUILDERS_GATE_SHADER_F16_WGSL).toContain('enable f16;');
    expect(BUILDERS_GATE_UNIFORM_BYTES).toBe(144);

    // Mock device verifying standalone fallback calls setViewport + setScissorRect.
    let viewportArgs: number[] | null = null;
    let scissorArgs: number[] | null = null;
    let drawCount = 0;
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
        drawCount++;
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

    const pass = new BuildersGatePass({ initialState: { gateDir: [1, 0, 0], charge: 0.9 } });
    const ring = makeOpenRing();
    await pass.init(fakeDevice, ring);
    expect(pass.usingF16).toBe(true);

    const ctx = {
      device: fakeDevice,
      encoder: { beginRenderPass: () => fakePass },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 },
      ring,
      timeS: 42,
      width: 1280,
      height: 720,
      quality: 'high',
    } as unknown as FrameContext;

    pass.encode(ctx);
    expect(drawCount).toBe(1);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(viewportArgs).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(scissorArgs).toEqual([0, 0, 1280, 720]);
    pass.destroy();
  });

  it('packs uniforms well inside CPU budget (real target < 0.05 ms/call)', async () => {
    const ring = makeOpenRing();
    const scratch = createBuildersGateScratch();
    const out = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
    const res = createBuildersGatePackResult();
    const view = { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 };
    const state = { gateDir: [1, 0, 0] as const, charge: 0.75, jumpProgress: 0.2 };

    // Real budget: < 0.05 ms/call; Rule-9 CI guard at 10x (0.5 ms).
    const m = await measureBudget(() => {
      packBuildersGateInto(ring, view, 42, 1920, 1080, false, state, scratch, out, false, res);
    });
    console.info(`packBuildersGateInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('draws 6-vert bounding quad with BG_HW_DEPTH hw-z (< 0.65 jump) vs always (>= 0.65), 5-arg viewport fallback, and pre-writeBuffer guards', async () => {
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const setPipes: unknown[] = [];
    const viewports: number[][] = [];
    const drawCalls: number[][] = [];
    let writeCalls = 0;

    const rpMock = {
      setViewport: (...a: number[]) => viewports.push(a),
      setScissorRect: () => {},
      setPipeline: (p: unknown) => setPipes.push(p),
      setBindGroup: () => {},
      draw: (...a: number[]) => drawCalls.push(a),
      end: () => {},
    };
    const fakeDevice = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({ label: d.label }),
      createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => {
        pipeDescs.push(d);
        return { label: d.label };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new BuildersGatePass({ initialState: { gateDir: [1, 0, 0], charge: 0.9 } });
    const ring = makeOpenRing();
    await pass.init(fakeDevice, ring);

    expect(pipeDescs.length).toBe(3);
    expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('always');
    expect(pipeDescs[2]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeDescs[2]?.fragment?.constants).toEqual({ BG_HW_DEPTH: 1 });

    // Missing ctx.view must skip cleanly without crashing; invalid standalone encoder must skip before writeBuffer
    pass.encode({} as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCalls).toBe(0);

    pass.encode({
      device: fakeDevice,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 },
      ring,
      timeS: 42,
      width: 1280,
      height: 720,
      quality: 'high',
    } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCalls).toBe(0);

    // Non-jump coalesced frame picks hw-z Early-Z pipeline, 5-arg viewport falls back from internalWidth=0, and emits 6-vert quad
    pass.encode({
      device: fakeDevice,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 },
      ring,
      timeS: 42,
      width: 1280,
      height: 720,
      quality: 'high',
      targets: { internalWidth: 0, internalHeight: Number.NaN },
      sharedColorPass: { encoder: rpMock, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(viewports.at(-1)).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(drawCalls.at(-1)).toEqual([6, 1, 0, 0]);
    expect((setPipes[0] as { label?: string })?.label).toBe('builders-gate (ro-depth hw-z)');

    // Deep jump (jumpSmooth >= 0.65) falls back to always ro-depth pipeline
    pass.setGateState({ jumpProgress: 0.9 });
    pass.encode({
      device: fakeDevice,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1 },
      ring,
      timeS: 42,
      width: 1280,
      height: 720,
      quality: 'high',
      sharedColorPass: { encoder: rpMock, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect((setPipes[1] as { label?: string })?.label).toBe('builders-gate (ro-depth)');
    expect(drawCalls.at(-1)).toEqual([6, 1, 0, 0]);
    pass.destroy();
  });

  it('normalizes defaulted Option B oneill-banded-v1, enforces NaN-safe HDR cap & f16 clamps, and skips steady-state reducedMotion writeBuffer uploads (0 bytes)', async () => {
    expect(BUILDERS_GATE_MAX_HDR).toBe(0.85);
    for (const src of [BUILDERS_GATE_SHADER_WGSL, BUILDERS_GATE_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampBuildersGateHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32>');
      expect(src).toContain('vec3<f32>(64.0)');
      expect(src).toContain('0.0, 64.0');
      const codeOnly = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dFdx|dFdy|dpdx|dpdy|fwidth)\s*\(/);
    }

    const base = makeOpenRing();
    const defaultedOptionB: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    const nanOptionB = { ...defaultedOptionB, bands: Number.NaN } as unknown as RingSpec;
    const optionA: RingSpec = { ...defaultedOptionB, bands: 1 };

    expect(buildersGateOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(buildersGateOneillBandPairCount(nanOptionB)).toBe(3);
    expect(buildersGateOneillBandPairCount(optionA)).toBe(0);
    expect(buildersGateOneillBandPairCount(base)).toBe(0);

    expect(resolveBuildersGateHabitatMode(defaultedOptionB)).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveBuildersGateHabitatMode(nanOptionB)).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveBuildersGateHabitatMode(optionA)).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });

    const landPos = fromAbsS(1600, defaultedOptionB.circumferenceM, 0, 12);
    const windowPos = fromAbsS(5120, defaultedOptionB.circumferenceM, 0, 12);
    const wrappedWindowPos = { ts0: 1, s: 5120 - TILE_BASE_M, u: 0, h: 12 };
    const seamPos = fromAbsS(3400, defaultedOptionB.circumferenceM, 0, 12);

    expect(isBuildersGatePosInOneillWindow(defaultedOptionB, landPos)).toBe(false);
    expect(isBuildersGatePosInOneillWindow(defaultedOptionB, windowPos)).toBe(true);
    expect(isBuildersGatePosInOneillWindow(defaultedOptionB, wrappedWindowPos)).toBe(true);
    expect(isBuildersGatePosInOneillWindow(defaultedOptionB, seamPos)).toBe(true);
    expect(isBuildersGatePosInOneillWindow(optionA, windowPos)).toBe(false);

    const out = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
    const scratch = createBuildersGateScratch();
    packBuildersGateInto(
      defaultedOptionB,
      { ...emptyViewState(), h: 10, yaw: 0, pitch: 0, fovRad: 1.1 },
      10,
      1280,
      720,
      false,
      { gateDir: [1, 0, 0] },
      scratch,
      out,
      false,
    );
    expect(out[31]).toBe(3);

    let writeCalls = 0;
    const fakePass = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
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
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createBuildersGatePass({
      reducedMotion: true,
      initialState: { gateDir: [1, 0, 0], charge: 0.85 },
    });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(fakeDevice, defaultedOptionB);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    const ctx = {
      device: fakeDevice,
      encoder: { beginRenderPass: () => fakePass },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 },
      ring: defaultedOptionB,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
    } as unknown as FrameContext;

    pass.encode(ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(pass.lastUploadedBytes).toBe(BUILDERS_GATE_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    // Second frame with advancing timeS under reducedMotion === true uploads 0 bytes!
    pass.encode({
      ...ctx,
      timeS: 95,
      view: { ...ctx.view, timeS: 95 },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);

    // Turning reducedMotion off immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({
      ...ctx,
      timeS: 96,
      view: { ...ctx.view, timeS: 96 },
    } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(BUILDERS_GATE_UNIFORM_BYTES);
    expect(writeCalls).toBe(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
