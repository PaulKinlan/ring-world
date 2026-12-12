// Node unit & contract tests for `?flags=endcap-veil`
// (O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createEndcapVeilScratch,
  endcapVeilBandPairCount,
  isAnyEndcapInFrustum,
  packEndcapVeilInto,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createEndcapVeilPass,
  ENDCAP_VEIL_PASS_ORDER,
  ENDCAP_VEIL_SHADER_F16_WGSL,
  ENDCAP_VEIL_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  ENDCAP_VEIL_FLAG,
  ENDCAP_VEIL_MAX_HDR,
  ENDCAP_VEIL_UNIFORM_BYTES,
  ENDCAP_VEIL_UNIFORM_FLOATS,
} from './types.ts';

function islandThreeRing(bands: 1 | 3 | 6, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 50,
    yaw: Math.PI / 2, // looking straight along +u toward +W/2 end-cap
    pitch: 0.1,
    fovRad: Math.PI / 3,
    timeS: 43_200,
    ...overrides,
  } as ViewState;
}

function makeFakeDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
  const writeBuffer = vi.fn();
  const destroyBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup);
  const device = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
    createShaderModule: vi.fn(() => ({}) as unknown as GPUShaderModule),
    createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
    createRenderPipelineAsync: vi.fn(
      (desc: GPURenderPipelineDescriptor) =>
        new Promise<GPURenderPipeline>((resolve) => {
          const pipe = { label: desc.label ?? 'pipe' } as unknown as GPURenderPipeline;
          if (opts.deferPipeline) {
            pendingResolvers.push(resolve);
          } else {
            resolve(pipe);
          }
        }),
    ),
    createBuffer: vi.fn(() => ({ destroy: destroyBuffer }) as unknown as GPUBuffer),
    createBindGroup,
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return {
    device,
    writeBuffer,
    destroyBuffer,
    createBindGroup,
    finishPipeline: () => {
      for (const resolve of pendingResolvers.splice(0)) {
        resolve({ label: 'deferred' } as unknown as GPURenderPipeline);
      }
    },
  };
}

describe('EndcapVeilPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=endcap-veil at unused order 375 (PASS_ORDER.clouds + 65)', () => {
    expect(flag).toBe(ENDCAP_VEIL_FLAG);
    expect(ENDCAP_VEIL_PASS_ORDER).toBe(PASS_ORDER.clouds + 65);
    expect(ENDCAP_VEIL_PASS_ORDER).toBe(375);

    const all = [{ id: 'endcap-veil', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === ENDCAP_VEIL_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([ENDCAP_VEIL_FLAG]));
    const entry = active.find((p) => p.id === ENDCAP_VEIL_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('endcap-veil');
    expect(pass?.order).toBe(375);
  });

  it('activates on BOTH Option A and Option B cylinders (even 6 & odd 3 bands) and skips open rings, vacuum, wrecked, night, away-from-endcap, zero-viewport, and disabled', () => {
    const out = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
    const scratch = createEndcapVeilScratch();
    const viewTowardCap = baseView({ yaw: Math.PI / 2, pitch: 0.1 });

    // Option A Island Three (continuous land)
    const optionA = islandThreeRing(1);
    const resA = packEndcapVeilInto(
      optionA,
      viewTowardCap,
      43_200,
      1280,
      720,
      false,
      { daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(resA.active).toBe(true);
    expect(resA.reason).toBe('active');
    expect(resA.mode).toBe('option-a');
    expect(resA.bandPairs).toBe(0);
    expect(resA.strength).toBeGreaterThan(0.8);

    // Option B Island Three (even bands = 6 -> 3 pairs)
    const optionB6 = islandThreeRing(6);
    const resB6 = packEndcapVeilInto(
      optionB6,
      viewTowardCap,
      43_200,
      1280,
      720,
      false,
      { daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(resB6.active).toBe(true);
    expect(resB6.mode).toBe('option-b');
    expect(resB6.bandPairs).toBe(3);

    // Option B with odd bands = 3 -> normalized to 3 pairs
    const optionB3 = islandThreeRing(3);
    const resB3 = packEndcapVeilInto(
      optionB3,
      viewTowardCap,
      43_200,
      1280,
      720,
      false,
      { daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(resB3.active).toBe(true);
    expect(resB3.mode).toBe('option-b');
    expect(resB3.bandPairs).toBe(3);

    // Open ring -> strict 0-draw skip
    const openRing = debugRing();
    expect(
      packEndcapVeilInto(
        openRing,
        viewTowardCap,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('open-ring');

    // Airless vacuum cylinder -> strict 0-draw skip
    const vacuumCyl = islandThreeRing(1, {
      atmosphere: { ...optionA.atmosphere, density: 0.01 },
    });
    expect(
      packEndcapVeilInto(
        vacuumCyl,
        viewTowardCap,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('vacuum');

    // Wrecked cylinder -> strict 0-draw skip
    const wreckedCyl = { ...optionA, condition: 'wrecked' } as RingSpec;
    expect(
      packEndcapVeilInto(
        wreckedCyl,
        viewTowardCap,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');

    // Deep night -> strict 0-draw skip
    expect(
      packEndcapVeilInto(
        optionA,
        viewTowardCap,
        0,
        1280,
        720,
        false,
        { daylight: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('night');

    // Looking straight spinward along the barrel wall -> strict 0-draw skip
    const viewBarrel = baseView({ yaw: 0, pitch: 0 });
    expect(
      packEndcapVeilInto(
        optionA,
        viewBarrel,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('away-from-endcap');

    // Looking toward -W/2 end-cap (`yaw = -PI/2`) -> active
    const viewNegCap = baseView({ yaw: -Math.PI / 2, pitch: 0.05 });
    expect(
      packEndcapVeilInto(
        optionA,
        viewNegCap,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).active,
    ).toBe(true);

    // Zero viewport & disabled strength
    expect(
      packEndcapVeilInto(
        optionA,
        viewTowardCap,
        43_200,
        0,
        720,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packEndcapVeilInto(
        optionA,
        viewTowardCap,
        43_200,
        1280,
        720,
        false,
        { daylight: 0.9, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
  });

  it('never falsely culls end-caps in conservative frustum visibility check and freezes uniforms byte-for-byte under reducedMotion', () => {
    expect(isAnyEndcapInFrustum(1, 0, 0, 1.0, 0.577, 1.0, 0, 4.91)).toBe(false);
    expect(isAnyEndcapInFrustum(0, 1, 0, 1.0, 0.577, 1.0, 0, 4.91)).toBe(true);
    expect(isAnyEndcapInFrustum(0, -1, 0, 1.0, 0.577, 1.0, 0, 4.91)).toBe(true);
    // Camera within 1 R of +W/2 end-cap must never cull regardless of look direction
    expect(isAnyEndcapInFrustum(1, 0, 0, 0.5, 0.5, 0.5, 4.5, 4.91)).toBe(true);

    const spec = islandThreeRing(6);
    const view = baseView({ yaw: Math.PI / 2, pitch: 0.1 });
    const scratch = createEndcapVeilScratch();
    const out1 = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
    const out2 = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
    packEndcapVeilInto(
      spec,
      view,
      43_200,
      1280,
      720,
      true,
      { daylight: 0.85, timeS: 10 },
      scratch,
      out1,
      false,
    );
    packEndcapVeilInto(
      spec,
      view,
      43_200,
      1280,
      720,
      true,
      { daylight: 0.85, timeS: 1250 },
      scratch,
      out2,
      false,
    );
    expect(Array.from(out1)).toEqual(Array.from(out2));
    expect(out1[24]).toBe(0);
    expect(out1[26]).toBeCloseTo(ENDCAP_VEIL_MAX_HDR, 6);
  });

  it('satisfies WGSL static safety invariants (f16 + f32, zero pow/derivatives, lo < hi smoothstep, barrel early-out before depth load)', () => {
    for (const src of [ENDCAP_VEIL_SHADER_WGSL, ENDCAP_VEIL_SHADER_F16_WGSL]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const barrelIdx = src.indexOf('if (!hit.valid)');
      const depthIdx = src.indexOf('textureLoad(depthTex');
      expect(barrelIdx).toBeGreaterThan(0);
      expect(depthIdx).toBeGreaterThan(barrelIdx);
      expect(src).toContain('override EV_HW_DEPTH: bool = false');
      expect(src).toContain('exp2(');
      expect(src).toContain('fn clampEndcapVeilHdr(');
      expect(src).toContain('40.0)');
      expect(codeOnly).not.toContain('atan2(');

      const smoothstepMatches = src.matchAll(/smoothstep\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)/g);
      let count = 0;
      for (const m of smoothstepMatches) {
        count++;
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
      expect(count).toBeGreaterThanOrEqual(3);
    }
    expect(ENDCAP_VEIL_SHADER_F16_WGSL).toContain('enable f16;');
    expect(ENDCAP_VEIL_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into sharedColorPass with dynres viewport, skips writeBuffer when inactive, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createEndcapVeilPass();
    await pass.init(device);
    expect(pass.usingF16).toBe(true);

    const spec = islandThreeRing(1);
    pass.setRing(spec);
    pass.setDebugOverride({ daylight: 0.9 });

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const setPipeline = vi.fn();
    const setBindGroup = vi.fn();
    const draw = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline,
      setBindGroup,
      draw,
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      width: 1920,
      height: 1080,
      timeS: 43_200,
      view: baseView({ yaw: Math.PI / 2, pitch: 0.1 }),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledWith(3, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Away-from-endcap frame must issue 0 draws and 0 writeBuffers
    const awayCtx = {
      ...baseCtx,
      view: baseView({ yaw: 0, pitch: 0 }),
    } as unknown as FrameContext;
    pass.encode(awayCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-endcap');
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Standalone fallback applies 5-arg applySharedColorViewport & cleanly ends pass
    const saViewport = vi.fn();
    const saScissor = vi.fn();
    const saEnd = vi.fn();
    const saCtx = {
      ...baseCtx,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: saViewport,
          setScissorRect: saScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: saEnd,
        })),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;
    pass.encode(saCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(saViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(saScissor).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(saEnd).toHaveBeenCalledTimes(1);

    // Destroy cleans buffer and prevents further draws
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Stale init cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createEndcapVeilPass();
    const initPromise = pass2.init(deferred.device);
    pass2.destroy();
    deferred.finishPipeline();
    await initPromise;
    pass2.encode(baseCtx);
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const spec = islandThreeRing(6);
    const view = baseView({ yaw: Math.PI / 2, pitch: 0.08 });
    const scratch = createEndcapVeilScratch();
    const out = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);

    const sample = await measureBudget(() => {
      packEndcapVeilInto(
        spec,
        view,
        43_200,
        1920,
        1080,
        false,
        { daylight: 0.9 },
        scratch,
        out,
        false,
      );
    });

    console.log(
      `[endcap-veil] packEndcapVeilInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });

  it('specializes HW greater-equal depth pipeline for ro-depth, supports sync fallback, and guards incomplete contexts before writeBuffer', async () => {
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const writeBuffer = vi.fn();
    const syncDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
      createShaderModule: vi.fn(() => ({}) as unknown as GPUShaderModule),
      createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return { label: desc.label ?? 'pipe' } as unknown as GPURenderPipeline;
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
      createBindGroup: vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createEndcapVeilPass();
    await pass.init(syncDevice);
    pass.setRing(islandThreeRing(6));
    expect(pass.usingF16).toBe(true);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.fragment?.constants).toEqual({ EV_HW_DEPTH: 0 });
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.fragment?.constants).toEqual({ EV_HW_DEPTH: 1 });
    expect(pipelineDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    const baseCtx = {
      width: 1280,
      height: 720,
      timeS: 43_200,
      view: baseView({ yaw: Math.PI / 2, pitch: 0.1 }),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;

    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode(baseCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('normalizes defaulted Option B cylinders, wraps huge ts0 safely, deduplicates steady-state reducedMotion uploads (0 bytes), coalesces without standalone views, and falls back from f16 compile failure to f32', async () => {
    const baseOptA = islandThreeRing(1);
    const defaultedOptB: RingSpec = {
      ...baseOptA,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const defaultedOptBTrimmed: RingSpec = {
      ...baseOptA,
      bands: Number.NaN,
      generator: ' ONeill-Banded-V1 ' as RingSpec['generator'],
    };
    const explicitOptAOnBandedGen: RingSpec = {
      ...baseOptA,
      bands: 1,
      generator: 'oneill-banded-v1',
    };
    const openBanded: RingSpec = {
      ...debugRing(),
      generator: 'oneill-banded-v1',
    };

    expect(endcapVeilBandPairCount(defaultedOptB)).toBe(3);
    expect(endcapVeilBandPairCount(defaultedOptBTrimmed)).toBe(3);
    expect(endcapVeilBandPairCount(explicitOptAOnBandedGen)).toBe(0);
    expect(endcapVeilBandPairCount(openBanded)).toBe(0);

    const out = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
    const scratch = createEndcapVeilScratch();
    const resDefaulted = packEndcapVeilInto(
      { ...defaultedOptB, seed: undefined as unknown as bigint },
      baseView({ ts0: 1e12, yaw: Math.PI / 2, pitch: 0.1 }),
      Number.NaN,
      1280,
      720,
      false,
      { daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(resDefaulted.active).toBe(true);
    expect(resDefaulted.mode).toBe('option-b');
    expect(resDefaulted.bandPairs).toBe(3);
    expect(out[30]).toBeCloseTo(1.0, 6);
    for (let i = 0; i < ENDCAP_VEIL_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }

    // Coalescing without standalone colorView/encoder + 0-byte steady-state reducedMotion deduplication
    const { device, writeBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createEndcapVeilPass({ reducedMotion: true });
    await pass.init(device);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    pass.setRing(defaultedOptB);

    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const coalescedOnlyCtx = {
      width: 1920,
      height: 1080,
      timeS: 43_200,
      view: baseView({ yaw: Math.PI / 2, pitch: 0.1 }),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: undefined,
      encoder: undefined,
      targets: { internalWidth: 1920, internalHeight: 1080 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.setDebugOverride({ daylight: 0.9, timeS: 10 });
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(pass.lastUploadedBytes).toBe(ENDCAP_VEIL_UNIFORM_BYTES);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Steady-state reducedMotion frame with advancing override.timeS skips writeBuffer completely (0 bytes)
    pass.setDebugOverride({ daylight: 0.9, timeS: 4_000 });
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Turning reducedMotion off resumes animated uniforms and uploads once
    pass.setReducedMotion(false);
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(ENDCAP_VEIL_UNIFORM_BYTES);
    expect(writeBuffer).toHaveBeenCalledTimes(2);
    pass.destroy();

    // f16 shader/pipeline compile failure falls back cleanly to f32
    let f16Failed = false;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
      createShaderModule: vi.fn((desc: GPUShaderModuleDescriptor) => {
        if (desc.label === 'endcap-veil-f16') {
          f16Failed = true;
          throw new Error('simulated f16 compile error');
        }
        return { label: desc.label } as unknown as GPUShaderModule;
      }),
      createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
      createRenderPipelineAsync: vi.fn(
        async (desc: GPURenderPipelineDescriptor) =>
          ({ label: desc.label ?? 'pipe' }) as unknown as GPURenderPipeline,
      ),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
      createBindGroup: vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const fbPass = createEndcapVeilPass();
    await fbPass.init(fallbackDevice);
    expect(f16Failed).toBe(true);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.setRing(defaultedOptB);
    fbPass.setDebugOverride({ daylight: 0.9, timeS: 10 });
    fbPass.encode(coalescedOnlyCtx);
    expect(fbPass.lastDrawCalls).toBe(1);
    fbPass.destroy();
  });
});
