import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import {
  computeShadowSquaresStateInto,
  createShadowSquaresState,
  evaluateShadowSquareRayCpu,
  packShadowSquaresUniforms,
  shouldSkipShadowSquares,
} from './math.ts';
import * as localPassModule from './pass.ts';
import {
  buildShadowSquaresShaderWgsl,
  createShadowSquaresPass,
  flag,
  SHADOW_SQUARES_PASS_ORDER,
  SHADOW_SQUARES_SHADER_F16_WGSL,
  SHADOW_SQUARES_SHADER_WGSL,
  ShadowSquaresPass,
} from './pass.ts';
import {
  SHADOW_SQUARES_FLAG,
  SHADOW_SQUARES_UNIFORM_BYTES,
  SHADOW_SQUARES_UNIFORM_FLOATS,
} from './types.ts';

function makeMockGpuHarness(
  opts: { hasF16?: boolean; deferPipeline?: boolean; throwOnDraw?: boolean } = {},
) {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let sharedDrawCalls = 0;
  let beginPassCalls = 0;
  let endPassCalls = 0;
  let buffersCreated = 0;
  let buffersDestroyed = 0;
  let lastUniforms: Float32Array | null = null;
  let resolvePipeline: ((p: unknown) => void) | null = null;

  const features = new Set<string>(opts.hasF16 ? ['shader-f16'] : []);
  const fakeDevice = {
    features,
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: () => {
      if (opts.deferPipeline) {
        return new Promise((resolve) => {
          resolvePipeline = resolve;
        });
      }
      return Promise.resolve({});
    },
    createBuffer: () => {
      buffersCreated++;
      return {
        destroy: () => {
          buffersDestroyed++;
        },
      };
    },
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (_buf: unknown, _off: number, data: Float32Array) => {
        writeBufferCalls++;
        lastUniforms = new Float32Array(data);
      },
    },
  } as unknown as GPUDevice;

  const sharedFrameUniforms = {} as GPUBuffer;

  const makeCtx = (
    ring: RingSpec,
    timeS: number,
    overrides: {
      h?: number;
      sharedHasDepth?: boolean;
      fovRad?: number;
      width?: number;
      height?: number;
    } = {},
  ): FrameContext => {
    const sharedPass = overrides.sharedHasDepth
      ? {
          hasDepth: true,
          encoder: {
            setViewport: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              sharedDrawCalls++;
            },
          },
        }
      : undefined;

    return {
      device: fakeDevice,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
              if (opts.throwOnDraw) throw new Error('synthetic draw failure');
            },
            end: () => {
              endPassCalls++;
            },
          };
        },
      },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: sharedFrameUniforms,
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: overrides.h ?? 80,
        yaw: 0,
        pitch: 0.7,
        fovRad: overrides.fovRad ?? 1.1,
        timeS,
      },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS,
      quality: 'high',
      width: overrides.width ?? 1280,
      height: overrides.height ?? 720,
      sharedColorPass: sharedPass,
    } as unknown as FrameContext;
  };

  return {
    fakeDevice,
    makeCtx,
    resolvePipeline: () => resolvePipeline?.({}),
    getCounts: () => ({
      writeBufferCalls,
      drawCalls,
      sharedDrawCalls,
      beginPassCalls,
      endPassCalls,
      buffersCreated,
      buffersDestroyed,
      lastUniforms,
    }),
  };
}

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { COPY_DST: 8, UNIFORM: 64 };

describe('ShadowSquaresPass (unit & math)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies 5-arg viewport/scissor on standalone fallback and clears attachment views even if end() throws', async () => {
    const viewports: Array<[number, number, number, number, number, number]> = [];
    const scissors: Array<[number, number, number, number]> = [];
    const capturedDescs: GPURenderPassDescriptor[] = [];
    const mockBuf = { destroy: () => {} } as unknown as GPUBuffer;
    const mockDevice = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: () => mockBuf,
      createRenderPipelineAsync: async () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const great = ringSpecFromName('open-ring-standalone', presets.great).spec;
    const pass = createShadowSquaresPass();
    await pass.init(mockDevice, great);

    let throwEnd = true;
    const fakeEncoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        capturedDescs.push(desc);
        return {
          setViewport: (x: number, y: number, w: number, h: number, minD: number, maxD: number) =>
            viewports.push([x, y, w, h, minD, maxD]),
          setScissorRect: (x: number, y: number, w: number, h: number) =>
            scissors.push([x, y, w, h]),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {
            if (throwEnd) throw new Error('end fail');
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    const baseCtx = makeMockGpuHarness().makeCtx(great, 100);
    delete (baseCtx as { sharedColorPass?: unknown }).sharedColorPass;
    Object.assign(baseCtx, {
      encoder: fakeEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
    });

    expect(() => pass.encode(baseCtx)).toThrow('end fail');
    const ca = [...(capturedDescs[0]?.colorAttachments ?? [])][0] as GPURenderPassColorAttachment;
    const da = capturedDescs[0]?.depthStencilAttachment as GPURenderPassDepthStencilAttachment;
    expect(ca.view).toBeUndefined();
    expect(da.view).toBeUndefined();
    expect(viewports[0]).toEqual([0, 0, 960, 540, 0, 1]);
    expect(scissors[0]).toEqual([0, 0, 960, 540]);

    throwEnd = false;
    delete (baseCtx as { targets?: unknown }).targets;
    pass.encode(baseCtx);
    expect(viewports[1]).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(scissors[1]).toEqual([0, 0, 1280, 720]);
    pass.destroy();
  });
  it('auto-discovers strictly behind ?flags=shadow-squares at order 264 with f16/f32 WGSL variants', () => {
    expect(flag).toBe(SHADOW_SQUARES_FLAG);
    expect(SHADOW_SQUARES_PASS_ORDER).toBe(SKY_PASS_ORDER + 4);
    expect(SHADOW_SQUARES_PASS_ORDER).toBeGreaterThan(SKY_PASS_ORDER);
    expect(SHADOW_SQUARES_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);

    const discovered = [{ id: 'shadow-squares', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((e) => e.id === 'shadow-squares');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SHADOW_SQUARES_FLAG);
    expect(enabledPasses(discovered, new Set()).some((e) => e.id === 'shadow-squares')).toBe(false);
    expect(
      enabledPasses(discovered, new Set([SHADOW_SQUARES_FLAG])).some(
        (e) => e.id === 'shadow-squares',
      ),
    ).toBe(true);

    const f32Code = buildShadowSquaresShaderWgsl(false);
    const f16Code = buildShadowSquaresShaderWgsl(true);
    expect(f32Code).toBe(SHADOW_SQUARES_SHADER_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f32Code).toContain('alias sf16 = f32;');
    expect(f16Code.startsWith('enable f16;\n')).toBe(true);
    expect(f16Code).toContain('alias sf16 = f16;');
    expect(f16Code).toContain('alias svec3 = vec3<f16>;');
  });

  it('fast-skips with strict 0 draws on disabled, O’Neill cylinders, artificial rings, and underground', async () => {
    const great = ringSpecFromName('great-skip', presets.great).spec;
    const island = ringSpecFromName('island-skip', cylinderPresets.islandThree).spec;
    const banded = ringSpecFromName('banded-skip', cylinderPresets.islandThreeBanded).spec;
    const artificialOpen = ringSpecFromName('art-open', {
      ringClass: 'small',
      light: 'artificial',
    }).spec;

    expect(shouldSkipShadowSquares(great, true, 80, false, null, 0, 1)).toBe(false);
    expect(shouldSkipShadowSquares(great, false, 80, false, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(island, true, 80, false, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(banded, true, 80, false, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(artificialOpen, true, 80, false, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(great, true, -35, false, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(great, true, 80, true, null, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(great, true, 80, false, 100, 0, 1)).toBe(true);
    expect(shouldSkipShadowSquares(great, true, 80, false, null, 0.9, 1)).toBe(true);
    expect(shouldSkipShadowSquares(great, true, 80, false, null, 0, 0)).toBe(true);

    const h = makeMockGpuHarness();
    const pass = createShadowSquaresPass();
    await pass.init(h.fakeDevice, great);

    // 1. Disabled -> 0 draws, 0 writeBuffer
    pass.setEnabled(false);
    pass.encode(h.makeCtx(great, 100));
    expect(pass.lastDrawn).toBe(false);
    expect(h.getCounts().drawCalls).toBe(0);
    expect(h.getCounts().writeBufferCalls).toBe(0);

    // 2. O'Neill cylinder -> 0 draws
    pass.setEnabled(true);
    pass.setRing(island);
    pass.encode(h.makeCtx(island, 100));
    expect(pass.lastDrawn).toBe(false);
    expect(h.getCounts().drawCalls).toBe(0);

    // 3. Deep underground (h = -40 m) -> 0 draws
    pass.setRing(great);
    pass.encode(h.makeCtx(great, 100, { h: -40 }));
    expect(pass.lastDrawn).toBe(false);
    expect(h.getCounts().drawCalls).toBe(0);

    // 4. Explicit underground flag -> 0 draws
    pass.setUnderground(true);
    pass.encode(h.makeCtx(great, 100, { h: 120 }));
    expect(pass.lastDrawn).toBe(false);
    expect(h.getCounts().drawCalls).toBe(0);

    // 5. Open ring habitat above ground -> draws cleanly!
    pass.setUnderground(false);
    pass.encode(h.makeCtx(great, 100, { h: 120 }));
    expect(pass.lastDrawn).toBe(true);
    expect(h.getCounts().drawCalls).toBe(1);
    pass.destroy();
  });

  it('aligns shadow-square silhouettes, wire filaments, eclipse penumbra & diamond-ring side with Scheme A physics', () => {
    const great = ringSpecFromName('great-eclipse', presets.great).spec;
    expect(great.light.kind).toBe('squares');

    const light = createLightSample();
    const state = createShadowSquaresState();
    const viewPos = { ts0: 0, s: 0, u: 0, h: 120 };

    // Midnight (dayFraction = 0): shadow square centered directly overhead (zenith ray hits plate).
    const tMidnight = timeForDayFraction(great, 0, 0);
    lightAtInto(great, 0, 0, tMidnight, light);
    computeShadowSquaresStateInto(
      state,
      great,
      viewPos,
      light,
      tMidnight,
      1.1,
      1920,
      1080,
      false,
      1,
      1,
      1,
    );
    const midnightZenith = evaluateShadowSquareRayCpu(state, 0, 0, 1);
    expect(midnightZenith.nearPlateCov).toBeGreaterThan(0.95);
    expect(midnightZenith.wireCov).toBeLessThan(0.05);
    expect(state.eclipseAmt).toBeGreaterThan(0.95);
    expect(state.totality).toBeGreaterThan(0.9);

    // Noon (dayFraction = 0.5): zenith sits in sunlit gap -> plateCov = 0, wire filament hits at u = 0!
    const tNoon = timeForDayFraction(great, 0, 0.5);
    lightAtInto(great, 0, 0, tNoon, light);
    computeShadowSquaresStateInto(
      state,
      great,
      viewPos,
      light,
      tNoon,
      1.1,
      1920,
      1080,
      false,
      1,
      1,
      1,
    );
    const noonZenith = evaluateShadowSquareRayCpu(state, 0, 0, 1);
    expect(noonZenith.nearPlateCov).toBe(0);
    expect(noonZenith.wireCov).toBeGreaterThan(0.9);
    expect(state.eclipseAmt).toBe(0);
    expect(state.penumbra).toBe(0);

    // Dawn egress vs dusk ingress: diamondSide flips cleanly across plate edges!
    computeShadowSquaresStateInto(
      state,
      great,
      viewPos,
      light,
      tNoon,
      1.1,
      1920,
      1080,
      false,
      1,
      1,
      1,
      {
        platePhase: 0.24,
      },
    );
    const sideDawn = state.diamondSide;
    computeShadowSquaresStateInto(
      state,
      great,
      viewPos,
      light,
      tNoon,
      1.1,
      1920,
      1080,
      false,
      1,
      1,
      1,
      {
        platePhase: 0.76,
      },
    );
    const sideDusk = state.diamondSide;
    expect(sideDawn).toBe(-1);
    expect(sideDusk).toBe(1);

    // Open orbital ring habitat (debugRing) also synthesizes valid shadow squares & wire filaments.
    const small = debugRing();
    lightAtInto(small, 0, 0, 0, light);
    computeShadowSquaresStateInto(
      state,
      small,
      viewPos,
      light,
      0,
      1.1,
      1920,
      1080,
      false,
      1,
      1,
      1,
      {
        platePhase: 0.0,
      },
    );
    const smallZenith = evaluateShadowSquareRayCpu(state, 0, 0, 1);
    expect(smallZenith.nearPlateCov).toBeGreaterThan(0.95);
  });

  it('produces 0 NaNs on NaN/±Infinity inputs and freezes bit-for-bit under prefers-reduced-motion', async () => {
    const great = ringSpecFromName('great-nan', presets.great).spec;
    const brokenRing: RingSpec = {
      ...great,
      star: {
        ...great.star,
        angularRadiusRad: Number.NaN,
        colorRGB: [Number.POSITIVE_INFINITY, Number.NaN, Number.NEGATIVE_INFINITY],
      },
      atmosphere: { ...great.atmosphere, density: Number.NaN },
    };

    const light = createLightSample();
    light.sunVisible = Number.NaN;
    light.skyLight = Number.POSITIVE_INFINITY;
    light.sunDirLocal[0] = Number.NaN;
    light.sunDirLocal[1] = Number.POSITIVE_INFINITY;
    light.sunDirLocal[2] = Number.NEGATIVE_INFINITY;

    const state = createShadowSquaresState();
    computeShadowSquaresStateInto(
      state,
      brokenRing,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NEGATIVE_INFINITY, h: -0 },
      light,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      -5,
      false,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    );
    const buf = new Float32Array(SHADOW_SQUARES_UNIFORM_FLOATS);
    packShadowSquaresUniforms(buf, state);
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }

    // Reduced-motion produces bit-for-bit identical uniform writes across timeS = 0 vs 5,000 s.
    const h = makeMockGpuHarness();
    const pass = new ShadowSquaresPass({ reducedMotion: true });
    await pass.init(h.fakeDevice, great);
    pass.encode(h.makeCtx(great, 0));
    const u0 = h.getCounts().lastUniforms;
    pass.encode(h.makeCtx(great, 5000));
    const u1 = h.getCounts().lastUniforms;
    expect(u0).not.toBeNull();
    expect(u1).not.toBeNull();
    expect(Array.from(u0 ?? [])).toEqual(Array.from(u1 ?? []));
    pass.destroy();
  });

  it('hardens lifecycle (#initToken, #destroyed, f16 detection, sharedColorPass coalescing, try/finally)', async () => {
    const great = ringSpecFromName('great-life', presets.great).spec;

    // 1. f16 feature detection + sharedColorPass coalescing
    const hF16 = makeMockGpuHarness({ hasF16: true });
    const passF16 = createShadowSquaresPass();
    await passF16.init(hF16.fakeDevice, great);
    expect(passF16.useF16).toBe(true);
    passF16.encode(hF16.makeCtx(great, 50, { sharedHasDepth: true }));
    expect(passF16.lastDrawn).toBe(true);
    expect(passF16.lastCoalesced).toBe(true);
    expect(hF16.getCounts().sharedDrawCalls).toBe(1);
    expect(hF16.getCounts().beginPassCalls).toBe(0);
    passF16.destroy();
    passF16.destroy(); // idempotent
    expect(hF16.getCounts().buffersDestroyed).toBe(1);
    passF16.encode(hF16.makeCtx(great, 60));
    expect(passF16.lastDrawn).toBe(false);

    // 2. destroy() mid-init cancels zombie activation cleanly
    const hDefer = makeMockGpuHarness({ deferPipeline: true });
    const passDefer = createShadowSquaresPass();
    const initPromise = passDefer.init(hDefer.fakeDevice, great);
    passDefer.destroy();
    hDefer.resolvePipeline();
    await initPromise;
    expect(hDefer.getCounts().buffersCreated).toBe(0);
    passDefer.encode(hDefer.makeCtx(great, 10));
    expect(passDefer.lastDrawn).toBe(false);

    // 3. Standalone pass calls rp.end() even when draw() throws
    const hThrow = makeMockGpuHarness({ throwOnDraw: true });
    const passThrow = createShadowSquaresPass();
    await passThrow.init(hThrow.fakeDevice, great);
    expect(passThrow.useF16).toBe(false);
    expect(() => passThrow.encode(hThrow.makeCtx(great, 10))).toThrow('synthetic draw failure');
    expect(hThrow.getCounts().beginPassCalls).toBe(1);
    expect(hThrow.getCounts().endPassCalls).toBe(1);
    passThrow.destroy();
  });

  it('meets Rule-9 perfkit CPU budget for 500x zero-alloc encode rounds', async () => {
    const great = ringSpecFromName('great-perf', presets.great).spec;
    const h = makeMockGpuHarness({ hasF16: true });
    const pass = createShadowSquaresPass();
    await pass.init(h.fakeDevice, great);
    const ctx = h.makeCtx(great, 1200, { sharedHasDepth: true });

    const m = await measureBudget(
      () => {
        let drawn = 0;
        for (let i = 0; i < 500; i++) {
          pass.encode(ctx);
          if (pass.lastDrawn) drawn++;
        }
        return drawn;
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    console.info(
      `[shadow-squares cpu perf] 500x encode(): ms=${m.ms.toFixed(4)}ms (norm=${m.normalisedMs.toFixed(4)}ms, perFrame=${(m.ms / 500).toFixed(5)}ms, factor=${m.runnerFactor.toFixed(2)})`,
    );

    // Rule-9: real budget is 1.5 ms per 500x encode batch (3 us/frame); CI asserts at 10x (15.0 ms).
    expect(m.normalisedMs).toBeLessThan(15.0);
    pass.destroy();
  });

  it('runs without WebGPU globals, deduplicates steady-state reducedMotion uploads, guards zero extents & NaN overrides, and pins f32 NaN-safe HDR cap', async () => {
    vi.unstubAllGlobals();
    const great = ringSpecFromName('great-hardening', presets.great).spec;
    const islandBase = ringSpecFromName('defaulted-optb', cylinderPresets.islandThree).spec;
    const defaultedOptionB: RingSpec = {
      ...islandBase,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
    };

    // Prebuilt F16 shader + f32 NaN-safe hue-preserving HDR cap + ordered smoothstep guards.
    expect(SHADOW_SQUARES_SHADER_F16_WGSL).toBe(buildShadowSquaresShaderWgsl(true));
    expect(SHADOW_SQUARES_SHADER_WGSL).toContain('fn clampShadowSquaresHdr(');
    expect(SHADOW_SQUARES_SHADER_WGSL).toContain('let angRimLo = min(');
    expect(SHADOW_SQUARES_SHADER_WGSL).toContain('let uRimLo = min(');
    expect(SHADOW_SQUARES_SHADER_WGSL).toContain('let farURimLo = min(');
    expect(SHADOW_SQUARES_SHADER_F16_WGSL).toContain('let starRgbSafe = clamp(');

    // Defaulted O'Neill Option B cylinder fast-skips cleanly.
    expect(shouldSkipShadowSquares(defaultedOptionB, true, 80, false, null, 0, 1)).toBe(true);

    // NaN debug override falls back to pass intensity/gains instead of collapsing to 0 and skipping.
    expect(
      shouldSkipShadowSquares(great, true, 80, false, null, 0, 1, { intensity: Number.NaN }),
    ).toBe(false);
    const light = createLightSample();
    lightAtInto(great, 0, 0, 0, light);
    const st = createShadowSquaresState();
    computeShadowSquaresStateInto(
      st,
      great,
      { ts0: 0, s: 0, u: 0, h: 100 },
      light,
      0,
      1.1,
      1280,
      720,
      false,
      1.2,
      1.4,
      0.8,
      {
        intensity: Number.NaN,
        wireGlintGain: Number.NaN,
        twilightGain: Number.NaN,
      },
    );
    expect(st.intensity).toBeCloseTo(1.2, 6);
    expect(st.wireGlintGain).toBeCloseTo(1.4, 6);
    expect(st.twilightGain).toBeCloseTo(0.8, 6);

    // Zero global WebGPU stubs + 0-byte steady-state reducedMotion dedup + zero-extent guard.
    const h = makeMockGpuHarness({ hasF16: true });
    const pass = createShadowSquaresPass({ reducedMotion: true });
    await pass.init(h.fakeDevice, great);
    expect(pass.useF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.getStats().lastUsedF16).toBe(true);

    // Zero-sized render target fast-skips with 0 draws and 0 uploaded bytes.
    pass.encode(h.makeCtx(great, 0, { width: 0, height: 720, sharedHasDepth: true }));
    expect(pass.lastDrawn).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(h.getCounts().writeBufferCalls).toBe(0);

    // Frame 1 uploads 128 B; Frame 2 under reducedMotion at timeS=5000 draws with 0 B uploaded!
    pass.encode(h.makeCtx(great, 0, { sharedHasDepth: true }));
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SHADOW_SQUARES_UNIFORM_BYTES);
    expect(h.getCounts().writeBufferCalls).toBe(1);

    pass.encode(h.makeCtx(great, 5000, { sharedHasDepth: true }));
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(h.getCounts().writeBufferCalls).toBe(1);

    // Turning reducedMotion off immediately resumes uniform updates.
    pass.setReducedMotion(false);
    pass.encode(h.makeCtx(great, 5001, { sharedHasDepth: true }));
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SHADOW_SQUARES_UNIFORM_BYTES);
    expect(h.getCounts().writeBufferCalls).toBe(2);

    pass.destroy();
    expect(pass.useF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
