// Node unit & contract tests for `?flags=tangent-halo`
// (Solar Upper Tangent Arc & Circumscribed Ice Halo).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createTangentHaloScratch,
  isTangentHaloInFrustum,
  packTangentHaloInto,
  tangentHaloOneillBandPairCount,
  tangentHaloWindowMask,
  wrapTangentHaloAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createTangentHaloPass,
  flag,
  TANGENT_HALO_PASS_ORDER,
  TANGENT_HALO_SHADER_F16_WGSL,
  TANGENT_HALO_SHADER_WGSL,
} from './pass.ts';
import {
  TANGENT_HALO_FLAG,
  TANGENT_HALO_MAX_HDR,
  TANGENT_HALO_UNIFORM_BYTES,
  TANGENT_HALO_UNIFORM_FLOATS,
} from './types.ts';

function openRingSpec(atmosDensity = 1.0, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    ...overrides,
  };
}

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
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 20_480 / 12,
    u: 0,
    h: 50,
    yaw: 0,
    pitch: 0.55,
    fovRad: Math.PI / 3,
    timeS: 43_200,
    ...overrides,
  } as ViewState;
}

function makeFakeDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  let resolvePipeline: ((p: GPURenderPipeline) => void) | null = null;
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
            resolvePipeline = resolve;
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
    finishPipeline: () => resolvePipeline?.({ label: 'deferred' } as unknown as GPURenderPipeline),
  };
}

describe('TangentHaloPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=tangent-halo at unused order 394 (PASS_ORDER.clouds + 84)', () => {
    expect(flag).toBe(TANGENT_HALO_FLAG);
    expect(TANGENT_HALO_PASS_ORDER).toBe(PASS_ORDER.clouds + 84);
    expect(TANGENT_HALO_PASS_ORDER).toBe(394);

    const all = [{ id: 'tangent-halo', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === TANGENT_HALO_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([TANGENT_HALO_FLAG]));
    const entry = active.find((p) => p.id === TANGENT_HALO_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('tangent-halo');
    expect(pass?.order).toBe(394);
  });

  it('morphs from low-sun gull-wing V-cusp to high-sun circumscribed oval on open rings & Option B cylinders (even 6 & odd 3 bands), and skips option-a, vacuum, night, away, wrecked, zero-viewport, and disabled', () => {
    const out = new Float32Array(TANGENT_HALO_UNIFORM_FLOATS);
    const scratch = createTangentHaloScratch();
    const view = baseView({ yaw: 0, pitch: 0.55 });

    // Low sun (`0.22 rad`) -> gull-wing V-cusp (`circumMorph == 0`)
    const lowSun = packTangentHaloInto(
      openRingSpec(1.0),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(lowSun.active).toBe(true);
    expect(lowSun.mode).toBe('open-ring');
    expect(lowSun.circumMorph).toBe(0);
    expect(out[31]).toBeCloseTo(TANGENT_HALO_MAX_HDR, 6);

    // High sun (`0.72 rad`) -> circumscribed oval (`circumMorph == 1`), reusing scratch result object
    const highSun = packTangentHaloInto(
      openRingSpec(1.0),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.72, sunAzimuthRad: 0, sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(highSun).toBe(lowSun);
    expect(highSun.active).toBe(true);
    expect(highSun.circumMorph).toBe(1);

    // Option B banded cylinders (even 6 & odd 3 -> normalized to 3 pairs)
    const optB6 = packTangentHaloInto(
      islandThreeRing(6),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(optB6.active).toBe(true);
    expect(optB6.mode).toBe('oneill-option-b');
    expect(optB6.bandPairs).toBe(3);

    const optB3 = packTangentHaloInto(
      islandThreeRing(3),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(optB3.active).toBe(true);
    expect(optB3.bandPairs).toBe(3);

    // Strict 0-draw skips
    expect(
      packTangentHaloInto(
        islandThreeRing(1),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('option-a');
    expect(
      packTangentHaloInto(
        openRingSpec(0.01),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packTangentHaloInto(
        openRingSpec(1.0),
        view,
        0,
        1280,
        720,
        false,
        { sunElevRad: -0.05, sunAzimuthRad: 0, sunVisible: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('night');
    expect(
      packTangentHaloInto(
        openRingSpec(1.0),
        baseView({ yaw: Math.PI, pitch: 0.2 }),
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('away');
    const wrecked = { ...openRingSpec(1.0), condition: 'wrecked' } as RingSpec;
    expect(
      packTangentHaloInto(
        wrecked,
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packTangentHaloInto(
        openRingSpec(1.0),
        view,
        43_200,
        0,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packTangentHaloInto(
        openRingSpec(1.0),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.22, sunAzimuthRad: 0, sunVisible: 0.9, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
  });

  it('masks Option B land strips to exact 0, checks solar cone conservatively, and freezes uniforms byte-for-byte under reducedMotion', () => {
    expect(tangentHaloWindowMask(1 / 12, 3)).toBe(0);
    expect(tangentHaloWindowMask(5 / 12, 3)).toBe(0);
    expect(tangentHaloWindowMask(3 / 12, 3)).toBeGreaterThan(0.99);
    expect(isTangentHaloInFrustum(1, 0, 0, 1.0, 0.577, 1, 0, 0)).toBe(true);
    expect(isTangentHaloInFrustum(-1, 0, 0, 0.7, 0.5, 1, 0, 0)).toBe(false);

    const ring = openRingSpec(1.0);
    const view = baseView();
    const scratch = createTangentHaloScratch();
    const out1 = new Float32Array(TANGENT_HALO_UNIFORM_FLOATS);
    const out2 = new Float32Array(TANGENT_HALO_UNIFORM_FLOATS);
    packTangentHaloInto(
      ring,
      view,
      43_200,
      1280,
      720,
      true,
      { sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9, timeS: 10 },
      scratch,
      out1,
      false,
    );
    packTangentHaloInto(
      ring,
      view,
      43_200,
      1280,
      720,
      true,
      { sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9, timeS: 750 },
      scratch,
      out2,
      false,
    );
    expect(Array.from(out1)).toEqual(Array.from(out2));
    expect(out1[29]).toBe(0);
  });

  it('satisfies WGSL static safety invariants (f16 + f32, zero pow/derivatives, lo < hi smoothstep, solar-cone & Option B early-outs before depth load)', () => {
    for (const src of [TANGENT_HALO_SHADER_WGSL, TANGENT_HALO_SHADER_F16_WGSL]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const coneIdx = codeOnly.indexOf('if (cosTheta < 0.72 || cosTheta > 0.96)');
      const optBIdx = codeOnly.indexOf('thOptionBWindowFactor');
      const depthIdx = codeOnly.indexOf('textureLoad(depthTex');
      expect(coneIdx).toBeGreaterThan(0);
      expect(optBIdx).toBeGreaterThan(0);
      expect(depthIdx).toBeGreaterThan(coneIdx);

      const smoothstepMatches = codeOnly.matchAll(/smoothstep\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)/g);
      let count = 0;
      for (const m of smoothstepMatches) {
        count++;
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
      expect(count).toBeGreaterThanOrEqual(4);
    }
    expect(TANGENT_HALO_SHADER_F16_WGSL).toContain('enable f16;');
    expect(TANGENT_HALO_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into sharedColorPass with dynres viewport, skips writeBuffer when inactive, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createTangentHaloPass();
    await pass.init(device);
    expect(pass.usingF16).toBe(true);

    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9 });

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

    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const standaloneDraw = vi.fn();
    const baseCtx = {
      width: 1920,
      height: 1080,
      timeS: 43_200,
      view: baseView(),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => ({
          setViewport: standaloneViewport,
          setScissorRect: standaloneScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: standaloneDraw,
          end: vi.fn(),
        }),
      } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledWith(3, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Standalone fallback also enforces HiFi-TAA dynres viewport
    pass.encode({
      ...baseCtx,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: undefined,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(standaloneDraw).toHaveBeenCalledWith(3, 1);

    // Away-from-sun skips with 0 draws & 0 extra writeBuffers
    pass.encode({
      ...baseCtx,
      view: baseView({ yaw: Math.PI, pitch: 0.2 }),
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away');
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Destroy cleans buffer and blocks further encodes
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Stale init cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createTangentHaloPass();
    const initPromise = pass2.init(deferred.device);
    pass2.destroy();
    deferred.finishPipeline();
    await initPromise;
    pass2.encode(baseCtx as unknown as FrameContext);
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();
    const scratch = createTangentHaloScratch();
    const out = new Float32Array(TANGENT_HALO_UNIFORM_FLOATS);

    const sample = await measureBudget(() => {
      packTangentHaloInto(
        ring,
        view,
        43_200,
        1920,
        1080,
        false,
        { sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9 },
        scratch,
        out,
        false,
      );
    });

    console.log(
      `[tangent-halo] packTangentHaloInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });

  it('declares TH_HW_DEPTH override + VS depthTex Early-Z, binds depthTex to VERTEX|FRAGMENT, and switches between ro-depth and depthless pipelines', async () => {
    for (const src of [TANGENT_HALO_SHADER_WGSL, TANGENT_HALO_SHADER_F16_WGSL]) {
      expect(src).toContain('override TH_HW_DEPTH: bool = false;');
      const vsBody = src.slice(src.indexOf('fn vs_main('), src.indexOf('fn fs_main('));
      expect(vsBody).toContain('textureDimensions(depthTex, 0)');
      expect(src.slice(src.indexOf('fn fs_main('))).toContain('if (!TH_HW_DEPTH)');
    }

    const { device } = makeFakeDevice({ hasF16: true });
    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const origBgl = device.createBindGroupLayout.bind(device);
    device.createBindGroupLayout = ((desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push([...desc.entries]);
      return origBgl(desc);
    }) as GPUDevice['createBindGroupLayout'];

    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const pipelines: GPURenderPipeline[] = [];
    const origPipe = device.createRenderPipelineAsync.bind(device);
    device.createRenderPipelineAsync = (async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      await origPipe(desc);
      const pipe = {
        label: desc.label ?? `th-${pipelineDescs.length}`,
      } as unknown as GPURenderPipeline;
      pipelines.push(pipe);
      return pipe;
    }) as GPUDevice['createRenderPipelineAsync'];

    const pass = createTangentHaloPass();
    await pass.init(device);

    expect(bglEntries[0]?.find((e) => e.binding === 2)?.visibility).toBe(0x3);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(Boolean(pipelineDescs[0]?.fragment?.constants?.TH_HW_DEPTH)).toBe(false);
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(pipelineDescs[1]?.fragment?.constants?.TH_HW_DEPTH).toBe(1);

    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9 });

    const roUsed: GPURenderPipeline[] = [];
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn((p: GPURenderPipeline) => roUsed.push(p)),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const dlUsed: GPURenderPipeline[] = [];
    const standalonePass = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn((p: GPURenderPipeline) => dlUsed.push(p)),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };

    const base = {
      width: 1920,
      height: 1080,
      timeS: 43_200,
      view: baseView({ yaw: 0, pitch: 0.55 }),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: { beginRenderPass: () => standalonePass } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
    };

    pass.encode({
      ...base,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(roUsed[0]).toBe(pipelines[1]);

    pass.encode(base as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.lastCoalesced).toBe(false);
    expect(dlUsed[0]).toBe(pipelines[0]);

    pass.destroy();
  });

  it('enforces hue-preserving Metal-3 WGSL, Option B defaulted-bands parity, overflow-safe wrap, f16->f32 fallback & 0-byte uniform dedup', async () => {
    for (const src of [TANGENT_HALO_SHADER_WGSL, TANGENT_HALO_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampTangentHaloHdr');
      expect(src).toContain('inverseSqrt(rayLenSq)');
      expect(src).not.toContain('select(0.0, 2.0, depthTexMissing)');
    }

    const open = openRingSpec(1.0);
    expect(tangentHaloOneillBandPairCount(open)).toBe(0);
    expect(tangentHaloOneillBandPairCount(islandThreeRing(1))).toBe(0);
    expect(tangentHaloOneillBandPairCount(islandThreeRing(6))).toBe(3);
    expect(
      tangentHaloOneillBandPairCount({
        ...islandThreeRing(6),
        bands: undefined,
        generator: ' ONeill-Banded-V1 ',
      }),
    ).toBe(3);

    const wrapped = wrapTangentHaloAbsS({ ts0: 1e305, s: 23 }, open.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(open.circumferenceM);

    // f16 -> f32 compile fallback + coalesced draw without standalone colorView/encoder + 0-byte uniform dedup.
    let writeCalls = 0;
    let firstPipeFail = true;
    const fbDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        if (firstPipeFail) {
          firstPipeFail = false;
          throw new Error('f16 fail');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createTangentHaloPass({ reducedMotion: true });
    await pass.init(fbDevice);
    expect(pass.usingF16).toBe(false);
    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ sunElevRad: 0.25, sunAzimuthRad: 0, sunVisible: 0.9 });

    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const coalescedOnlyCtx = {
      width: 1280,
      height: 720,
      timeS: 10,
      view: baseView({ timeS: 10 }),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false },
    } as unknown as HifiFrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(TANGENT_HALO_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    pass.encode({ ...coalescedOnlyCtx, timeS: 90, view: baseView({ timeS: 90 }) } as never);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    pass.destroy();
  });
});
