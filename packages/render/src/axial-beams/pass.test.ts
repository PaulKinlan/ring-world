import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { axialBeamsBandPairCount, createAxialBeamsScratch, packAxialBeamsInto } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  AXIAL_BEAMS_PASS_ORDER,
  AXIAL_BEAMS_SHADER_F16_WGSL,
  AXIAL_BEAMS_SHADER_WGSL,
  AxialBeamsPass,
  createAxialBeamsPass,
  flag,
} from './pass.ts';
import {
  AXIAL_BEAMS_FLAG,
  AXIAL_BEAMS_MAX_HDR,
  AXIAL_BEAMS_UNIFORM_BYTES,
  AXIAL_BEAMS_UNIFORM_FLOATS,
} from './types.ts';

function islandThreeRing(bands: 1 | 6, overrides: Partial<RingSpec> = {}): RingSpec {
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

function defaultView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 40,
    yaw: 0,
    pitch: 0.6,
    fovRad: 1.1,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockGpu(options: { hasF16?: boolean; deferAsync?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const shaderCodes: string[] = [];
  const bglEntries: GPUBindGroupLayoutEntry[][] = [];
  const pipelineDescs: Array<{
    label?: string;
    constants?: Record<string, number>;
    depthStencil?: GPUDepthStencilState;
  }> = [];
  const sharedEncoders: Array<
    GPURenderPassEncoder & {
      setViewport: ReturnType<typeof vi.fn>;
      setScissorRect: ReturnType<typeof vi.fn>;
      setPipeline: ReturnType<typeof vi.fn>;
    }
  > = [];
  const standaloneEncoders: Array<
    GPURenderPassEncoder & {
      setViewport: ReturnType<typeof vi.fn>;
      setScissorRect: ReturnType<typeof vi.fn>;
      setPipeline: ReturnType<typeof vi.fn>;
    }
  > = [];
  const standaloneColorAttachments: Array<Iterable<GPURenderPassColorAttachment | null>> = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedDraws = 0;
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];

  const makeEncoder = (isShared: boolean, throwOnEnd = false) => {
    const enc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn((vertexCount: number) => {
        draws.push(vertexCount);
        if (isShared) sharedDraws++;
      }),
      end: vi.fn(() => {
        if (!isShared) passEnds++;
        if (throwOnEnd) throw new Error('simulated rp.end failure');
      }),
    } as unknown as GPURenderPassEncoder & {
      setViewport: ReturnType<typeof vi.fn>;
      setScissorRect: ReturnType<typeof vi.fn>;
      setPipeline: ReturnType<typeof vi.fn>;
    };
    if (isShared) sharedEncoders.push(enc);
    else standaloneEncoders.push(enc);
    return enc;
  };

  const features = new Set<string>(options.hasF16 ? ['shader-f16'] : []);
  const device = {
    features,
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {} as GPUShaderModule;
    }),
    createBindGroupLayout: vi.fn((desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push([...desc.entries]);
      return {} as GPUBindGroupLayout;
    }),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push({
        label: desc.label,
        constants: desc.fragment?.constants,
        depthStencil: desc.depthStencil,
      });
      return { label: desc.label } as unknown as GPURenderPipeline;
    }),
    createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push({
        label: desc.label,
        constants: desc.fragment?.constants,
        depthStencil: desc.depthStencil,
      });
      const pipe = { label: desc.label } as unknown as GPURenderPipeline;
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          pendingResolvers.push(() => res(pipe));
        });
      }
      return Promise.resolve(pipe);
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: {
      writeBuffer: vi.fn(),
    },
  } as unknown as GPUDevice;

  const frameUniforms = { label: 'frame' } as unknown as GPUBuffer;
  const depthView = { label: 'depth' } as unknown as GPUTextureView;

  const makeCtx = (
    ring: RingSpec,
    overrides: {
      view?: Partial<ViewState>;
      sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
      timeS?: number;
      targets?: { internalWidth?: number; internalHeight?: number };
      throwOnEnd?: boolean;
    } = {},
  ): HifiFrameContext => {
    const sharedEnc = makeEncoder(true);
    const standaloneEnc = makeEncoder(false, overrides.throwOnEnd);
    const mode = overrides.sharedMode ?? 'depthless';
    const sharedColorPass =
      mode === 'none'
        ? undefined
        : mode === 'depthless'
          ? { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false }
          : mode === 'readonly-depth'
            ? { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true }
            : { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: false };
    return {
      ring,
      device,
      encoder: {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          passBegins++;
          standaloneColorAttachments.push(desc.colorAttachments);
          return standaloneEnc;
        }),
      } as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView,
      frameUniforms,
      width: 1920,
      height: 1080,
      timeS: overrides.timeS ?? 0,
      dtS: 1 / 60,
      quality: 'high',
      view: defaultView(overrides.view),
      targets: overrides.targets,
      sharedColorPass,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    destroyed,
    draws,
    shaderCodes,
    bglEntries,
    pipelineDescs,
    sharedEncoders,
    standaloneEncoders,
    standaloneColorAttachments,
    getPassBegins: () => passBegins,
    getPassEnds: () => passEnds,
    getSharedDraws: () => sharedDraws,
    resolveAllAsync: () => {
      while (pendingResolvers.length > 0) pendingResolvers.pop()?.({} as GPURenderPipeline);
    },
  };
}

describe('AxialBeamsPass (?flags=axial-beams)', () => {
  it('auto-discovers behind ?flags=axial-beams at unused order 345', () => {
    const all = [{ id: 'axial-beams', module: localPassModule }] satisfies PassEntry[];
    const off = enabledPasses(all, new Set());
    const on = enabledPasses(all, new Set([AXIAL_BEAMS_FLAG]));
    expect(off.some((p) => p.id === 'axial-beams')).toBe(false);
    const entry = on.find((p) => p.id === 'axial-beams');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('axial-beams');
    expect(inst?.order).toBe(AXIAL_BEAMS_PASS_ORDER);
    expect(AXIAL_BEAMS_PASS_ORDER).toBe(345);
    expect(flag).toBe(AXIAL_BEAMS_FLAG);
  });

  it('fast-skips open rings, vacuum, wrecked, night, and distinguishes Option A vs Option B', () => {
    const out = new Float32Array(AXIAL_BEAMS_UNIFORM_FLOATS);
    expect(out.byteLength).toBe(AXIAL_BEAMS_UNIFORM_BYTES);
    const scratch = createAxialBeamsScratch();
    const view = defaultView();

    // Open ringworld -> 0-draw skip
    const open = debugRing();
    expect(
      packAxialBeamsInto(open, view, 0, 1920, 1080, 0, false, null, scratch, out, false),
    ).toMatchObject({
      active: false,
      reason: 'open-ring',
    });

    // Vacuum cylinder -> 0-draw skip
    const vac = islandThreeRing(6, { atmosphere: { ...open.atmosphere, density: 0 } });
    expect(
      packAxialBeamsInto(vac, view, 0, 1920, 1080, 0, false, null, scratch, out, false),
    ).toMatchObject({
      active: false,
      reason: 'vacuum',
    });

    // Wrecked cylinder -> 0-draw skip
    const wrecked = { ...islandThreeRing(6), condition: 'wrecked' } as unknown as RingSpec;
    expect(
      packAxialBeamsInto(wrecked, view, 0, 1920, 1080, 0, false, null, scratch, out, false),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    // Night cylinder -> 0-draw skip
    const optB = islandThreeRing(6);
    const nightView = defaultView({ s: optB.circumferenceM * 0.5 });
    expect(
      packAxialBeamsInto(
        optB,
        nightView,
        0,
        1920,
        1080,
        0,
        false,
        { daylight: 0.02 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'night' });

    // Option B daytime -> active with bandPairs = 3, zero-alloc scratch.result reuse
    const resB = packAxialBeamsInto(optB, view, 0, 1920, 1080, 3, false, null, scratch, out, false);
    expect(resB).toBe(scratch.result);
    expect(resB.active).toBe(true);
    expect(resB.mode).toBe('option-b');
    expect(resB.bandPairs).toBe(3);
    expect(out[18]).toBe(3);
    expect(out[23]).toBeCloseTo(AXIAL_BEAMS_MAX_HDR, 6);

    // Option A daytime -> active with bandPairs = 0, reuses same scratch.result instance
    const optA = islandThreeRing(1);
    const resA = packAxialBeamsInto(optA, view, 0, 1920, 1080, 3, false, null, scratch, out, false);
    expect(resA).toBe(scratch.result);
    expect(resA).toBe(resB);
    expect(resA.active).toBe(true);
    expect(resA.mode).toBe('option-a');
    expect(resA.bandPairs).toBe(0);
    expect(out[18]).toBe(0);
  });

  it('packs exact left-handed Arcward camera basis (camRight = (0, 1, 0) at yaw = 0), freezes reducedMotion, and meets CPU budget', async () => {
    const out = new Float32Array(AXIAL_BEAMS_UNIFORM_FLOATS);
    const scratch = createAxialBeamsScratch();
    const ring = islandThreeRing(6);
    const v0 = defaultView({ yaw: 0, pitch: 0 });
    const res = packAxialBeamsInto(ring, v0, 45.2, 1920, 1080, 17, true, null, scratch, out, false);
    expect(res.active).toBe(true);
    // Forward = (1, 0, 0), Right = (0, 1, 0), Up = (0, 0, 1)
    expect(out[0]).toBeCloseTo(1, 6);
    expect(out[1]).toBeCloseTo(0, 6);
    expect(out[2]).toBeCloseTo(0, 6);
    expect(out[4]).toBeCloseTo(0, 6);
    expect(out[5]).toBeCloseTo(1, 6);
    expect(out[6]).toBeCloseTo(0, 6);
    expect(out[8]).toBeCloseTo(0, 6);
    expect(out[9]).toBeCloseTo(0, 6);
    expect(out[10]).toBeCloseTo(1, 6);
    // reducedMotion freezes animTimeS & jitterPhase to exact 0
    expect(out[28]).toBe(0);
    expect(out[29]).toBe(0);
    expect(out[30]).toBe(1);

    // Rule 9 CPU budget check: real budget < 0.05 ms/frame, test cap = 10x (0.5 ms/frame).
    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packAxialBeamsInto(ring, v0, 12.5, 1920, 1080, i, false, null, scratch, out, false);
      }
    });
    const perFrameMs = m.normalisedMs / n;
    console.info(
      `[axial-beams] packAxialBeamsInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('enforces WGSL safety invariants on both f32 and shader-f16 shaders', () => {
    for (const src of [AXIAL_BEAMS_SHADER_WGSL, AXIAL_BEAMS_SHADER_F16_WGSL]) {
      expect(src).not.toContain('pow(');
      expect(src).not.toContain('dpdx(');
      expect(src).not.toContain('dpdy(');
      expect(src).not.toContain('fwidth(');
      expect(src).toContain('override AB_OPTION_B: bool');
      expect(src).toContain('fn abCylinderMaxT(');
      expect(src).toContain('fn abWindowGate(');
      expect(src).toContain('fn clampAxialBeamsHdr(');
      expect(src).toContain('40.0)');
    }
    expect(AXIAL_BEAMS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(AXIAL_BEAMS_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into depthless/read-only sharedColorPass, avoids writable depth, selects f16/f32 & Option A/B pipelines, and clears views safely', async () => {
    const gpuF16 = makeMockGpu({ hasF16: true });
    const ring = islandThreeRing(6);
    const optA = islandThreeRing(1);
    const pass = createAxialBeamsPass();
    await pass.init(gpuF16.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(gpuF16.shaderCodes[0]).toContain('enable f16;');

    // @binding(1) (uniforms) must be visible in both VERTEX and FRAGMENT stages (out.ray precomputed in VS).
    const bgl = gpuF16.bglEntries[0] ?? [];
    const uniformBinding = bgl.find((e) => e.binding === 1);
    expect(uniformBinding).toBeDefined();
    expect(((uniformBinding?.visibility ?? 0) & 3) === 3).toBe(true);

    // Four specialized pipelines: Option B & Option A x (depthless + readOnlyDepth greater-equal).
    expect(gpuF16.pipelineDescs.length).toBe(4);
    expect(gpuF16.pipelineDescs.filter((p) => p.constants?.AB_OPTION_B === 1).length).toBe(2);
    expect(gpuF16.pipelineDescs.filter((p) => p.constants?.AB_OPTION_B === 0).length).toBe(2);
    expect(
      gpuF16.pipelineDescs.filter(
        (p) =>
          p.depthStencil?.depthCompare === 'always' && p.depthStencil?.depthWriteEnabled === false,
      ).length,
    ).toBe(2);

    // Open ring -> 0 draws
    pass.encode(gpuF16.makeCtx(debugRing(), { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');

    // Depthless sharedColorPass (Option B) -> coalesces cleanly with 5-arg internal viewport
    pass.setRing(ring);
    pass.encode(
      gpuF16.makeCtx(ring, {
        sharedMode: 'depthless',
        targets: { internalWidth: 1280, internalHeight: 720 },
      }),
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');
    const optBPipe = gpuF16.sharedEncoders.at(-1)?.setPipeline.mock.calls[0]?.[0];
    expect(gpuF16.sharedEncoders.at(-1)?.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(gpuF16.sharedEncoders.at(-1)?.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);

    // Read-only depth sharedColorPass -> coalesces cleanly with specialized Option A vs Option B pipeline
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'readonly-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    const optBRoPipe = gpuF16.sharedEncoders.at(-1)?.setPipeline.mock.calls[0]?.[0];
    expect(optBRoPipe).not.toBe(optBPipe);

    pass.setRing(optA);
    pass.encode(gpuF16.makeCtx(optA, { sharedMode: 'readonly-depth' }));
    expect(pass.lastMode).toBe('option-a');
    const optARoPipe = gpuF16.sharedEncoders.at(-1)?.setPipeline.mock.calls[0]?.[0];
    expect(optARoPipe).not.toBe(optBRoPipe);

    // Writable depth sharedColorPass -> falls back to standalone color-only pass with 5-arg viewport
    pass.setRing(ring);
    pass.encode(
      gpuF16.makeCtx(ring, {
        sharedMode: 'writable-depth',
        targets: { internalWidth: 960, internalHeight: 540 },
      }),
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(gpuF16.getPassBegins()).toBe(1);
    expect(gpuF16.getPassEnds()).toBe(1);
    expect(gpuF16.standaloneEncoders.at(-1)?.setViewport).toHaveBeenCalledWith(
      0,
      0,
      960,
      540,
      0,
      1,
    );
    expect(gpuF16.standaloneEncoders.at(-1)?.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);

    // Nested try/finally clears #colorAttachment.view even if rp.end() throws on standalone path
    expect(() =>
      pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'none', throwOnEnd: true })),
    ).toThrow('simulated rp.end failure');
    const leakedAtt = gpuF16.standaloneColorAttachments.at(-1);
    const firstAtt = Array.from(leakedAtt ?? [])[0];
    expect(firstAtt?.view).toBeUndefined();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(gpuF16.destroyed).toContain('axial-beams-uniforms');

    // Stale async init cancelled by destroy()
    const gpuSlow = makeMockGpu({ hasF16: false, deferAsync: true });
    const pass2 = new AxialBeamsPass();
    const p = pass2.init(gpuSlow.device, ring);
    pass2.destroy();
    gpuSlow.resolveAllAsync();
    await p;
    pass2.encode(gpuSlow.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('guards missing frameUniforms and non-callable standalone beginRenderPass before writeBuffer', async () => {
    const gpu = makeMockGpu({ hasF16: true });
    const ring = islandThreeRing(6);
    const pass = createAxialBeamsPass();
    await pass.init(gpu.device, ring);

    const validCtx = gpu.makeCtx(ring, { sharedMode: 'none' });
    pass.encode({ ...validCtx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode({
      ...validCtx,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(gpu.device.queue.writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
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

    expect(axialBeamsBandPairCount(defaultedOptB)).toBe(3);
    expect(axialBeamsBandPairCount(defaultedOptBTrimmed)).toBe(3);
    expect(axialBeamsBandPairCount(explicitOptAOnBandedGen)).toBe(0);
    expect(axialBeamsBandPairCount(openBanded)).toBe(0);

    const out = new Float32Array(AXIAL_BEAMS_UNIFORM_FLOATS);
    const scratch = createAxialBeamsScratch();
    const resDef = packAxialBeamsInto(
      defaultedOptB,
      defaultView({ ts0: 1e12, s: 42 }),
      0,
      1920,
      1080,
      0,
      false,
      null,
      scratch,
      out,
      false,
    );
    expect(resDef.active).toBe(true);
    expect(resDef.mode).toBe('option-b');
    expect(resDef.bandPairs).toBe(3);
    expect(out[17]).toBeGreaterThanOrEqual(0);
    expect(out[17]).toBeLessThan(1);
    for (let i = 0; i < AXIAL_BEAMS_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }

    // Coalescing without standalone colorView/encoder + 0-byte steady-state reducedMotion deduplication
    const gpu = makeMockGpu({ hasF16: true });
    const pass = createAxialBeamsPass({ reducedMotion: true });
    await pass.init(gpu.device, defaultedOptB);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    const baseShared = gpu.makeCtx(defaultedOptB, { sharedMode: 'readonly-depth' });
    const coalescedOnlyCtx = {
      ...baseShared,
      colorView: undefined,
      encoder: undefined,
    } as unknown as HifiFrameContext;

    pass.setDebugOverride({ timeS: 0 });
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastUploadedBytes).toBe(AXIAL_BEAMS_UNIFORM_BYTES);
    expect(gpu.device.queue.writeBuffer).toHaveBeenCalledTimes(1);

    // Steady-state reducedMotion frame with advancing override.timeS skips writeBuffer completely (0 bytes)
    pass.setDebugOverride({ timeS: 60 });
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.device.queue.writeBuffer).toHaveBeenCalledTimes(1);

    // Turning reducedMotion off resumes animation & uploads once
    pass.setReducedMotion(false);
    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(AXIAL_BEAMS_UNIFORM_BYTES);
    expect(gpu.device.queue.writeBuffer).toHaveBeenCalledTimes(2);
    pass.destroy();

    // f16 shader/pipeline compile failure falls back cleanly to f32
    let f16Failed = false;
    const fbGpu = makeMockGpu({ hasF16: true });
    const origCreateShaderModule = fbGpu.device.createShaderModule;
    fbGpu.device.createShaderModule = vi.fn((desc: GPUShaderModuleDescriptor) => {
      if (desc.label === 'axial-beams.f16') {
        f16Failed = true;
        throw new Error('simulated f16 compile error');
      }
      return origCreateShaderModule(desc);
    });

    const fbPass = createAxialBeamsPass();
    await fbPass.init(fbGpu.device, defaultedOptB);
    expect(f16Failed).toBe(true);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.encode(fbGpu.makeCtx(defaultedOptB, { sharedMode: 'depthless' }));
    expect(fbPass.lastDrawCalls).toBe(1);
    fbPass.destroy();
    expect(fbPass.lastUsedF16).toBe(false);
    expect(fbPass.lastUploadedBytes).toBe(0);
  });
});
