// CPU unit tests for GTAO analytic slice visibility, flat-plane unity, interior corner darkening,
// trunk-edge distance falloff (no haloing), ambient-only shading composition, and lifecycle guards.
import { emptyViewState, type FrameContext } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAmbientOcclusion,
  combineAmbientOcclusion,
  DEFAULT_GTAO_CONFIG,
  gtaoDistanceFalloff,
  gtaoIntegrateSlice,
  temporalVarianceClamp,
} from './gtao.ts';
import gtaoWgsl from './gtao.wgsl?raw';
import { bakeHorizonOcclusionCpu, sampleHorizonOcclusionAt } from './horizon.ts';
import {
  AMBIENT_BLIT_WGSL,
  AMBIENT_PACK_R8_WGSL,
  AmbientPass,
  AmbientResources,
  ambientSampleWgsl,
  buildGtaoShaderWgsl,
  GTAO_SHADER_F16_WGSL,
  GTAO_SHADER_WGSL,
} from './pass.ts';

const HALF_PI = Math.PI * 0.5;

describe('GTAO slice integration (Jimenez 2016)', () => {
  it('evaluates to exactly 1.0 on flat planes at every view tilt angle', () => {
    for (const tilt of [-1.35, -0.9, -0.4, 0, 0.4, 0.9, 1.35]) {
      const h1 = tilt - HALF_PI;
      const h2 = tilt + HALF_PI;
      expect(gtaoIntegrateSlice(h1, h2, tilt)).toBeCloseTo(1.0, 6);
    }
  });

  it('evaluates to 0.5 in a symmetric 90-degree dihedral interior corner and 0 when fully enclosed', () => {
    expect(gtaoIntegrateSlice(-HALF_PI, 0, 0)).toBeCloseTo(0.5, 6);
    expect(gtaoIntegrateSlice(0, HALF_PI, 0)).toBeCloseTo(0.5, 6);
    expect(gtaoIntegrateSlice(0, 0, 0)).toBeCloseTo(0.0, 6);
  });

  it('decreases strictly as horizon angles tighten inward toward the view vector', () => {
    let prev = gtaoIntegrateSlice(-HALF_PI, HALF_PI, 0.25);
    for (const frac of [0.85, 0.65, 0.45, 0.25, 0.05]) {
      const cur = gtaoIntegrateSlice((0.25 - HALF_PI) * frac, (0.25 + HALF_PI) * frac, 0.25);
      expect(cur).toBeLessThan(prev);
      prev = cur;
    }
  });

  it('attenuates distant depth discontinuities to zero so foreground trunks cast no halo', () => {
    const r = DEFAULT_GTAO_CONFIG.radiusM;
    expect(gtaoDistanceFalloff(0.1 * r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(1);
    const mid = gtaoDistanceFalloff(0.6 * r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    // Background terrain 12 m behind a foreground trunk lies far past radiusM -> zero occlusion weight.
    expect(gtaoDistanceFalloff(r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(0);
    expect(gtaoDistanceFalloff(12, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(0);
    // Crevice depth tuning (#1082): outdoor radius reaches rock/gully pockets (< 4 m trunk guard)
    // and power > 1 deepens crevices while leaving flat open planes strictly at 1.0.
    expect(DEFAULT_GTAO_CONFIG.radiusM).toBeGreaterThanOrEqual(3.2);
    expect(DEFAULT_GTAO_CONFIG.radiusM).toBeLessThan(4.0);
    expect(DEFAULT_GTAO_CONFIG.power).toBeGreaterThan(1.0);
    expect(1.0 ** DEFAULT_GTAO_CONFIG.power).toBe(1.0);
  });
});

describe('ambientAt combination and temporal variance clamp', () => {
  it('returns baked horizon AO verbatim on laptop tier (gtaoStrength = 0) and scales ambient only', () => {
    expect(combineAmbientOcclusion(0.64, 0.1, 0)).toBeCloseTo(0.64, 6);
    expect(combineAmbientOcclusion(0.8, 1.0, 1)).toBeCloseTo(0.8, 6);
    expect(combineAmbientOcclusion(1.0, 0.45, 1)).toBeCloseTo(0.45, 6);
    const both = combineAmbientOcclusion(0.6, 0.5, 1);
    expect(both).toBeLessThanOrEqual(0.5);
    expect(both).toBeGreaterThanOrEqual(0.3);

    const direct: readonly [number, number, number] = [2.4, 1.8, 1.1];
    const ambient: readonly [number, number, number] = [0.2, 0.4, 0.6];
    const litFull = applyAmbientOcclusion(direct, ambient, 1);
    const litZero = applyAmbientOcclusion(direct, ambient, 0);
    // Direct sunlight is completely unaffected even when AO = 0.
    expect(litZero).toEqual([2.4, 1.8, 1.1]);
    expect(litFull[0] - litZero[0]).toBeCloseTo(0.2, 6);
    expect(litFull[1] - litZero[1]).toBeCloseTo(0.4, 6);
    expect(litFull[2] - litZero[2]).toBeCloseTo(0.6, 6);
  });

  it('clamps stale temporal history inside the neighbourhood mean +/- gamma * sigma window', () => {
    const samples = [0.8, 0.82, 0.79, 0.81, 0.8, 0.83, 0.78, 0.81, 0.8];
    const clampedDark = temporalVarianceClamp(0.1, samples, 1.25);
    const clampedBright = temporalVarianceClamp(1.0, samples, 1.25);
    expect(clampedDark).toBeGreaterThan(0.75);
    expect(clampedBright).toBeLessThan(0.86);
  });
});

describe('ambient lifecycle and non-finite guards (#705)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite inputs in GTAO, horizon CPU helpers, and ambientSampleWgsl', () => {
    expect(gtaoIntegrateSlice(Number.NaN, 0, 0)).toBe(1);
    expect(gtaoDistanceFalloff(Number.NaN, 2.6)).toBe(0);
    expect(gtaoDistanceFalloff(0.5, Number.NaN)).toBe(0);
    expect(combineAmbientOcclusion(Number.NaN, Number.NaN, Number.NaN)).toBe(1);
    expect(applyAmbientOcclusion([1, 2, 3], [0.5, 0.5, 0.5], Number.NaN)).toEqual([1.5, 2.5, 3.5]);
    expect(temporalVarianceClamp(Number.NaN, [0.5, Number.NaN, 0.7], Number.NaN)).toBeGreaterThan(
      0,
    );
    expect(
      Number.isFinite(sampleHorizonOcclusionAt([0, Number.NaN, 0, 0], 2, 2, 0, 0, Number.NaN)),
    ).toBe(true);
    const baked = bakeHorizonOcclusionCpu([0, 0, 0, 0], 2, 2, Number.NaN, undefined, {
      steps: Number.POSITIVE_INFINITY,
      gain: Number.NaN,
      border: Number.NaN,
    });
    expect(baked.length).toBe(4);
    expect(baked[0]).toBe(1);
    expect(ambientSampleWgsl(Number.NaN)).toContain('@group(2)');
  });

  it('cancels mid-init destroy without leaking buffers, frees VRAM on laptop downgrade, and guards NaN strength/viewport', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });

    const createdBuffers: Array<{ destroyed: boolean; destroy(): void }> = [];
    const createdTextures: Array<{ destroyed: boolean; destroy(): void; createView(): object }> =
      [];
    const writtenUniforms: Float32Array[] = [];
    let releaseCompute!: () => void;
    const gate = new Promise<void>((r) => {
      releaseCompute = r;
    });
    let waitNext = true;

    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createBindGroup: () => ({}),
      createComputePipelineAsync: async () => {
        if (waitNext) await gate;
        return {};
      },
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => {
        const b = {
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
        };
        createdBuffers.push(b);
        return b;
      },
      createTexture: (desc: { size: { width: number; height: number } }) => {
        expect(Number.isFinite(desc.size.width)).toBe(true);
        expect(Number.isFinite(desc.size.height)).toBe(true);
        const t = {
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        createdTextures.push(t);
        return t;
      },
      queue: {
        writeBuffer: (_buf: unknown, _off: number, data: ArrayBufferView) => {
          if (data instanceof Float32Array) writtenUniforms.push(new Float32Array(data));
        },
      },
    } as unknown as GPUDevice;

    // AmbientResources ignores NaN gtaoStrength and stays on fallback bind group.
    const res = AmbientResources.for(device);
    const fallbackBg = res.bindGroup;
    res.setPacked({} as GPUTextureView, Number.NaN);
    expect(res.gtaoStrength).toBe(0);
    expect(res.bindGroup).toBe(fallbackBg);

    const ring = ringSpecFromSeed(1n, 'ambient-guard', presets.orbital).spec;
    const pass = new AmbientPass();
    const initCountBefore = createdBuffers.length;

    // Destroy while init() is awaiting async pipeline creation: zero buffers leaked, pass stays disabled.
    const initPromise = pass.init(device, ring);
    pass.destroy();
    releaseCompute();
    await initPromise;
    expect(createdBuffers.length).toBe(initCountBefore);

    // Full init + hero encode with NaN viewport/config -> finite uniforms, then laptop downgrade frees VRAM.
    waitNext = false;
    await pass.init(device, ring);
    pass.setConfig({
      radiusM: Number.NaN,
      slices: Number.POSITIVE_INFINITY,
      stepsPerSide: Number.NaN,
      fadeStartM: Number.NaN,
      fadeEndM: Number.NaN,
      power: Number.NaN,
    });
    const fakeView = {} as GPUTextureView;
    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
    });
    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    const makeCtx = (quality: 'high' | 'low'): FrameContext => ({
      device,
      encoder,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: Number.NaN,
      height: Number.NaN,
      quality,
      ring,
      view: { ...emptyViewState(), yaw: Number.NaN, pitch: Number.NaN, fovRad: Number.NaN },
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
    });

    writtenUniforms.length = 0;
    pass.encode(makeCtx('high'));
    expect(pass.stats.enabled).toBe(true);
    expect(pass.stats.vramBytes).toBeGreaterThan(0);
    expect(writtenUniforms.length).toBeGreaterThan(0);
    const u0 = writtenUniforms[0] ?? new Float32Array();
    for (const v of u0) expect(Number.isFinite(v)).toBe(true);
    // Precomputed sinBias, startM, and invFalloffSpan in grading.yzw match DEFAULT_GTAO_CONFIG (#736).
    expect(u0[29]).toBeCloseTo(Math.sin(DEFAULT_GTAO_CONFIG.horizonBiasRad), 6);
    expect(u0[30]).toBeCloseTo(
      DEFAULT_GTAO_CONFIG.radiusM * DEFAULT_GTAO_CONFIG.falloffStartRatio,
      5,
    );
    expect(u0[31]).toBeCloseTo(
      1 / (DEFAULT_GTAO_CONFIG.radiusM * (1 - DEFAULT_GTAO_CONFIG.falloffStartRatio)),
      5,
    );

    const texturesBeforeDowngrade = createdTextures.slice(1); // skip AmbientResources 1x1 fallback
    pass.encode(makeCtx('low'));
    expect(pass.stats.enabled).toBe(false);
    expect(pass.stats.vramBytes).toBe(0);
    // Retired textures stay alive through the current encoder's submit (#1240), then drain 2 frames later.
    expect(texturesBeforeDowngrade.every((t) => !t.destroyed)).toBe(true);
    pass.encode(makeCtx('low'));
    expect(texturesBeforeDowngrade.every((t) => !t.destroyed)).toBe(true);
    pass.encode(makeCtx('low'));
    expect(texturesBeforeDowngrade.every((t) => t.destroyed)).toBe(true);
    pass.destroy();
    // Standalone AmbientPass.destroy() releases its AmbientResources refcount cleanly (#802).
    expect(res.destroyed).toBe(true);
  });

  it('keeps AmbientResources alive while AmbientPass holds it and reverts to fallback on resize OOM (#802)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, COPY_SRC: 4, STORAGE: 128 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });
    let failOnLabel: string | null = null;
    const createdTextures: { label: string; destroyed: boolean }[] = [];
    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createBindGroup: (desc: { label?: string }) => ({ label: desc.label }),
      createComputePipelineAsync: () => Promise.resolve({}),
      createRenderPipelineAsync: () => Promise.resolve({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: (desc: { label?: string }) => {
        if (failOnLabel && desc.label === failOnLabel) {
          throw new Error(`simulated OOM on ${desc.label}`);
        }
        const t = {
          label: desc.label ?? '',
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        createdTextures.push(t);
        return t;
      },
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(1n, 'ambient-oom', presets.orbital).spec;
    const pass = new AmbientPass();
    await pass.init(device, ring);

    // Simulating a lit pass acquiring & releasing must NOT destroy AmbientResources while AmbientPass is live.
    const litRes = AmbientResources.acquire(device);
    litRes.release();
    expect(litRes.destroyed).toBe(false);

    const fakeView = {} as GPUTextureView;
    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
    });
    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    const makeCtx = (width: number, height: number): FrameContext => ({
      device,
      encoder,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width,
      height,
      quality: 'high',
      ring,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
    });

    pass.encode(makeCtx(128, 128));
    expect(litRes.gtaoStrength).toBe(1);
    expect(litRes.bindGroup).not.toBe(litRes.fallbackBindGroup);

    // Trigger resize OOM on `ambient history 1` after `raw` and `history 0` are allocated:
    // partial allocations must be destroyed synchronously, prior targets deferred until safe/destroy,
    // and AmbientResources must revert to fallbackBindGroup.
    const priorCount = createdTextures.length;
    failOnLabel = 'ambient history 1';
    expect(() => pass.encode(makeCtx(256, 256))).toThrow(/simulated OOM/);
    expect(litRes.gtaoStrength).toBe(0);
    expect(litRes.bindGroup).toBe(litRes.fallbackBindGroup);
    const partialNew = createdTextures.slice(priorCount);
    expect(partialNew.length).toBeGreaterThan(0);
    expect(partialNew.every((t) => t.destroyed)).toBe(true);
    const priorNonFallback = createdTextures
      .slice(0, priorCount)
      .filter((t) => t.label !== 'ambient fallback packed');
    expect(priorNonFallback.every((t) => !t.destroyed)).toBe(true);

    pass.destroy();
    expect(priorNonFallback.every((t) => t.destroyed)).toBe(true);
    expect(litRes.destroyed).toBe(true);
  });

  it('guards temporalVarianceClamp overflow, #ensureTargets fallback/stage OOM VRAM accounting, size-mismatched copy fallback, and undefined setConfig (#969)', async () => {
    // 1. temporalVarianceClamp clamps huge finite AO values instead of overflowing to NaN.
    const clamped = temporalVarianceClamp(0.5, [1e200, 1e200, -1e200, 0.4]);
    expect(Number.isFinite(clamped)).toBe(true);
    expect(clamped).toBeGreaterThanOrEqual(0);
    expect(clamped).toBeLessThanOrEqual(1);

    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, COPY_SRC: 4, STORAGE: 128 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });

    let failFallbackView = false;
    let failStageBuffer = false;
    const createdTextures: { label: string; destroyed: boolean }[] = [];
    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createBindGroup: (desc: { label?: string }) => ({ label: desc.label }),
      createComputePipelineAsync: () => Promise.resolve({}),
      createRenderPipelineAsync: () => Promise.resolve({}),
      createBuffer: (desc: { label?: string }) => {
        if (failStageBuffer && desc.label === 'ambient r8 pack stage') {
          throw new Error('simulated stage buffer OOM');
        }
        return { destroy() {} };
      },
      createTexture: (desc: { label?: string }) => {
        const t = {
          label: desc.label ?? '',
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => {
            if (failFallbackView && desc.label === 'ambient r8unorm fallback') {
              throw new Error('simulated fallback createView OOM');
            }
            return {};
          },
        };
        createdTextures.push(t);
        return t;
      },
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(1n, 'ambient-969', presets.orbital).spec;
    const pass = new AmbientPass();
    await pass.init(device, ring);

    // 2. setConfig ignores explicit undefined values.
    const origRadius = pass.config.radiusM;
    pass.setConfig({ radiusM: undefined });
    expect(pass.config.radiusM).toBe(origRadius);

    let copyCalls = 0;
    let blitCalls = 0;
    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {
          blitCalls++;
        },
        end() {},
      }),
      copyBufferToTexture: () => {
        copyCalls++;
      },
    } as unknown as GPUCommandEncoder;
    const fakeView = {} as GPUTextureView;
    const makeCtx = (width: number, height: number): FrameContext => ({
      device,
      encoder,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width,
      height,
      quality: 'high',
      ring,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
    });

    // 3. Fallback createView() throw destroys fallback texture and keeps vramBytes in sync.
    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
    });
    failFallbackView = true;
    expect(() => pass.encode(makeCtx(128, 128))).toThrow(/simulated fallback createView OOM/);
    const fallbackTex = createdTextures.find((t) => t.label === 'ambient r8unorm fallback');
    expect(fallbackTex?.destroyed).toBe(true);
    expect(pass.ambientView).toBeNull();
    expect(pass.stats.vramBytes).toBeGreaterThan(0);

    // 4. Stage buffer throw keeps vramBytes accurately tracked (no permanent drift on destroy).
    failFallbackView = false;
    failStageBuffer = true;
    expect(() => pass.encode(makeCtx(128, 128))).toThrow(/simulated stage buffer OOM/);
    expect(pass.stats.vramBytes).toBeGreaterThan(0);

    // 5. Undersized externalAmbientTex falls back to fullscreen blit instead of copyBufferToTexture.
    failStageBuffer = false;
    const tinyExternalTex = {
      width: 16,
      height: 16,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    } as unknown as GPUTexture;
    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
      ambientView: fakeView,
      ambientTexture: tinyExternalTex,
    });
    pass.encode(makeCtx(128, 128));
    expect(copyCalls).toBe(0);
    expect(blitCalls).toBe(1);

    pass.destroy();
    expect(pass.stats.vramBytes).toBe(0);
  });

  it('defers target destruction across resize/fallback transitions and closes passes in try/finally (#1240)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, COPY_SRC: 4, STORAGE: 128 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });
    const createdTextures: { label: string; destroyed: boolean }[] = [];
    const createdBuffers: { label: string; destroyed: boolean }[] = [];
    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createBindGroup: () => ({}),
      createComputePipelineAsync: () => Promise.resolve({}),
      createRenderPipelineAsync: () => Promise.resolve({}),
      createBuffer: (desc: { label?: string }) => {
        const b = {
          label: desc.label ?? '',
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
        };
        createdBuffers.push(b);
        return b;
      },
      createTexture: (desc: { label?: string }) => {
        const t = {
          label: desc.label ?? '',
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        createdTextures.push(t);
        return t;
      },
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(3n, 'ambient-retire', presets.orbital).spec;
    const pass = new AmbientPass();
    await pass.init(device, ring);

    let computeEnds = 0;
    let renderEnds = 0;
    let throwOnDispatch = false;
    let throwOnBeginRender = false;
    let throwOnDraw = false;
    let lastBlitDesc: GPURenderPassDescriptor | undefined;
    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {
          if (throwOnDispatch) throw new Error('simulated dispatch failure');
        },
        end() {
          computeEnds++;
        },
      }),
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        lastBlitDesc = desc;
        if (throwOnBeginRender) throw new Error('simulated beginRenderPass failure');
        return {
          setPipeline() {},
          setBindGroup() {},
          draw() {
            if (throwOnDraw) throw new Error('simulated draw failure');
          },
          end() {
            renderEnds++;
          },
        };
      },
    } as unknown as GPUCommandEncoder;
    const fakeView = {} as GPUTextureView;
    const makeCtx = (width: number, height: number): FrameContext => ({
      device,
      encoder,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width,
      height,
      quality: 'high',
      ring,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
    });

    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
    });
    pass.encode(makeCtx(128, 72));
    const initialTargets = createdTextures.filter((t) => t.label !== 'ambient fallback packed');
    expect(initialTargets.length).toBeGreaterThan(0);

    // Resize: prior targets must NOT be destroyed during the resize frame, only 2 frames later.
    pass.encode(makeCtx(96, 54));
    expect(initialTargets.every((t) => !t.destroyed)).toBe(true);
    pass.encode(makeCtx(96, 54));
    expect(initialTargets.every((t) => !t.destroyed)).toBe(true);
    pass.encode(makeCtx(96, 54));
    expect(initialTargets.every((t) => t.destroyed)).toBe(true);

    // Compute and render passes still call end() via try/finally when dispatch/draw throws.
    const prevComputeEnds = computeEnds;
    throwOnDispatch = true;
    expect(() => pass.encode(makeCtx(96, 54))).toThrow(/simulated dispatch failure/);
    expect(computeEnds).toBe(prevComputeEnds + 1);
    throwOnDispatch = false;

    const prevRenderEnds = renderEnds;
    throwOnDraw = true;
    expect(() => pass.encode(makeCtx(96, 54))).toThrow(/simulated draw failure/);
    expect(renderEnds).toBe(prevRenderEnds + 1);
    expect(Array.from(lastBlitDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    throwOnDraw = false;

    // Throwing inside beginRenderPass still clears #blitAttachment.view without calling end() (#1525).
    throwOnBeginRender = true;
    expect(() => pass.encode(makeCtx(96, 54))).toThrow(/simulated beginRenderPass failure/);
    expect(renderEnds).toBe(prevRenderEnds + 1);
    expect(Array.from(lastBlitDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    throwOnBeginRender = false;

    // gtao.wgsl guards zero-length normalizations, pow-free exp2/log2 grading, NaN-safe packing, and dims - 1 (#1525).
    expect(gtaoWgsl).toContain('fn safeNormalize3(');
    expect(gtaoWgsl).not.toContain('normalize(-P)');
    expect(gtaoWgsl).not.toContain('normalize(dirVec - dot(dirVec, V) * V)');
    expect(gtaoWgsl).not.toContain('normalize(cross(orthoDir, V))');
    expect(gtaoWgsl).not.toContain('pow(');
    expect(gtaoWgsl).toContain('exp2(log2(max(rawAo, 1e-6)) * max(cfg.grading.x, 0.01))');
    expect(gtaoWgsl).toContain('select(1.0, clamp(ao, 0.0, 1.0), ao >= 0.0)');
    expect(gtaoWgsl).toContain(
      'select(MAX_PACKED_DEPTH_M, clamp(linZ, 0.0, MAX_PACKED_DEPTH_M), linZ >= 0.0)',
    );
    expect(gtaoWgsl).not.toContain('ao == ao');
    expect(gtaoWgsl).not.toContain('linZ == linZ');
    expect(AMBIENT_BLIT_WGSL).toContain('select(1.0, clamp(packed.x, 0.0, 1.0), packed.x >= 0.0)');
    expect(AMBIENT_BLIT_WGSL).not.toContain('packed.x == packed.x');
    expect(AMBIENT_PACK_R8_WGSL).toContain('select(1.0, clamp(v, 0.0, 1.0), v >= 0.0)');
    expect(AMBIENT_PACK_R8_WGSL).toContain('raw4 >= vec4<f32>(0.0)');
    expect(AMBIENT_PACK_R8_WGSL).not.toContain('v == v');
    expect(AMBIENT_PACK_R8_WGSL).not.toContain('raw4 == raw4');
    expect(GTAO_SHADER_WGSL).not.toContain('pow(');
    expect(GTAO_SHADER_F16_WGSL).not.toContain('pow(');
    expect(GTAO_SHADER_F16_WGSL).toBe(buildGtaoShaderWgsl(true));
    expect(gtaoWgsl).toContain('max(fullSizeI - vec2<i32>(1), vec2<i32>(0))');
    expect(gtaoWgsl).toContain('max(halfSizeI - vec2<i32>(1), vec2<i32>(0))');
    expect(gtaoWgsl).toContain('fn fastAcos(');
    expect(gtaoWgsl).toContain('dotDiffN * dotDiffN <= sinBias2 * dist2');
    expect(gtaoWgsl).toContain('m1 < 8.999');
    expect(gtaoWgsl).toContain('fn evalGtaoTap(');
    expect(gtaoWgsl).toContain('j + 1u < steps');
    expect(gtaoWgsl).toContain('array<bilat_v2, 180>');
    expect(gtaoWgsl).toContain('@workgroup_size(16, 8)');
    expect(gtaoWgsl).toContain('dot(axAo, axW) + dot(diAo, diW)');
    expect(AMBIENT_PACK_R8_WGSL).toContain('pack4x8unorm');
    expect(AMBIENT_PACK_R8_WGSL).toContain('@workgroup_size(16, 4)');
    expect(AMBIENT_PACK_R8_WGSL).toContain('x0 + 3u < p.halfW && dims.x >= i32(p.halfW)');

    // Conditional shader-f16 swaps unit-normal/horizon/bilateral math + tile memory to f16 while keeping depth/world/variance in f32.
    const f32Wgsl = buildGtaoShaderWgsl(false);
    const f16Wgsl = buildGtaoShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias gt_f = f32;');
    expect(f32Wgsl).toContain('alias gt_v2 = vec2<f32>;');
    expect(f32Wgsl).toContain('alias gt_v3 = vec3<f32>;');
    expect(f32Wgsl).toContain('alias gt_v4 = vec4<f32>;');
    expect(f32Wgsl).toContain('alias bilat_v2 = vec2<f32>;');
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias gt_f = f16;');
    expect(f16Wgsl).toContain('alias gt_v2 = vec2<f16>;');
    expect(f16Wgsl).toContain('alias gt_v3 = vec3<f16>;');
    expect(f16Wgsl).toContain('alias gt_v4 = vec4<f16>;');
    expect(f16Wgsl).toContain('alias bilat_v2 = vec2<f16>;');
    expect(f16Wgsl).not.toContain('alias gt_f = f32;');
    expect(f16Wgsl).not.toContain('alias gt_v2 = vec2<f32>;');
    expect(f16Wgsl).not.toContain('alias gt_v3 = vec3<f32>;');
    expect(f16Wgsl).not.toContain('alias gt_v4 = vec4<f32>;');
    expect(f16Wgsl).not.toContain('alias bilat_v2 = vec2<f32>;');
    expect(f16Wgsl).toContain('fn safeNormalize3H(');
    expect(f16Wgsl).toContain('gt_f(1e-4)');

    // Immediate destroy drains both active and pending retired resources cleanly.
    pass.encode(makeCtx(128, 72));
    pass.destroy();
    const allTargets = createdTextures.filter((t) => t.label !== 'ambient fallback packed');
    expect(allTargets.every((t) => t.destroyed)).toBe(true);
    expect(
      createdBuffers.filter((b) => b.label === 'ambient r8 pack stage').every((b) => b.destroyed),
    ).toBe(true);
  });

  it('tracks usingF16, waitForPendingPipelines(), reducedMotion temporal rotation freeze, and safe numeric WebGPU bitflags without globals', async () => {
    vi.unstubAllGlobals();
    const uniformWrites: Uint32Array[] = [];
    let releaseCompute: () => void = () => {};
    let delayed = false;
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: {
        writeBuffer(_buf: GPUBuffer, _off: number, data: ArrayBufferView) {
          if (data.byteLength === 128) {
            uniformWrites.push(
              new Uint32Array(data.buffer.slice(data.byteOffset, data.byteOffset + 128)),
            );
          }
        },
        writeTexture() {},
      },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: () => {
        if (!delayed) {
          delayed = true;
          return new Promise((resolve) => {
            releaseCompute = () => resolve({});
          });
        }
        return Promise.resolve({});
      },
      createRenderPipelineAsync: async () => ({}),
    } as unknown as GPUDevice;

    const pass = new AmbientPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    const testRing = ringSpecFromSeed(1n, 'ambient-test', presets.orbital).spec;
    const initP = pass.init(device, testRing);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const waitP = pass.waitForPendingPipelines();
    releaseCompute();
    await Promise.all([initP, waitP]);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);

    const vpCalls: string[] = [];
    const makeCtx = (): FrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: () => ({
            setViewport(x: number, y: number, w: number, h: number) {
              vpCalls.push(`vp:${x},${y},${w},${h}`);
            },
            setScissorRect(x: number, y: number, w: number, h: number) {
              vpCalls.push(`sc:${x},${y},${w},${h}`);
            },
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 0 },
        ring: testRing,
        timeS: 0,
        quality: 'high',
        width: 128,
        height: 72,
        targets: {
          internalWidth: 128,
          internalHeight: 72,
          outputWidth: 128,
          outputHeight: 72,
          views: {
            normalRoughness: {} as GPUTextureView,
            motion: {} as GPUTextureView,
            ambient: {} as GPUTextureView,
          },
        } as NonNullable<FrameContext['targets']>,
      }) as FrameContext;

    // Under reducedMotion = true, controls.z (temporal R2 rotation index) stays frozen at 0 across frames,
    // and steady-state static frames skip redundant uniform uploads (0 bytes).
    pass.encode(makeCtx());
    expect(pass.lastUploadedBytes).toBe(128);
    pass.encode(makeCtx());
    expect(pass.lastUploadedBytes).toBe(128);
    expect(uniformWrites.length).toBe(2);
    expect(uniformWrites[0]?.[26]).toBe(0);
    expect(uniformWrites[1]?.[26]).toBe(0);
    pass.encode(makeCtx());
    expect(pass.lastUploadedBytes).toBe(0);
    expect(uniformWrites.length).toBe(2);
    expect(vpCalls[0]).toBe('vp:0,0,64,36');
    expect(vpCalls[1]).toBe('sc:0,0,64,36');

    // Disabling reducedMotion resets history and resumes advancing controls.z.
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    expect(pass.stats.historyValid).toBe(false);
    pass.encode(makeCtx());
    pass.encode(makeCtx());
    expect(uniformWrites[2]?.[26]).toBe(0);
    expect(uniformWrites[3]?.[26]).toBe(1);
    expect(pass.lastUploadedBytes).toBe(128);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('falls back cleanly from shader-f16 to f32 when f16 compute compilation rejects', async () => {
    vi.unstubAllGlobals();
    const compiledCodes: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: { writeBuffer() {}, writeTexture() {} },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        compiledCodes.push(desc.code);
        return { code: desc.code };
      },
      createComputePipelineAsync: async (desc: GPUComputePipelineDescriptor) => {
        const mod = desc.compute.module as unknown as { code?: string };
        if (mod.code?.includes('enable f16;')) {
          throw new Error('simulated driver rejection of shader-f16');
        }
        return {};
      },
      createRenderPipelineAsync: async () => ({}),
    } as unknown as GPUDevice;

    const pass = new AmbientPass();
    const testRing = ringSpecFromSeed(1n, 'ambient-f16-fallback', presets.orbital).spec;
    await pass.init(device, testRing);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(compiledCodes.some((c) => c.includes('enable f16;'))).toBe(true);
    expect(compiledCodes.some((c) => c.includes('alias bilat_v2 = vec2<f32>;'))).toBe(true);
    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);
  });

  it('maintains bounded error and NaN-free behavior for binary16 + FTZ GTAO horizon & bilateral math', () => {
    // IEEE binary16 (5-bit exponent, 10-bit mantissa) quantizer with subnormals optionally flushed to 0 (FTZ).
    const f16 = (val: number, ftz = true): number => {
      if (!Number.isFinite(val)) return Number.isNaN(val) ? Number.NaN : Math.sign(val) * 65504;
      if (val === 0) return 0;
      const sign = val < 0 ? -1 : 1;
      const abs = Math.abs(val);
      if (abs >= 65520) return sign * Number.POSITIVE_INFINITY;
      if (abs < 2 ** -14) {
        if (ftz) return 0;
        const step = 2 ** -24;
        return sign * Math.round(abs / step) * step;
      }
      const exp = Math.floor(Math.log2(abs));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(abs * scale) / scale);
    };

    const fastAcos32 = (x: number): number => {
      const a = Math.min(1, Math.max(0, Math.abs(x)));
      const p = ((-0.0187293 * a + 0.074261) * a - 0.2121144) * a + Math.PI * 0.5;
      const r = p * Math.sqrt(Math.max(0, 1 - a));
      return x < 0 ? Math.PI - r : r;
    };
    const fastAcos16 = (xIn: number): number => {
      const x = f16(xIn);
      const a = f16(Math.min(1, Math.max(0, Math.abs(x))));
      const t1 = f16(f16(f16(-0.0187293) * a) + f16(0.074261));
      const t2 = f16(f16(t1 * a) - f16(0.2121144));
      const p = f16(f16(t2 * a) + f16(Math.PI * 0.5));
      const r = f16(p * f16(Math.sqrt(Math.max(0, f16(1 - a)))));
      return x < 0 ? f16(f16(Math.PI) - r) : r;
    };
    const halfArc32 = (h: number, n: number, cosN: number, sinN: number): number =>
      0.25 * (-Math.cos(2 * h - n) + cosN + 2 * h * sinN);
    const halfArc16 = (hIn: number, nIn: number, cosNIn: number, sinNIn: number): number => {
      const h = f16(hIn);
      const n = f16(nIn);
      const cosN = f16(cosNIn);
      const sinN = f16(sinNIn);
      const arg = f16(f16(f16(2) * h) - n);
      return f16(f16(0.25) * f16(f16(f16(-Math.cos(arg)) + cosN) + f16(f16(2) * h * sinN)));
    };

    // 1. Safe normal guard > binary16 subnormal floor (6.1e-5) keeps near-zero / FTZ vectors NaN-free.
    for (const v of [
      [0, 0, 0],
      [1e-4, 0, 0],
      [5e-5, 5e-5, 0],
      [0.3, -0.7, 0.64],
    ] as const) {
      const hv = [f16(v[0]), f16(v[1]), f16(v[2])] as const;
      const len2 = f16(f16(hv[0] * hv[0]) + f16(hv[1] * hv[1]) + f16(hv[2] * hv[2]));
      const out =
        len2 > f16(1e-4) ? hv.map((c) => f16(c / f16(Math.sqrt(len2)))) : ([0, 1, 0] as const);
      for (const c of out) expect(Number.isFinite(c)).toBe(true);
    }

    // 2. Half-arc GTAO visibility matches f32 within <= 4e-3 across sweep of angles and nLimit.
    const nLimit16 = f16(Math.PI * 0.5 - 2e-3);
    expect(nLimit16).toBeLessThan(Math.PI * 0.5);
    let maxArcDiff = 0;
    for (let i = -20; i <= 20; i++) {
      const cosG = i / 20;
      const n32 = Math.max(
        -(Math.PI * 0.5 - 2e-3),
        Math.min(Math.PI * 0.5 - 2e-3, fastAcos32(cosG) - Math.PI * 0.5),
      );
      const n16 = Math.max(
        -nLimit16,
        Math.min(nLimit16, f16(fastAcos16(cosG) - f16(Math.PI * 0.5))),
      );
      const cosN32 = Math.cos(n32);
      const sinN32 = Math.sin(n32);
      const cosN16 = f16(Math.cos(n16));
      const sinN16 = f16(Math.sin(n16));
      for (let k = 0; k <= 8; k++) {
        const h = (k / 8) * (n32 + Math.PI * 0.5);
        const vis32 = Math.max(
          0,
          Math.min(
            1,
            (halfArc32(n32 - Math.PI * 0.5, n32, cosN32, sinN32) +
              halfArc32(h, n32, cosN32, sinN32)) /
              Math.max(1e-3, cosN32 + n32 * sinN32),
          ),
        );
        const vis16 = Math.max(
          0,
          Math.min(
            1,
            f16(
              f16(
                halfArc16(f16(n16 - f16(Math.PI * 0.5)), n16, cosN16, sinN16) +
                  halfArc16(h, n16, cosN16, sinN16),
              ) / Math.max(f16(1e-3), f16(cosN16 + f16(n16 * sinN16))),
            ),
          ),
        );
        maxArcDiff = Math.max(maxArcDiff, Math.abs(vis32 - vis16));
      }
    }
    expect(maxArcDiff).toBeLessThanOrEqual(4e-3);

    // 3. Keeping m1 in f32 preserves the exact m1 < 8.999 clear-sky early-out vs R8 unocclusion.
    const almostClear = 8 + f16(0.996);
    expect(almostClear).toBeLessThan(8.999);
    expect(f16(almostClear)).toBe(9);
  });

  it('builds subgroups + direct-bilateral WGSL variants and falls back cleanly on subgroup rejection', async () => {
    vi.unstubAllGlobals();
    const plain = buildGtaoShaderWgsl(true, true, { subgroups: false, directBilateral: false });
    expect(plain.startsWith('enable f16;\n')).toBe(true);
    expect(plain).not.toContain('enable subgroups;');
    // Both sky/far return AND allClear return must write ambientOut when directR8Storage is on.
    expect(plain.split('textureStore(ambientOut,').length - 1).toBe(3);

    const sgDirect = buildGtaoShaderWgsl(true, true, { subgroups: true, directBilateral: true });
    expect(sgDirect.startsWith('enable subgroups;\nenable f16;\n')).toBe(true);
    expect(sgDirect).toContain('if (subgroupAll(!needsWork))');
    expect(sgDirect).toContain('if (subgroupAll(!isSurface))');
    expect(sgDirect).not.toContain('workgroupBarrier()');
    expect(sgDirect).not.toContain('tileAoZ');
    expect(sgDirect.split('textureStore(ambientOut,').length - 1).toBe(3);

    const compiled: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16', 'subgroups']),
      queue: { writeBuffer() {}, writeTexture() {} },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        compiled.push(desc.code);
        return { code: desc.code };
      },
      createComputePipelineAsync: async (desc: GPUComputePipelineDescriptor) => {
        const mod = desc.compute.module as unknown as { code?: string };
        if (mod.code?.includes('enable subgroups;')) {
          throw new Error('simulated subgroup compile failure');
        }
        return {};
      },
      createRenderPipelineAsync: async () => ({}),
    } as unknown as GPUDevice;

    const pass = new AmbientPass({ directBilateral: true });
    const ring = ringSpecFromSeed(1n, 'ambient-subgroup-fallback', presets.orbital).spec;
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.usesSubgroups).toBe(false);
    expect(compiled.some((c) => c.includes('enable subgroups;'))).toBe(true);
    expect(
      compiled.some((c) => c.includes('enable f16;') && !c.includes('enable subgroups;')),
    ).toBe(true);
    pass.destroy();
  });
});
