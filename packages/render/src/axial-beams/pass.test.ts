import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { createAxialBeamsScratch, packAxialBeamsInto } from './model.ts';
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
  let passBegins = 0;
  let passEnds = 0;
  let sharedDraws = 0;
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];

  const makeEncoder = (isShared: boolean) =>
    ({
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
      }),
    }) as unknown as GPURenderPassEncoder;

  const features = new Set<string>(options.hasF16 ? ['shader-f16'] : []);
  const device = {
    features,
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {} as GPUShaderModule;
    }),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          pendingResolvers.push(res);
        });
      }
      return Promise.resolve({} as GPURenderPipeline);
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
    } = {},
  ): HifiFrameContext => {
    const sharedEnc = makeEncoder(true);
    const standaloneEnc = makeEncoder(false);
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
        beginRenderPass: vi.fn(() => {
          passBegins++;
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
      sharedColorPass,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    destroyed,
    draws,
    shaderCodes,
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
    const all = discoverPasses();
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
      packAxialBeamsInto(open, view, 0, 1920, 1080, 0, false, null, scratch, out),
    ).toMatchObject({
      active: false,
      reason: 'open-ring',
    });

    // Vacuum cylinder -> 0-draw skip
    const vac = islandThreeRing(6, { atmosphere: { ...open.atmosphere, density: 0 } });
    expect(
      packAxialBeamsInto(vac, view, 0, 1920, 1080, 0, false, null, scratch, out),
    ).toMatchObject({
      active: false,
      reason: 'vacuum',
    });

    // Wrecked cylinder -> 0-draw skip
    const wrecked = { ...islandThreeRing(6), condition: 'wrecked' } as unknown as RingSpec;
    expect(
      packAxialBeamsInto(wrecked, view, 0, 1920, 1080, 0, false, null, scratch, out),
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
      ),
    ).toMatchObject({ active: false, reason: 'night' });

    // Option B daytime -> active with bandPairs = 3
    const resB = packAxialBeamsInto(optB, view, 0, 1920, 1080, 3, false, null, scratch, out);
    expect(resB.active).toBe(true);
    expect(resB.mode).toBe('option-b');
    expect(resB.bandPairs).toBe(3);
    expect(out[18]).toBe(3);
    expect(out[23]).toBeCloseTo(AXIAL_BEAMS_MAX_HDR, 6);

    // Option A daytime -> active with bandPairs = 0
    const optA = islandThreeRing(1);
    const resA = packAxialBeamsInto(optA, view, 0, 1920, 1080, 3, false, null, scratch, out);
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
    const res = packAxialBeamsInto(ring, v0, 45.2, 1920, 1080, 17, true, null, scratch, out);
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
        packAxialBeamsInto(ring, v0, 12.5, 1920, 1080, i, false, null, scratch, out);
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
      expect(src).toContain('fn abCylinderMaxT(');
      expect(src).toContain('fn abWindowGate(');
    }
    expect(AXIAL_BEAMS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(AXIAL_BEAMS_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into depthless/read-only sharedColorPass, avoids writable depth, selects f16/f32, and cancels stale init', async () => {
    const gpuF16 = makeMockGpu({ hasF16: true });
    const ring = islandThreeRing(6);
    const pass = createAxialBeamsPass();
    await pass.init(gpuF16.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(gpuF16.shaderCodes[0]).toContain('enable f16;');

    // Open ring -> 0 draws
    pass.encode(gpuF16.makeCtx(debugRing(), { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');

    // Depthless sharedColorPass -> coalesces cleanly
    pass.setRing(ring);
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');

    // Read-only depth sharedColorPass -> coalesces cleanly
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'readonly-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);

    // Writable depth sharedColorPass -> falls back to standalone color-only pass (never binds writable depth!)
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'writable-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(gpuF16.getPassBegins()).toBe(1);
    expect(gpuF16.getPassEnds()).toBe(1);

    pass.destroy();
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
});
