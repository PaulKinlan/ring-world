// Node unit & contract tests for `?flags=cirrus-wisps`
// (High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  cirrusWispsOneillBandPairCount,
  cirrusWispsWindowMask,
  createCirrusWispsScratch,
  packCirrusWispsInto,
  wrapCirrusWispsAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  CIRRUS_WISPS_PASS_ORDER,
  CIRRUS_WISPS_SHADER_F16_WGSL,
  CIRRUS_WISPS_SHADER_WGSL,
  createCirrusWispsPass,
  flag,
} from './pass.ts';
import { CIRRUS_WISPS_FLAG, CIRRUS_WISPS_MAX_HDR, CIRRUS_WISPS_UNIFORM_FLOATS } from './types.ts';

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
    pitch: Math.PI / 6,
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

describe('CirrusWispsPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=cirrus-wisps at unused order 390 (PASS_ORDER.clouds + 80)', () => {
    expect(flag).toBe(CIRRUS_WISPS_FLAG);
    expect(CIRRUS_WISPS_PASS_ORDER).toBe(PASS_ORDER.clouds + 80);
    expect(CIRRUS_WISPS_PASS_ORDER).toBe(390);

    const all = [{ id: 'cirrus-wisps', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === CIRRUS_WISPS_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([CIRRUS_WISPS_FLAG]));
    const entry = active.find((p) => p.id === CIRRUS_WISPS_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('cirrus-wisps');
    expect(pass?.order).toBe(390);
  });

  it('activates on open rings & Option B cylinders (even 6 & odd 3 bands) across midday and twilight, and skips option-a, vacuum, deep-night, wrecked, zero-viewport, and disabled', () => {
    const out = new Float32Array(CIRRUS_WISPS_UNIFORM_FLOATS);
    const scratch = createCirrusWispsScratch();
    const view = baseView();

    // Midday open ring -> active with low twilightFactor
    const midday = packCirrusWispsInto(
      openRingSpec(1.0),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.6, daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(midday.active).toBe(true);
    expect(midday.mode).toBe('open-ring');
    expect(midday.twilightFactor).toBe(0);
    expect(out[21]).toBeCloseTo(CIRRUS_WISPS_MAX_HDR, 6);

    // Low-sun twilight -> active with high twilightFactor
    const twilight = packCirrusWispsInto(
      openRingSpec(1.0),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: -0.02, daylight: 0.2 },
      scratch,
      out,
      false,
    );
    expect(twilight).toBe(scratch.result);
    expect(twilight.active).toBe(true);
    expect(twilight.twilightFactor).toBeGreaterThan(0.8);

    // Option B banded cylinders (even 6 & odd 3 -> normalized to 3 pairs)
    const optB6 = packCirrusWispsInto(
      islandThreeRing(6),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.5, daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(optB6.active).toBe(true);
    expect(optB6.mode).toBe('oneill-option-b');
    expect(optB6.bandPairs).toBe(3);

    const optB3 = packCirrusWispsInto(
      islandThreeRing(3),
      view,
      43_200,
      1280,
      720,
      false,
      { sunElevRad: 0.5, daylight: 0.9 },
      scratch,
      out,
      false,
    );
    expect(optB3.active).toBe(true);
    expect(optB3.bandPairs).toBe(3);

    // Defaulted `oneill-banded-v1` (bands omitted) defaults to 3 pairs, caps at 12, Option A -> 0
    expect(
      cirrusWispsOneillBandPairCount({
        ...islandThreeRing(6),
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(cirrusWispsOneillBandPairCount({ ...islandThreeRing(6), bands: 30 })).toBe(12);
    expect(cirrusWispsOneillBandPairCount(islandThreeRing(1))).toBe(0);

    // Overflow-safe wrapCirrusWispsAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = openRingSpec(1.0).circumferenceM;
    const extremeS = wrapCirrusWispsAbsS({ ts0: 1e305, s: 64.5 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapCirrusWispsAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    // Strict 0-draw skips: Option A, vacuum, deep-night, wrecked, zero-viewport, disabled
    expect(
      packCirrusWispsInto(
        islandThreeRing(1),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.5, daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('option-a');
    expect(
      packCirrusWispsInto(
        openRingSpec(0.01),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.5, daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packCirrusWispsInto(
        openRingSpec(1.0),
        view,
        0,
        1280,
        720,
        false,
        { sunElevRad: -0.35, daylight: 0.0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('deep-night');
    const wrecked = { ...openRingSpec(1.0), condition: '  WReCkEd  ' } as unknown as RingSpec;
    expect(
      packCirrusWispsInto(
        wrecked,
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.5, daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packCirrusWispsInto(
        openRingSpec(1.0),
        view,
        43_200,
        0,
        720,
        false,
        { sunElevRad: 0.5, daylight: 0.9 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packCirrusWispsInto(
        openRingSpec(1.0),
        view,
        43_200,
        1280,
        720,
        false,
        { sunElevRad: 0.5, daylight: 0.9, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
  });

  it('masks Option B land strips to exact 0 and freezes uniforms byte-for-byte under reducedMotion', () => {
    expect(cirrusWispsWindowMask(1 / 12, 3)).toBe(0);
    expect(cirrusWispsWindowMask(5 / 12, 3)).toBe(0);
    expect(cirrusWispsWindowMask(3 / 12, 3)).toBeGreaterThan(0.99);
    expect(cirrusWispsWindowMask(7 / 12, 3)).toBeGreaterThan(0.99);

    const ring = openRingSpec(1.0);
    const view = baseView();
    const scratch = createCirrusWispsScratch();
    const out1 = new Float32Array(CIRRUS_WISPS_UNIFORM_FLOATS);
    const out2 = new Float32Array(CIRRUS_WISPS_UNIFORM_FLOATS);
    packCirrusWispsInto(
      ring,
      view,
      43_200,
      1280,
      720,
      true,
      { sunElevRad: 0.4, daylight: 0.9, timeS: 10 },
      scratch,
      out1,
      false,
    );
    packCirrusWispsInto(
      ring,
      view,
      43_200,
      1280,
      720,
      true,
      { sunElevRad: 0.4, daylight: 0.9, timeS: 810 },
      scratch,
      out2,
      false,
    );
    expect(Array.from(out1)).toEqual(Array.from(out2));
    expect(out1[18]).toBe(0);
  });

  it('satisfies WGSL static safety invariants (f16 + f32, zero pow/derivatives, lo < hi smoothstep, elevation & Option B early-outs before depth load)', () => {
    for (const src of [CIRRUS_WISPS_SHADER_WGSL, CIRRUS_WISPS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).toContain('fn clampCirrusWispsHdr(');
      expect(codeOnly).toContain('safeCap / max(peak, 1e-6)');
      expect(codeOnly).toContain('select(p.x, 2.0, inactive)');
      expect(codeOnly).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(codeOnly).not.toMatch(/\bnormalize\s*\(/);
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const elevIdx = codeOnly.indexOf('if (ray.z <= 0.02)');
      const optBIdx = codeOnly.indexOf('cwOptionBWindowFactor');
      const depthIdx = codeOnly.indexOf('textureLoad(depthTex');
      expect(elevIdx).toBeGreaterThan(0);
      expect(optBIdx).toBeGreaterThan(0);
      expect(depthIdx).toBeGreaterThan(elevIdx);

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
    expect(CIRRUS_WISPS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CIRRUS_WISPS_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into sharedColorPass with dynres viewport, skips writeBuffer when inactive, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createCirrusWispsPass();
    await pass.init(device);
    expect(pass.usingF16).toBe(true);

    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ sunElevRad: 0.5, daylight: 0.9 });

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
      view: baseView(),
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
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledWith(3, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Identical coalesced frame skips redundant writeBuffer (0 uploaded bytes) even without standalone colorView/encoder
    pass.encode({
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Standalone fallback path also applies scaled dynres viewport/scissor cleanly (new timeS triggers 2nd writeBuffer)
    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const standaloneDraw = vi.fn();
    pass.encode({
      ...baseCtx,
      timeS: 43_210,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: standaloneViewport,
          setScissorRect: standaloneScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: standaloneDraw,
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(standaloneDraw).toHaveBeenCalledWith(3, 1);

    // Option A skips with 0 draws & 0 extra writeBuffers
    pass.setRing(islandThreeRing(1));
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Destroy cleans buffer and blocks further encodes
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Stale init cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createCirrusWispsPass();
    const initPromise = pass2.init(deferred.device);
    pass2.destroy();
    deferred.finishPipeline();
    await initPromise;
    pass2.encode(baseCtx as unknown as FrameContext);
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');

    // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createShaderModule: vi.fn((d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('f16')) throw new Error('simulated f16 compile fail');
        return {};
      }),
      createRenderPipeline: vi.fn((d: GPURenderPipelineDescriptor) => ({ label: d.label })),
      createRenderPipelineAsync: vi.fn(() => Promise.reject(new Error('simulated async fail'))),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;
    const fbPass = createCirrusWispsPass();
    await fbPass.init(fbDevice);
    expect(fbPass.usingF16).toBe(false);
    expect(fbLabels).toContain('cirrus-wisps-f16');
    expect(fbLabels).toContain('cirrus-wisps-f32');
    fbPass.destroy();
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();
    const scratch = createCirrusWispsScratch();
    const out = new Float32Array(CIRRUS_WISPS_UNIFORM_FLOATS);

    const sample = await measureBudget(() => {
      packCirrusWispsInto(
        ring,
        view,
        43_200,
        1920,
        1080,
        false,
        { sunElevRad: 0.5, daylight: 0.9 },
        scratch,
        out,
        false,
      );
    });

    console.log(
      `[cirrus-wisps] packCirrusWispsInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });

  it('declares CW_HW_DEPTH override + VS depthTex Early-Z, binds depthTex to VERTEX|FRAGMENT, and switches between ro-depth and depthless pipelines', async () => {
    for (const src of [CIRRUS_WISPS_SHADER_WGSL, CIRRUS_WISPS_SHADER_F16_WGSL]) {
      expect(src).toContain('override CW_HW_DEPTH: bool = false;');
      const vsBody = src.slice(src.indexOf('fn vs_main('), src.indexOf('fn fs_main('));
      expect(vsBody).toContain('textureDimensions(depthTex, 0)');
      expect(src.slice(src.indexOf('fn fs_main('))).toContain('if (!CW_HW_DEPTH)');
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
        label: desc.label ?? `cw-${pipelineDescs.length}`,
      } as unknown as GPURenderPipeline;
      pipelines.push(pipe);
      return pipe;
    }) as GPUDevice['createRenderPipelineAsync'];

    const pass = createCirrusWispsPass();
    await pass.init(device);

    expect(bglEntries[0]?.find((e) => e.binding === 2)?.visibility).toBe(0x3);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(Boolean(pipelineDescs[0]?.fragment?.constants?.CW_HW_DEPTH)).toBe(false);
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(pipelineDescs[1]?.fragment?.constants?.CW_HW_DEPTH).toBe(1);

    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ sunElevRad: 0.5, daylight: 0.9 });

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
      view: baseView(),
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
});
