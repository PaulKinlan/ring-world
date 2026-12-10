import {
  emptyViewState,
  GPU_PASS_BUDGETS_MS,
  PASS_ORDER,
  RENDER_TARGETS,
  renderTargetExtent,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import createReflectionsPass, {
  flag,
  REFLECTION_AT_WGSL,
  type ReflectionFrameContext,
  ReflectionsPass,
} from './pass.ts';
import {
  buildProbeUniformData,
  intersectRingArchCpu,
  octWrapUv,
  probeLightChanged,
  ReflectionProbe,
  roughnessToProbeMip,
} from './probe.ts';
import {
  computeHiZMips,
  intersectWaterCylinderCamRel,
  intersectWaterPlaneCamRel,
  roughnessFade,
  SsrEngine,
  screenEdgeFade,
} from './ssr.ts';

describe('ReflectionsPass contract', () => {
  it('registers behind flag "render-reflections" at PASS_ORDER.reflections = 275', () => {
    expect(flag).toBe('render-reflections');
    const pass = createReflectionsPass();
    expect(pass).toBeInstanceOf(ReflectionsPass);
    expect(pass.name).toBe('reflections');
    expect(pass.order).toBe(275);
    expect(pass.order).toBe(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.reflection.format).toBe('rgba16float');
    expect(GPU_PASS_BUDGETS_MS.laptop.sceneCopyAndReflections).toBeGreaterThanOrEqual(0.2);
    expect(GPU_PASS_BUDGETS_MS.hero.sceneCopyAndReflections).toBeGreaterThanOrEqual(0.5);
    expect(renderTargetExtent(1920, 0.5)).toBe(960);
    expect(renderTargetExtent(1081, 0.5)).toBe(541);
    pass.destroy();
  });

  it('exports the reflectionAt(...) WGSL include for the water pass at order 280', () => {
    expect(REFLECTION_AT_WGSL).toContain('fn reflectionAt(');
    expect(REFLECTION_AT_WGSL).toContain('fn sampleReflectionProbe(');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite and unbounded inputs in probe/SSR helpers (#705)', () => {
    const ring = ringSpecFromSeed(1n, 'refl-guard', presets.orbital).spec;
    expect(computeHiZMips(100, 100, Number.POSITIVE_INFINITY).length).toBeLessThanOrEqual(16);
    expect(computeHiZMips(Number.NaN, Number.NaN, Number.NaN).length).toBeGreaterThan(0);
    expect(screenEdgeFade(Number.NaN, 0.5)).toBe(0);
    expect(roughnessFade(Number.NaN)).toBe(0);
    expect(intersectWaterPlaneCamRel([0, 0, -1], Number.NaN)).toBe(-1);
    expect(intersectWaterCylinderCamRel([0, 0, -1], Number.NaN, 0, ring.radiusM)).toBe(-1);
    expect(roughnessToProbeMip(Number.NaN, Number.NaN)).toBe(0);
    expect(octWrapUv(Number.NaN, Number.NaN)).toEqual([0.5, 0.5]);
    expect(intersectRingArchCpu([Number.NaN, 0, 1], 0, 0, ring).kind).toBe('sky');

    const validLight = {
      ring,
      sunDir: [0, 0, 1] as const,
      sunColor: [1, 1, 1] as const,
      skyLight: 1,
      warmth: 0.25,
      archBrightness: 1,
    };
    expect(probeLightChanged(validLight, { ...validLight, skyLight: Number.NaN })).toBe(true);
    expect(probeLightChanged(validLight, { ...validLight, sunDir: [Number.NaN, 0, 1] })).toBe(true);

    const out = new Float32Array(32);
    buildProbeUniformData(
      {
        ...validLight,
        sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
        sunColor: [Number.NaN, 1, 1],
        skyLight: Number.NaN,
        warmth: Number.NaN,
        archBrightness: Number.NaN,
      },
      Number.NaN,
      Number.NaN,
      out,
      Number.NaN,
    );
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
  });

  it('cleans up partial init, invalidates SSR bind group on probeSampler change, and guards post-destroy (#705)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    const textures: Array<{
      label?: string;
      size?: { width?: number; height?: number };
      destroyed: boolean;
      destroy(): void;
      createView(): object;
    }> = [];
    const buffers: Array<{ destroyed: boolean; destroy(): void }> = [];
    let failOnLabel = '';
    let bindGroupCreates = 0;

    const device = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: (desc: { label?: string }) => {
        if (failOnLabel && desc.label === failOnLabel) throw new Error('simulated failure');
        return {};
      },
      createBindGroup: () => {
        bindGroupCreates++;
        return {};
      },
      createTexture: (desc?: { label?: string; size?: { width?: number; height?: number } }) => {
        const t = {
          label: desc?.label,
          size: desc?.size,
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        textures.push(t);
        return t;
      },
      createBuffer: () => {
        const b = {
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
        };
        buffers.push(b);
        return b;
      },
      queue: {
        writeTexture() {},
        writeBuffer() {},
      },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(1n, 'refl-lifecycle', presets.orbital).spec;
    const pass = new ReflectionsPass();
    failOnLabel = 'reflections.hiz.init';
    await expect(pass.init(device, ring)).rejects.toThrow('simulated failure');
    expect(textures.every((t) => t.destroyed)).toBe(true);
    expect(buffers.every((b) => b.destroyed)).toBe(true);
    failOnLabel = '';

    // SsrEngine rebuilds bind group when probeSampler changes, and no-ops after destroy().
    const probe = new ReflectionProbe(device);
    const ssr = new SsrEngine(device);
    const fakeView = {} as GPUTextureView;
    const samplerA = {} as GPUSampler;
    const samplerB = {} as GPUSampler;
    const baseOpts = {
      frameUniforms: {} as GPUBuffer,
      sceneCopyView: fakeView,
      depthView: fakeView,
      waterSurfaceView: fakeView,
      waterDepthView: null,
      normalRoughnessView: null,
      motionView: null,
      probeView: probe.view,
      probeSampler: samplerA,
      sceneWidth: 64,
      sceneHeight: 64,
      quality: 'high' as const,
      waterHeightCamRelM: Number.NaN,
      ringRadiusM: Number.NaN,
      waterRoughness: Number.NaN,
      maxTraceDistM: Number.NaN,
      probeOnly: false,
      temporalAlpha: Number.NaN,
      resetHistory: false,
      frameIndex: Number.NaN,
      enableWetOpaque: false,
    };
    ssr.prepare(baseOpts);
    const wetTex = textures.find((t) => t.label === 'reflections.wetOpaque');
    expect(wetTex?.size).toEqual({ width: 32, height: 32 });
    const afterFirst = bindGroupCreates;
    ssr.prepare(baseOpts);
    expect(bindGroupCreates).toBe(afterFirst);
    ssr.prepare({ ...baseOpts, probeSampler: samplerB });
    expect(bindGroupCreates).toBeGreaterThan(afterFirst);

    probe.destroy();
    ssr.destroy();
    expect(
      probe.prepare(
        {
          ring,
          sunDir: [0, 0, 1],
          sunColor: [1, 1, 1],
          skyLight: 1,
          warmth: 0.2,
          archBrightness: 1,
        },
        0,
        0,
      ),
    ).toBe(false);
    const beforePostDestroy = textures.length;
    ssr.prepare(baseOpts);
    expect(textures.length).toBe(beforePostDestroy);
  });

  it('defers target destruction across resizes (#771) and skips dry wetComposite after 2 dry readbacks', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    const textures: Array<{
      label?: string;
      destroyed: boolean;
      destroy(): void;
      createView(): object;
    }> = [];
    const buffers: Array<{ label?: string; destroyed: boolean; destroy(): void }> = [];
    let wetFlagVal = 0;
    let renderPassesBegun = 0;

    const device = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createRenderPipeline: () => ({}),
      createBindGroup: () => ({}),
      createTexture: (desc: { label?: string }) => {
        const t = {
          ...(desc.label !== undefined ? { label: desc.label } : {}),
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        textures.push(t);
        return t;
      },
      createBuffer: (desc: { label?: string }) => {
        const isStaging = desc.label === 'reflections.wetFlag.staging';
        const b = {
          ...(desc.label !== undefined ? { label: desc.label } : {}),
          destroyed: false,
          mapState: 'unmapped' as 'unmapped' | 'mapped',
          async mapAsync() {
            this.mapState = 'mapped';
          },
          getMappedRange() {
            return new Uint32Array([wetFlagVal]).buffer;
          },
          unmap() {
            this.mapState = 'unmapped';
          },
          destroy() {
            this.destroyed = true;
          },
        };
        if (!isStaging) {
          delete (b as { mapState?: string }).mapState;
        }
        buffers.push(b);
        return b;
      },
      queue: {
        writeTexture() {},
        writeBuffer() {},
        onSubmittedWorkDone: () => Promise.resolve(),
      },
    } as unknown as GPUDevice;

    const fakeEncoder = {
      clearBuffer() {},
      copyBufferToBuffer() {},
      beginRenderPass: () => {
        renderPassesBegun++;
        return {
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    const ssr = new SsrEngine(device);
    const probe = new ReflectionProbe(device);
    const fakeView = {} as GPUTextureView;
    const sampler = {} as GPUSampler;
    const opts = {
      frameUniforms: {} as GPUBuffer,
      sceneCopyView: fakeView,
      depthView: fakeView,
      waterSurfaceView: fakeView,
      waterDepthView: null,
      normalRoughnessView: fakeView,
      motionView: null,
      probeView: probe.view,
      probeSampler: sampler,
      sceneWidth: 127,
      sceneHeight: 97,
      quality: 'high' as const,
      waterHeightCamRelM: 0,
      ringRadiusM: 1e6,
      waterRoughness: 0.02,
      maxTraceDistM: 1000,
      probeOnly: false,
      temporalAlpha: 0.8,
      resetHistory: false,
      frameIndex: 0,
      enableWetOpaque: true,
    };

    ssr.prepare(opts);
    const firstGenHist1 = textures.find((t) => t.label === 'reflections.history1');
    expect(firstGenHist1?.destroyed).toBe(false);

    // Resize: first-generation targets stay alive for the active frame's earlier prepass.
    ssr.prepare({ ...opts, sceneWidth: 96, sceneHeight: 64, frameIndex: 1 });
    expect(ssr.retiredTextureCount).toBe(5);
    expect(firstGenHist1?.destroyed).toBe(false);

    // Next frame drains retired targets after queue submission.
    ssr.prepare({ ...opts, sceneWidth: 96, sceneHeight: 64, frameIndex: 2 });
    expect(ssr.retiredTextureCount).toBe(0);
    expect(firstGenHist1?.destroyed).toBe(true);

    // Dry-scene readback: runs wetComposite while dry streak < 2, then skips.
    for (let f = 0; f < 2; f++) {
      ssr.clearWetFlag(fakeEncoder);
      ssr.readbackWetFlag(fakeEncoder);
      ssr.encodeWetComposite(fakeEncoder, fakeView);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(renderPassesBegun).toBe(2);
    expect(ssr.wetDrySkipped).toBe(true);
    ssr.encodeWetComposite(fakeEncoder, fakeView);
    expect(renderPassesBegun).toBe(2);

    // Transition back to wet immediately restores composite once readback sees wet=1.
    wetFlagVal = 1;
    ssr.readbackWetFlag(fakeEncoder);
    await new Promise((r) => setTimeout(r, 0));
    expect(ssr.wetDrySkipped).toBe(false);
    ssr.encodeWetComposite(fakeEncoder, fakeView);
    expect(renderPassesBegun).toBe(3);

    // Steady dry scenes skip wet flag readback on non-modulo-8 frames and re-poll on modulo-8.
    wetFlagVal = 0;
    for (let f = 0; f < 2; f++) {
      ssr.prepare({ ...opts, sceneWidth: 96, sceneHeight: 64, frameIndex: 0 });
      ssr.clearWetFlag(fakeEncoder);
      ssr.readbackWetFlag(fakeEncoder);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(ssr.wetDrySkipped).toBe(true);
    let readbackCopies = 0;
    const origCopy = fakeEncoder.copyBufferToBuffer;
    fakeEncoder.copyBufferToBuffer = (...a: unknown[]) => {
      if (a[2] !== undefined && a[3] === 0 && a[4] === 4) readbackCopies++;
      origCopy.apply(fakeEncoder, a as never);
    };
    ssr.prepare({ ...opts, sceneWidth: 96, sceneHeight: 64, frameIndex: 3 });
    ssr.readbackWetFlag(fakeEncoder);
    expect(readbackCopies).toBe(0);
    ssr.prepare({ ...opts, sceneWidth: 96, sceneHeight: 64, frameIndex: 8 });
    ssr.readbackWetFlag(fakeEncoder);
    expect(readbackCopies).toBe(1);
    fakeEncoder.copyBufferToBuffer = origCopy;

    probe.destroy();
    ssr.destroy();
    expect(textures.every((t) => t.destroyed)).toBe(true);
    expect(buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('cleans up partial GPU allocations on ReflectionProbe/SsrEngine constructor and resize OOM (#882)', () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });
    try {
      const textures: Array<{ label: string; destroyed: boolean }> = [];
      const buffers: Array<{ label: string; destroyed: boolean }> = [];
      let failOnLabel = '';
      let failComputePipeline = false;

      const device = {
        createSampler: () => ({}),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => {
          if (failComputePipeline) throw new Error('compute pipeline oom');
          return {};
        },
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: { label?: string }) => {
          if (failOnLabel && desc.label === failOnLabel) throw new Error(`oom:${desc.label}`);
          const rec = { label: desc.label ?? '', destroyed: false };
          textures.push(rec);
          return {
            createView: () => ({}),
            destroy: () => {
              rec.destroyed = true;
            },
          };
        },
        createBuffer: (desc: { label?: string }) => {
          if (failOnLabel && desc.label === failOnLabel) throw new Error(`oom:${desc.label}`);
          const rec = { label: desc.label ?? '', destroyed: false };
          buffers.push(rec);
          return {
            destroy: () => {
              rec.destroyed = true;
            },
          };
        },
        queue: {
          writeTexture: () => {},
          writeBuffer: () => {},
        },
      } as unknown as GPUDevice;

      // 1. ReflectionProbe constructor failure destroys texture, dummySkyTex, and all mip uniform buffers.
      failComputePipeline = true;
      expect(() => new ReflectionProbe(device)).toThrow('compute pipeline oom');
      expect(textures.length).toBeGreaterThanOrEqual(2);
      expect(buffers.length).toBeGreaterThanOrEqual(5);
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);

      // 2. SsrEngine constructor OOM mid-buffer-allocation destroys earlier dummy textures & buffers.
      failComputePipeline = false;
      textures.length = 0;
      buffers.length = 0;
      failOnLabel = 'reflections.wetFlag.staging';
      expect(() => new SsrEngine(device)).toThrow('oom:reflections.wetFlag.staging');
      expect(textures.length).toBe(3);
      expect(buffers.length).toBe(3);
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);

      // 3. SsrEngine.#ensureTargets resize OOM destroys partial replacement targets and keeps live ones.
      failOnLabel = '';
      textures.length = 0;
      buffers.length = 0;
      const ssr = new SsrEngine(device);
      const fakeView = {} as GPUTextureView;
      const opts = {
        frameUniforms: {} as GPUBuffer,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        waterDepthView: null,
        normalRoughnessView: fakeView,
        motionView: null,
        probeView: fakeView,
        probeSampler: {} as GPUSampler,
        sceneWidth: 128,
        sceneHeight: 96,
        quality: 'high' as const,
        waterHeightCamRelM: 0,
        ringRadiusM: 1e6,
        waterRoughness: 0.02,
        maxTraceDistM: 1000,
        probeOnly: false,
        temporalAlpha: 0.8,
        resetHistory: false,
        frameIndex: 0,
        enableWetOpaque: true,
      };
      ssr.prepare(opts);
      const liveCountTex = textures.length;
      const liveCountBuf = buffers.length;

      failOnLabel = 'reflections.wetOpaque';
      expect(() => ssr.prepare({ ...opts, sceneWidth: 256, sceneHeight: 192 })).toThrow(
        'oom:reflections.wetOpaque',
      );
      // Partial resize allocations were all destroyed; original live targets remain intact.
      expect(textures.slice(liveCountTex).every((t) => t.destroyed)).toBe(true);
      expect(buffers.slice(liveCountBuf).every((b) => b.destroyed)).toBe(true);
      expect(textures.slice(0, liveCountTex).every((t) => !t.destroyed)).toBe(true);
      expect(ssr.retiredTextureCount).toBe(0);

      ssr.destroy();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses instanced drawIndirect over wetTiles when available and cleans up all tile/indirect buffers', () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      VERTEX: 0x20,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 0x100,
    });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });
    try {
      const buffers: Array<{ label: string; destroyed: boolean }> = [];
      const textures: Array<{ label: string; destroyed: boolean }> = [];
      const device = {
        createSampler: () => ({}),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: { label?: string }) => {
          const rec = { label: desc.label ?? '', destroyed: false };
          textures.push(rec);
          return {
            createView: () => ({}),
            destroy: () => {
              rec.destroyed = true;
            },
          };
        },
        createBuffer: (desc: { label?: string }) => {
          const rec = { label: desc.label ?? '', destroyed: false };
          buffers.push(rec);
          return {
            label: rec.label,
            destroy: () => {
              rec.destroyed = true;
            },
          };
        },
        queue: { writeTexture: () => {}, writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const ssr = new SsrEngine(device);
      const fakeView = {} as GPUTextureView;
      ssr.prepare({
        frameUniforms: {} as GPUBuffer,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        waterDepthView: null,
        normalRoughnessView: fakeView,
        motionView: null,
        probeView: fakeView,
        probeSampler: {} as GPUSampler,
        sceneWidth: 64,
        sceneHeight: 64,
        quality: 'high',
        waterHeightCamRelM: 0,
        ringRadiusM: 1e6,
        waterRoughness: 0.02,
        maxTraceDistM: 1000,
        probeOnly: false,
        temporalAlpha: 0.8,
        resetHistory: false,
        frameIndex: 0,
        enableWetOpaque: true,
      });

      const drawIndirectCalls: Array<{ label: string; offset: number }> = [];
      const setVertexCalls: Array<{ slot: number; label: string }> = [];
      const enc = {
        clearBuffer() {},
        copyBufferToBuffer() {},
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer(slot: number, buf: { label?: string }) {
            setVertexCalls.push({ slot, label: buf.label ?? '' });
          },
          drawIndirect(buf: { label?: string }, offset: number) {
            drawIndirectCalls.push({ label: buf.label ?? '', offset });
          },
          end() {},
        }),
      } as unknown as GPUCommandEncoder;

      ssr.encodeWetComposite(enc, fakeView, 'rgba16float');
      expect(setVertexCalls).toEqual([{ slot: 0, label: 'reflections.wetTiles' }]);
      expect(drawIndirectCalls).toEqual([{ label: 'reflections.indirect', offset: 96 }]);

      ssr.destroy();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('drives reflection probe from live @arcward/light (day/night/sunVisible) and skips redundant dry-frame copy/SSR (#1258)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });
    try {
      const ring = ringSpecFromSeed(7n, 'refl-live-light', presets.orbital).spec;

      // 1. Probe uniform packing & dirty tracking for sunVisible.
      const baseLight = {
        ring,
        sunDir: [0, 0, 1] as const,
        sunColor: [1, 1, 1] as const,
        skyLight: 1,
        warmth: 0.2,
        archBrightness: 1,
      };
      const packedDefault = new Float32Array(32);
      buildProbeUniformData(baseLight, 0, 2, packedDefault, 0, false);
      expect(packedDefault[29]).toBe(1);
      const packedNight = new Float32Array(32);
      buildProbeUniformData({ ...baseLight, sunVisible: 0 }, 0, 2, packedNight, 0, false);
      expect(packedNight[29]).toBe(0);
      expect(probeLightChanged(baseLight, { ...baseLight, sunVisible: 1 })).toBe(false);
      expect(probeLightChanged(baseLight, { ...baseLight, sunVisible: 0 })).toBe(true);
      expect(probeLightChanged(baseLight, { ...baseLight, sunVisible: Number.NaN })).toBe(true);

      // 2. ReflectionsPass.encode evaluates live @arcward/light when ctx overrides are omitted.
      let lastProbeU0: Float32Array | null = null;
      const device = {
        createSampler: () => ({}),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: { label?: string; size?: { width?: number; height?: number } }) => ({
          label: desc.label ?? '',
          width: desc.size?.width ?? 64,
          height: desc.size?.height ?? 64,
          createView: () => ({}),
          destroy: () => {},
        }),
        createBuffer: (desc: { label?: string }) => ({
          label: desc.label ?? '',
          destroy: () => {},
        }),
        queue: {
          writeTexture: () => {},
          writeBuffer: (
            buf: { label?: string },
            _offset: number,
            data: ArrayBufferLike | ArrayBufferView,
            byteOffset?: number,
            byteLength?: number,
          ) => {
            if (buf.label === 'reflections.probe.u0') {
              if (ArrayBuffer.isView(data)) {
                lastProbeU0 = new Float32Array(
                  data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
                );
              } else {
                const start = byteOffset ?? 0;
                const end = byteLength !== undefined ? start + byteLength : data.byteLength;
                lastProbeU0 = new Float32Array(data.slice(start, end));
              }
            }
          },
        },
      } as unknown as GPUDevice;

      const pass = new ReflectionsPass();
      await pass.init(device, ring);

      let computePasses = 0;
      let texCopies = 0;
      const makeEncoder = () =>
        ({
          clearBuffer: () => {},
          copyBufferToBuffer: () => {},
          copyTextureToTexture: () => {
            texCopies++;
          },
          beginComputePass: () => {
            computePasses++;
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              dispatchWorkgroups: () => {},
              dispatchWorkgroupsIndirect: () => {},
              end: () => {},
            };
          },
          beginRenderPass: () => ({
            setPipeline: () => {},
            setBindGroup: () => {},
            setVertexBuffer: () => {},
            draw: () => {},
            drawIndirect: () => {},
            end: () => {},
          }),
        }) as unknown as GPUCommandEncoder;

      const fakeView = {} as GPUTextureView;
      const fakeTargetTex = { width: 64, height: 64 } as GPUTexture;
      const prepassStub = {
        name: 'prepass',
        order: PASS_ORDER.prepass,
        stats: { opaqueDrawers: 2, waterDrawers: 1 },
        init: async () => {},
        setRing: () => {},
        encode: () => {},
        destroy: () => {},
      };
      const makeCtx = (timeS: number, quality: 'high' | 'low'): ReflectionFrameContext =>
        ({
          encoder: makeEncoder(),
          frameUniforms: {} as GPUBuffer,
          colorView: fakeView,
          depthView: fakeView,
          width: 128,
          height: 128,
          quality,
          ring,
          timeS,
          origin: { ts0: 0, s: 0, u: 0, h: 10 },
          view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1, timeS },
          prepassRan: true,
          passes: [prepassStub],
          targets: {
            internalWidth: 128,
            internalHeight: 128,
            outputWidth: 128,
            outputHeight: 128,
            views: {
              sceneCopy: fakeView,
              waterSurface: fakeView,
              normalRoughness: fakeView,
              motion: fakeView,
            },
            textures: { reflection: fakeTargetTex },
          },
        }) as unknown as ReflectionFrameContext;

      const noonS = timeForDayFraction(ring, 0, 0.5);
      const nightS = timeForDayFraction(ring, 0, 0.0);

      // Frame 1: Noon with waterDrawers = 1 -> probe gets bright skyLight & sunVisible > 0.5, copy runs.
      pass.encode(makeCtx(noonS, 'high'));
      expect(pass.probeRebuildCount).toBe(1);
      expect(texCopies).toBe(1);
      expect(lastProbeU0).not.toBeNull();
      const noonSkyLight = lastProbeU0?.[6] ?? 0;
      const noonSunVis = lastProbeU0?.[29] ?? 0;
      expect(noonSkyLight).toBeGreaterThan(0.5);
      expect(noonSunVis).toBeGreaterThan(0.5);

      // Frame 2: Midnight -> live light updates probe with dark skyLight & sunVisible === 0 (triggers rebuild).
      pass.encode(makeCtx(nightS, 'high'));
      expect(pass.probeRebuildCount).toBe(2);
      const nightSkyLight = lastProbeU0?.[6] ?? 1;
      const nightSunVis = lastProbeU0?.[29] ?? 1;
      expect(nightSkyLight).toBeLessThan(noonSkyLight * 0.25);
      expect(nightSunVis).toBe(0);

      // Frame 3: Explicit overrides still take precedence over live @arcward/light.
      pass.encode({ ...makeCtx(nightS, 'high'), skyLight: 0.9, sunVisible: 0.75, warmth: 0.6 });
      expect(pass.probeRebuildCount).toBe(3);
      expect(lastProbeU0?.[6]).toBeCloseTo(0.9, 5);
      expect(lastProbeU0?.[7]).toBeCloseTo(0.6, 5);
      expect(lastProbeU0?.[29]).toBeCloseTo(0.75, 5);

      // Frame 4: Dry high-quality frame (waterDrawers = 0) skips redundant copyTextureToTexture.
      prepassStub.stats.waterDrawers = 0;
      const copiesBeforeDryHigh = texCopies;
      pass.encode(makeCtx(noonS, 'high'));
      expect(texCopies).toBe(copiesBeforeDryHigh);

      // Frame 5 & 6: Dry low-quality frame (waterDrawers = 0, ssrOpaque = false) skips SSR & copy completely
      // once the probe is clean (0 compute passes on steady dry frame).
      pass.encode(makeCtx(noonS, 'low')); // probe already clean at noonS -> 0 compute passes!
      const computeBeforeSteadyDryLow = computePasses;
      const copiesBeforeSteadyDryLow = texCopies;
      pass.encode(makeCtx(noonS, 'low'));
      expect(computePasses).toBe(computeBeforeSteadyDryLow);
      expect(texCopies).toBe(copiesBeforeSteadyDryLow);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closes compute/render passes in finally, clears copy/attachment refs, guards copy extents, and resolves wetComposite pipe before beginRenderPass (#1477)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    try {
      let failRenderPipe = false;
      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => {
          if (failRenderPipe) throw new Error('injected render pipeline failure');
          return {};
        },
        createBindGroup: () => ({}),
        createTexture: (desc?: { size?: { width?: number; height?: number } }) => ({
          width: desc?.size?.width ?? 64,
          height: desc?.size?.height ?? 64,
          destroy() {},
          createView: () => ({}),
        }),
        createBuffer: () => ({ destroy() {} }),
        queue: { writeTexture() {}, writeBuffer() {} },
      } as unknown as GPUDevice;

      const ring = ringSpecFromSeed(7n, 'refl-finally', presets.orbital).spec;
      const pass = new ReflectionsPass();
      await pass.init(device, ring);
      const fakeView = { id: 'view' } as unknown as GPUTextureView;
      const fakeBuf = {} as GPUBuffer;

      // 1) Dry early-exit probe compute pass still closes in finally when dispatch throws.
      let probeComputeEnds = 0;
      const probeThrowEncoder = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('probe dispatch failure');
          },
          end() {
            probeComputeEnds++;
          },
        }),
      } as unknown as GPUCommandEncoder;

      expect(() =>
        pass.encodeReflections({
          encoder: probeThrowEncoder,
          frameUniforms: fakeBuf,
          sceneCopyView: fakeView,
          depthView: fakeView,
          waterSurfaceView: fakeView,
          colorViewForWetAdd: null,
          copyToReflectionTexture: null,
          sceneWidth: 64,
          sceneHeight: 64,
          quality: 'low',
          camUM: 0,
          camHM: 10,
          waterHeightCamRelM: -10,
          sunDir: [0, 0, 1],
          skyLight: 1,
          warmth: 0.2,
          hasWaterSurface: false,
          frameIndex: 0,
        }),
      ).toThrow('probe dispatch failure');
      expect(probeComputeEnds).toBe(1);

      // 2) Main classifyPass & computePass close in finally when dispatch throws.
      let classifyEnds = 0;
      const classifyThrowEncoder = {
        clearBuffer() {},
        copyBufferToBuffer() {},
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('classify dispatch failure');
          },
          end() {
            classifyEnds++;
          },
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encodeReflections({
          encoder: classifyThrowEncoder,
          frameUniforms: fakeBuf,
          sceneCopyView: fakeView,
          depthView: fakeView,
          waterSurfaceView: fakeView,
          colorViewForWetAdd: null,
          copyToReflectionTexture: null,
          sceneWidth: 64,
          sceneHeight: 64,
          quality: 'high',
          camUM: 0,
          camHM: 10,
          waterHeightCamRelM: -10,
          sunDir: [0, 0, 1],
          skyLight: 1,
          warmth: 0.2,
          hasWaterSurface: true,
          frameIndex: 1,
        }),
      ).toThrow('classify dispatch failure');
      expect(classifyEnds).toBe(1);

      let computeEnds = 0;
      const computeThrowEncoder = {
        clearBuffer() {},
        copyBufferToBuffer() {},
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          dispatchWorkgroupsIndirect() {
            throw new Error('ssr indirect failure');
          },
          end() {
            computeEnds++;
          },
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encodeReflections({
          encoder: computeThrowEncoder,
          frameUniforms: fakeBuf,
          sceneCopyView: fakeView,
          depthView: fakeView,
          waterSurfaceView: fakeView,
          colorViewForWetAdd: null,
          copyToReflectionTexture: null,
          sceneWidth: 64,
          sceneHeight: 64,
          quality: 'high',
          camUM: 0,
          camHM: 10,
          waterHeightCamRelM: -10,
          sunDir: [0, 0, 1],
          skyLight: 1,
          warmth: 0.2,
          hasWaterSurface: true,
          frameIndex: 2,
        }),
      ).toThrow('ssr indirect failure');
      expect(computeEnds).toBe(2); // classifyPass + computePass both ended!

      // 3) copyTextureToTexture skips zero/NaN extents and clears #copySrc/#copyDst refs in finally.
      let capturedCopySrc: GPUTexelCopyTextureInfo | null = null;
      let capturedCopyDst: GPUTexelCopyTextureInfo | null = null;
      let copyCalls = 0;
      const makeCopyEncoder = (throwOnCopy: boolean): GPUCommandEncoder =>
        ({
          clearBuffer() {},
          copyBufferToBuffer() {},
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            dispatchWorkgroupsIndirect() {},
            end() {},
          }),
          copyTextureToTexture(src: GPUTexelCopyTextureInfo, dst: GPUTexelCopyTextureInfo) {
            copyCalls++;
            capturedCopySrc = src;
            capturedCopyDst = dst;
            if (throwOnCopy) throw new Error('injected copy failure');
          },
        }) as unknown as GPUCommandEncoder;

      // Zero-width target must skip copyTextureToTexture.
      pass.encodeReflections({
        encoder: makeCopyEncoder(false),
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        colorViewForWetAdd: null,
        copyToReflectionTexture: { width: 0, height: 32 } as unknown as GPUTexture,
        sceneWidth: 64,
        sceneHeight: 64,
        quality: 'high',
        camUM: 0,
        camHM: 10,
        waterHeightCamRelM: -10,
        sunDir: [0, 0, 1],
        skyLight: 1,
        warmth: 0.2,
        hasWaterSurface: true,
        frameIndex: 3,
      });
      expect(copyCalls).toBe(0);

      // Valid copy clears #copySrc.texture / #copyDst.texture in finally (even on throw).
      expect(() =>
        pass.encodeReflections({
          encoder: makeCopyEncoder(true),
          frameUniforms: fakeBuf,
          sceneCopyView: fakeView,
          depthView: fakeView,
          waterSurfaceView: fakeView,
          colorViewForWetAdd: null,
          copyToReflectionTexture: { width: 32, height: 32 } as unknown as GPUTexture,
          sceneWidth: 64,
          sceneHeight: 64,
          quality: 'high',
          camUM: 0,
          camHM: 10,
          waterHeightCamRelM: -10,
          sunDir: [0, 0, 1],
          skyLight: 1,
          warmth: 0.2,
          hasWaterSurface: true,
          frameIndex: 4,
        }),
      ).toThrow('injected copy failure');
      expect(copyCalls).toBe(1);
      const assertCopyCleared = (
        src: GPUTexelCopyTextureInfo | null,
        dst: GPUTexelCopyTextureInfo | null,
      ): void => {
        if (!src || !dst) throw new Error('expected copyTextureToTexture descriptors');
        expect(src.texture).toBeUndefined();
        expect(dst.texture).toBeUndefined();
      };
      assertCopyCleared(capturedCopySrc, capturedCopyDst);

      // 4) SsrEngine.encodeWetComposite creates pipeline BEFORE beginRenderPass and clears view in finally.
      const ssr = new SsrEngine(device);
      const probe = new ReflectionProbe(device);
      ssr.prepare({
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        waterDepthView: null,
        normalRoughnessView: fakeView,
        motionView: null,
        probeView: probe.view,
        probeSampler: probe.sampler,
        sceneWidth: 64,
        sceneHeight: 64,
        quality: 'high',
        waterHeightCamRelM: -10,
        ringRadiusM: ring.radiusM,
        waterRoughness: 0.02,
        maxTraceDistM: 250,
        probeOnly: false,
        temporalAlpha: 0.1,
        resetHistory: false,
        frameIndex: 0,
        enableWetOpaque: true,
      });

      let renderBegins = 0;
      let renderEnds = 0;
      let capturedCompDesc: GPURenderPassDescriptor | null = null;
      const assertCompViewCleared = (desc: GPURenderPassDescriptor | null): void => {
        if (!desc) throw new Error('expected wetComposite descriptor');
        expect(Array.from(desc.colorAttachments)[0]?.view).toBeUndefined();
      };

      // Pipeline creation failure happens BEFORE beginRenderPass -> 0 render passes opened!
      failRenderPipe = true;
      expect(() =>
        ssr.encodeWetComposite(
          {
            beginRenderPass: () => {
              renderBegins++;
              return {} as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          fakeView,
        ),
      ).toThrow('injected render pipeline failure');
      expect(renderBegins).toBe(0);
      failRenderPipe = false;

      // Draw throw still ends render pass and clears #compAttachment.view.
      expect(() =>
        ssr.encodeWetComposite(
          {
            beginRenderPass: (desc: GPURenderPassDescriptor) => {
              renderBegins++;
              capturedCompDesc = desc;
              expect(Array.from(desc.colorAttachments)[0]?.view).toBe(fakeView);
              return {
                setPipeline() {},
                setBindGroup() {},
                setVertexBuffer() {},
                drawIndirect() {
                  throw new Error('wet composite draw failure');
                },
                end() {
                  renderEnds++;
                },
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          fakeView,
        ),
      ).toThrow('wet composite draw failure');
      expect(renderBegins).toBe(1);
      expect(renderEnds).toBe(1);
      assertCompViewCleared(capturedCompDesc);

      // Normal exit clears #compAttachment.view too.
      ssr.encodeWetComposite(
        {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            renderBegins++;
            capturedCompDesc = desc;
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              drawIndirect() {},
              end() {
                renderEnds++;
              },
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        fakeView,
      );
      expect(renderBegins).toBe(2);
      expect(renderEnds).toBe(2);
      assertCompViewCleared(capturedCompDesc);

      probe.destroy();
      ssr.destroy();
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips dry-frame classify/SSR passes on steady high-quality dry scenes and polls wet-only every 8th frame (#736)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    try {
      const pipelinesRun: string[] = [];
      const pipeToLabel = new Map<object, string>();
      const dryWetStaging = {
        mapState: 'unmapped',
        mapAsync: () => Promise.resolve(),
        getMappedRange: () => new Uint32Array([0]).buffer,
        unmap() {},
        destroy() {},
      };
      let lastSsrParams: Float32Array | null = null;
      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: (desc: { label?: string }) => {
          const p = {};
          if (desc.label) pipeToLabel.set(p, desc.label);
          return p;
        },
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc?: { size?: { width?: number; height?: number } }) => ({
          width: desc?.size?.width ?? 64,
          height: desc?.size?.height ?? 64,
          destroy() {},
          createView: () => ({}),
        }),
        createBuffer: (desc?: { label?: string }) =>
          desc?.label === 'reflections.wetFlag.staging' ? dryWetStaging : { destroy() {} },
        queue: {
          writeTexture() {},
          writeBuffer(
            _buf: unknown,
            _off: number,
            data: ArrayBuffer | ArrayBufferView,
            byteOff = 0,
            byteLen = 0,
          ) {
            if (byteLen === 128 && data instanceof ArrayBuffer) {
              lastSsrParams = new Float32Array(data.slice(byteOff, byteOff + 128));
            }
          },
          onSubmittedWorkDone: () => Promise.resolve(),
        },
      } as unknown as GPUDevice;

      const ring = ringSpecFromSeed(9n, 'refl-dry-high', presets.great).spec;
      const pass = new ReflectionsPass();
      await pass.init(device, ring);
      const fakeView = {} as GPUTextureView;
      const fakeBuf = {} as GPUBuffer;
      let computePasses = 0;
      let renderPasses = 0;
      const makeEnc = (): GPUCommandEncoder =>
        ({
          clearBuffer() {},
          copyBufferToBuffer() {},
          beginComputePass: () => {
            computePasses++;
            return {
              setPipeline(p: object) {
                pipelinesRun.push(pipeToLabel.get(p) ?? 'unknown');
              },
              setBindGroup() {},
              dispatchWorkgroups() {},
              dispatchWorkgroupsIndirect() {},
              end() {},
            };
          },
          beginRenderPass: () => {
            renderPasses++;
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              drawIndirect() {},
              end() {},
            };
          },
        }) as unknown as GPUCommandEncoder;

      const baseDry = {
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        waterDepthView: fakeView,
        normalRoughnessView: fakeView,
        motionView: fakeView,
        colorViewForWetAdd: fakeView,
        sceneWidth: 2560,
        sceneHeight: 1440,
        quality: 'high' as const,
        camUM: 0,
        camHM: 10,
        waterHeightCamRelM: -10,
        sunDir: [0, 0, 1] as const,
        skyLight: 1,
        warmth: 0.2,
        hasWaterSurface: false,
      };

      // Frames 0..1 drain wetDryStreak < 2 and clean initial water state.
      for (let f = 0; f < 2; f++) {
        pass.encodeReflections({ ...baseDry, encoder: makeEnc(), frameIndex: f });
        await new Promise((r) => setTimeout(r, 0));
      }
      // Steady dry non-poll frames (3..7) must run 0 compute & 0 render passes.
      const cpBefore = computePasses;
      const rpBefore = renderPasses;
      for (let f = 3; f <= 7; f++) {
        pass.encodeReflections({ ...baseDry, encoder: makeEnc(), frameIndex: f });
      }
      expect(computePasses).toBe(cpBefore);
      expect(renderPasses).toBe(rpBefore);

      // Frame 8 ((f & 7) === 0) polls wet-only classify (`tile.w === 2`) and skips water pipelines!
      pipelinesRun.length = 0;
      pass.encodeReflections({ ...baseDry, encoder: makeEnc(), frameIndex: 8 });
      expect(lastSsrParams?.[27]).toBe(2);
      expect(pipelinesRun).not.toContain('reflections.clearWater');
      expect(pipelinesRun).not.toContain('reflections.waterChecker');
      expect(pipelinesRun).toContain('reflections.clearWet');
      expect(pipelinesRun).toContain('reflections.wetOpaque');

      // Re-entering water immediately runs full water classify + checker SSR (`tile.w <= 1`).
      pipelinesRun.length = 0;
      pass.encodeReflections({
        ...baseDry,
        hasWaterSurface: true,
        encoder: makeEnc(),
        frameIndex: 9,
      });
      expect(lastSsrParams?.[27]).not.toBe(2);
      expect(pipelinesRun).toContain('reflections.waterChecker');

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('compiles shader-f16 SSR when supported and specializes csWaterSsr/csWetOpaqueSsr via async pipelines without stalling frame 1 (#736)', async () => {
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      COPY_DST: 0x08,
      INDIRECT: 0x100,
      MAP_READ: 0x01,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
      COPY_DST: 0x02,
    });
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 0x04, VERTEX: 0x01, FRAGMENT: 0x02 });
    try {
      const ssrShaderCodes: string[] = [];
      const asyncSpecCalls: Array<{
        entryPoint: string;
        constants?: Record<string, number>;
      }> = [];
      const syncPipeToken = (label: string) => ({ label });
      const asyncPipeToken = (entryPoint: string, constants?: Record<string, number>) => ({
        label: `async:${entryPoint}:${constants?.SSR_USE_SPEC ?? 0}`,
      });
      const usedPipes: string[] = [];

      const device = {
        features: new Set(['shader-f16']),
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createBindGroup: () => ({}),
        createShaderModule: (desc: { label?: string; code: string }) => {
          if (desc.label === 'reflections.ssr') ssrShaderCodes.push(desc.code);
          return {};
        },
        createComputePipeline: (desc: { label?: string }) => syncPipeToken(desc.label ?? ''),
        createComputePipelineAsync: async (desc: {
          label?: string;
          compute: { entryPoint: string; constants?: Record<string, number> };
        }) => {
          asyncSpecCalls.push({
            entryPoint: desc.compute.entryPoint,
            constants: desc.compute.constants,
          });
          return asyncPipeToken(desc.compute.entryPoint, desc.compute.constants);
        },
        createRenderPipeline: () => ({}),
        createTexture: (desc?: { size?: { width?: number; height?: number } }) => ({
          width: desc?.size?.width ?? 64,
          height: desc?.size?.height ?? 64,
          destroy() {},
          createView: () => ({}),
        }),
        createBuffer: () => ({ destroy() {} }),
        queue: {
          writeTexture() {},
          writeBuffer() {},
          onSubmittedWorkDone: () => Promise.resolve(),
        },
      } as unknown as GPUDevice;

      const engine = new SsrEngine(device);
      expect(ssrShaderCodes).toHaveLength(1);
      expect(ssrShaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);

      const fakeView = {} as GPUTextureView;
      const fakeBuf = {} as GPUBuffer;
      const makeEnc = (): GPUCommandEncoder =>
        ({
          clearBuffer() {},
          copyBufferToBuffer() {},
          beginComputePass: () => ({
            setPipeline(p: { label?: string }) {
              usedPipes.push(p.label ?? '');
            },
            setBindGroup() {},
            dispatchWorkgroups() {},
            dispatchWorkgroupsIndirect() {},
            end() {},
          }),
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            drawIndirect() {},
            end() {},
          }),
        }) as unknown as GPUCommandEncoder;

      const prepOpts = {
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        waterDepthView: null,
        normalRoughnessView: fakeView,
        motionView: null,
        probeView: fakeView,
        probeSampler: {} as GPUSampler,
        sceneWidth: 1280,
        sceneHeight: 720,
        quality: 'high' as const,
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        maxTraceDistM: 5000,
        ringRadiusM: 1e8,
        waterRoughness: 0.02,
        temporalAlpha: 0,
        probeOnly: false,
        enableWetOpaque: true,
        frameIndex: 1,
        resetHistory: false,
        hasWaterSurface: true,
      };

      // Frame 1 runs immediately on prebuilt baseline pipelines and starts async spec compilation.
      engine.prepare(prepOpts);
      const pass1 = makeEnc().beginComputePass();
      engine.encodeIntoPass(pass1);
      expect(usedPipes).toContain('reflections.water');
      expect(usedPipes).toContain('reflections.wetOpaque');

      // Flush microtasks so async specialized pipelines resolve.
      await Promise.resolve();
      await Promise.resolve();

      expect(asyncSpecCalls).toEqual([
        {
          entryPoint: 'csWaterSsr',
          constants: {
            SSR_SAME_RES: 1,
            SSR_USE_SPEC: 1,
            SSR_HIZ_ENABLED: 1,
            SSR_TEMPORAL: 0,
            SSR_USE_WATER_DEPTH: 0,
            SSR_PROBE_ONLY: 0,
          },
        },
        {
          entryPoint: 'csWetOpaqueSsr',
          constants: {
            SSR_USE_SPEC: 1,
            SSR_HIZ_ENABLED: 1,
            SSR_TEMPORAL: 0,
            SSR_USE_WATER_DEPTH: 0,
            SSR_PROBE_ONLY: 0,
          },
        },
      ]);

      // Frame 2 picks up both cached async specialized pipelines with zero further compiles.
      usedPipes.length = 0;
      engine.prepare({ ...prepOpts, frameIndex: 2 });
      const pass2 = makeEnc().beginComputePass();
      engine.encodeIntoPass(pass2);
      expect(usedPipes).toContain('async:csWaterSsr:1');
      expect(usedPipes).toContain('async:csWetOpaqueSsr:1');
      expect(asyncSpecCalls).toHaveLength(2);

      // Frame 3: temporal quarter/checker water SSR also enables quarter Hi-Z (SSR_HIZ_ENABLED: 1)
      // because 8-wide parallel hizMip1 prefetch beats 4-wide depthTex even including csHiZQuarter.
      usedPipes.length = 0;
      engine.prepare({
        ...prepOpts,
        sceneWidth: 2560,
        sceneHeight: 1440,
        motionView: fakeView,
        temporalAlpha: 0.82,
        frameIndex: 3,
      });
      const pass3 = makeEnc().beginComputePass();
      engine.encodeIntoPass(pass3);
      expect(usedPipes).toContain('reflections.hiz.init');
      expect(usedPipes).toContain('reflections.waterChecker');
      await Promise.resolve();
      await Promise.resolve();
      expect(asyncSpecCalls).toContainEqual({
        entryPoint: 'csWaterSsrChecker',
        constants: {
          SSR_SAME_RES: 1,
          SSR_SPEC_HIZ: 1,
          SSR_HIZ_ENABLED: 1,
          SSR_SPEC_WATER_DEPTH: 1,
          SSR_USE_WATER_DEPTH: 0,
        },
      });

      // Probe-only disables Hi-Z even on large temporal frames.
      usedPipes.length = 0;
      engine.prepare({
        ...prepOpts,
        sceneWidth: 2560,
        sceneHeight: 1440,
        motionView: fakeView,
        temporalAlpha: 0.82,
        probeOnly: true,
        frameIndex: 4,
      });
      const pass4 = makeEnc().beginComputePass();
      engine.encodeIntoPass(pass4);
      expect(usedPipes).not.toContain('reflections.hiz.init');

      engine.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards pre-writeBuffer encoder/target readiness in encode and encodeReflections without consuming pending probe bakes', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    try {
      let writeBufferCalls = 0;
      let computePasses = 0;
      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc?: { size?: { width?: number; height?: number } }) => ({
          width: desc?.size?.width ?? 64,
          height: desc?.size?.height ?? 64,
          destroy() {},
          createView: () => ({}),
        }),
        createBuffer: () => ({ destroy() {} }),
        queue: {
          writeTexture() {},
          writeBuffer() {
            writeBufferCalls++;
          },
        },
      } as unknown as GPUDevice;

      const ring = ringSpecFromSeed(11n, 'refl-pre-write-guard', presets.orbital).spec;
      const pass = new ReflectionsPass();
      const fakeView = {} as GPUTextureView;
      const fakeBuf = {} as GPUBuffer;
      const validEncoder = {
        clearBuffer() {},
        copyTextureToTexture() {},
        beginComputePass: () => {
          computePasses++;
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          };
        },
      } as unknown as GPUCommandEncoder;

      const validTargets = {
        internalWidth: 128,
        internalHeight: 128,
        outputWidth: 128,
        outputHeight: 128,
        views: { sceneCopy: fakeView, waterSurface: fakeView },
      };
      const validCtx: ReflectionFrameContext = {
        device,
        encoder: validEncoder,
        frameUniforms: fakeBuf,
        colorView: fakeView,
        depthView: fakeView,
        width: 128,
        height: 128,
        quality: 'high',
        ring,
        timeS: 100,
        origin: { absS: 0, u: 0, h: 10 },
        view: emptyViewState(),
        targets: validTargets,
      };

      // Uninitialized encode() & encodeReflections() do nothing.
      pass.encode(validCtx);
      pass.encodeReflections({
        encoder: validEncoder,
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        sceneWidth: 128,
        sceneHeight: 128,
        quality: 'high',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir: [0, 0, 1],
        skyLight: 1,
        warmth: 0.2,
        frameIndex: 0,
      });
      expect(writeBufferCalls).toBe(0);
      expect(computePasses).toBe(0);

      await pass.init(device, ring);

      // Invalid encode() contexts return before writeBuffer / beginComputePass.
      pass.encode({ ...validCtx, encoder: {} as GPUCommandEncoder });
      pass.encode({ ...validCtx, frameUniforms: undefined as unknown as GPUBuffer });
      pass.encode({ ...validCtx, depthView: undefined as unknown as GPUTextureView });
      pass.encode({
        ...validCtx,
        targets: { ...validTargets, internalWidth: 0 },
      });
      expect(writeBufferCalls).toBe(0);
      expect(computePasses).toBe(0);
      expect(pass.probeRebuildCount).toBe(0);

      // Invalid encodeReflections() non-dry opts also return before probe.prepare writeBuffer.
      pass.encodeReflections({
        encoder: {} as GPUCommandEncoder,
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        sceneWidth: 128,
        sceneHeight: 128,
        quality: 'high',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir: [0, 0, 1],
        skyLight: 1,
        warmth: 0.2,
        frameIndex: 0,
      });
      pass.encodeReflections({
        encoder: validEncoder,
        frameUniforms: undefined as unknown as GPUBuffer,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        sceneWidth: 128,
        sceneHeight: 128,
        quality: 'high',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir: [0, 0, 1],
        skyLight: 1,
        warmth: 0.2,
        frameIndex: 0,
      });
      expect(writeBufferCalls).toBe(0);
      expect(computePasses).toBe(0);
      expect(pass.probeRebuildCount).toBe(0);

      // First valid dry-frame encodeReflections() still bakes the pending probe cleanly.
      pass.encodeReflections({
        encoder: validEncoder,
        frameUniforms: fakeBuf,
        sceneCopyView: fakeView,
        depthView: fakeView,
        waterSurfaceView: fakeView,
        sceneWidth: 128,
        sceneHeight: 128,
        quality: 'low',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir: [0, 0, 1],
        skyLight: 1,
        warmth: 0.2,
        hasWaterSurface: false,
        frameIndex: 0,
      });
      expect(pass.probeRebuildCount).toBe(1);
      expect(computePasses).toBe(1);
      expect(writeBufferCalls).toBeGreaterThan(0);

      pass.destroy();
      pass.destroy();
      const writesAfterDestroy = writeBufferCalls;
      pass.encode(validCtx);
      expect(writeBufferCalls).toBe(writesAfterDestroy);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs ReflectionsPass with zero global WebGPU enums, freezes frameIndex under reducedMotion, deduplicates steady-state uploads, and falls back from shader-f16 to f32', async () => {
    vi.unstubAllGlobals();
    const ring = ringSpecFromSeed(1n, 'reflections-zero-stub', presets.orbital).spec;
    const makeDevice = (hasF16: boolean, failF16Compile: boolean) => {
      let ssrParamWrites = 0;
      let resolveParamWrites = 0;
      const lastSsrFrameIdx: number[] = [];
      const device = {
        features: new Set<string>(hasF16 ? ['shader-f16'] : []),
        createSampler: () => ({}),
        createShaderModule: (desc: GPUShaderModuleDescriptor) => ({
          label: desc.label,
          code: desc.code,
        }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: (desc: GPUComputePipelineDescriptor) => {
          const mod = desc.compute.module as unknown as { code?: string };
          if (failF16Compile && mod.code?.includes('enable f16;')) {
            throw new Error('simulated driver rejection of shader-f16');
          }
          return { label: desc.label };
        },
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: GPUTextureDescriptor) => {
          const sz = desc.size as GPUExtent3DDict;
          return {
            label: desc.label ?? '',
            width: sz.width,
            height: sz.height ?? 1,
            createView: () => ({}),
            destroy: () => {},
          };
        },
        createBuffer: (desc: GPUBufferDescriptor) => ({
          label: desc.label ?? '',
          destroy: () => {},
        }),
        queue: {
          writeTexture: () => {},
          writeBuffer: (
            buf: { label?: string },
            _offset: number,
            data: ArrayBufferLike | ArrayBufferView,
            byteOffset?: number,
            byteLength?: number,
          ) => {
            if (buf.label === 'reflections.ssr.params') {
              ssrParamWrites++;
              const f32 = ArrayBuffer.isView(data)
                ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
                : new Float32Array(data, byteOffset ?? 0, (byteLength ?? data.byteLength) / 4);
              lastSsrFrameIdx.push(f32[19] ?? -1);
            } else if (buf.label === 'reflections.resolve.params') {
              resolveParamWrites++;
            }
          },
        },
      } as unknown as GPUDevice;
      return {
        device,
        get ssrParamWrites() {
          return ssrParamWrites;
        },
        get resolveParamWrites() {
          return resolveParamWrites;
        },
        lastSsrFrameIdx,
      };
    };

    // 1. Working shader-f16 + zero global WebGPU stubs + reducedMotion 0-byte steady-state dedup.
    const ok = makeDevice(true, false);
    const pass = new ReflectionsPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    await pass.init(ok.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    const enc = {
      clearBuffer: () => {},
      copyBufferToBuffer: () => {},
      copyTextureToTexture: () => {},
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        dispatchWorkgroupsIndirect: () => {},
        end: () => {},
      }),
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        draw: () => {},
        drawIndirect: () => {},
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    const fakeView = {} as GPUTextureView;
    const fakeBuf = {} as GPUBuffer;
    const ctx = {
      device: ok.device,
      encoder: enc,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: fakeBuf,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 2 },
      ring,
      timeS: 0,
      quality: 'high' as const,
      width: 128,
      height: 128,
      sunDir: [0, 0, 1] as const,
      skyLight: 1,
      warmth: 0.2,
      sunVisible: 1,
      targets: {
        internalWidth: 128,
        internalHeight: 128,
        outputWidth: 128,
        outputHeight: 128,
        views: {
          sceneCopy: fakeView,
          waterSurface: fakeView,
          motion: fakeView,
        },
      },
    } as unknown as ReflectionFrameContext;

    // Frame 0 (historyValid=false) & Frame 1 (historyValid=true) write params with frameIdx frozen at 0.
    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBe(160);
    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBe(160);
    expect(ok.lastSsrFrameIdx).toEqual([0, 0]);
    // Frame 2 is bit-identical under reducedMotion -> 0 bytes uploaded!
    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(ok.ssrParamWrites).toBe(2);
    expect(ok.resolveParamWrites).toBe(2);

    // Disabling reducedMotion resets history and resumes advancing frameIndex.
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.encode(ctx);
    expect(pass.lastUploadedBytes).toBe(160);
    expect(ok.lastSsrFrameIdx[2]).toBe(3);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);

    // 2. Failing shader-f16 compile falls back cleanly to f32 without throwing.
    const fb = makeDevice(true, true);
    const fbPass = new ReflectionsPass();
    await fbPass.init(fb.device, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.destroy();
  });

  it('binds half-res waterSurface/waterDepth from PrepassPass context and sets tile.z bit 1 within exact 160-byte uniforms (#4722)', async () => {
    const writes: Array<{ label: string; bytes: Float32Array }> = [];
    const boundWaterViews: unknown[] = [];
    const device = {
      features: { has: () => false },
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createRenderPipeline: () => ({}),
      createBindGroup: (desc: GPUBindGroupDescriptor) => {
        if (desc.label === 'reflections.classify.bg') {
          const entries = Array.from(desc.entries);
          boundWaterViews.push(entries.find((e) => e.binding === 1)?.resource);
        }
        return {};
      },
      createTexture: (desc: GPUTextureDescriptor) => {
        const sz = desc.size as GPUExtent3DDict;
        return {
          width: sz.width,
          height: sz.height ?? 1,
          createView: () => ({}),
          destroy: () => {},
        };
      },
      createBuffer: (desc: GPUBufferDescriptor) => ({
        label: desc.label ?? '',
        destroy: () => {},
      }),
      queue: {
        writeTexture: () => {},
        writeBuffer: (
          buf: { label?: string },
          _off: number,
          data: ArrayBufferLike | ArrayBufferView,
          byteOff = 0,
          byteLen = 0,
        ) => {
          const arr = ArrayBuffer.isView(data)
            ? new Float32Array(
                data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
              )
            : new Float32Array(data.slice(byteOff, byteOff + byteLen));
          writes.push({ label: buf.label ?? '', bytes: arr });
        },
      },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(11n, 'refl-half-water', presets.great).spec;
    const pass = new ReflectionsPass();
    await pass.init(device, ring);
    const enc = {
      clearBuffer: () => {},
      copyBufferToBuffer: () => {},
      copyTextureToTexture: () => {},
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        dispatchWorkgroupsIndirect: () => {},
        end: () => {},
      }),
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        draw: () => {},
        drawIndirect: () => {},
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    const fullWs = { tag: 'fullWs' } as unknown as GPUTextureView;
    const halfWs = { tag: 'halfWs' } as unknown as GPUTextureView;
    const halfWd = { tag: 'halfWd' } as unknown as GPUTextureView;
    const fakeView = { tag: 'fake' } as unknown as GPUTextureView;
    const baseCtx = {
      encoder: enc,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 2 },
      ring,
      timeS: 0,
      quality: 'high' as const,
      width: 2429,
      height: 1518,
      sunDir: [0, 0, 1] as const,
      skyLight: 1,
      warmth: 0.2,
      sunVisible: 1,
      targets: {
        internalWidth: 2429,
        internalHeight: 1518,
        outputWidth: 2880,
        outputHeight: 1800,
        views: {
          sceneCopy: fakeView,
          waterSurface: fullWs,
          waterDepth: fakeView,
          motion: fakeView,
        },
      },
    };

    // Frame 0: half-res prepass active (1215x759) -> tile.z === 3 (quarter=1 | half=2), rp.quarterTrace === 3.
    pass.encode({
      ...baseCtx,
      waterPrepassHalfRes: true,
      waterSurfaceView: halfWs,
      waterDepthView: halfWd,
      waterSurfaceWidth: 1215,
      waterSurfaceHeight: 759,
    } as unknown as ReflectionFrameContext);
    expect(pass.lastUploadedBytes).toBe(160);
    expect(boundWaterViews.at(-1)).toBe(halfWs);
    const ssr0 = writes.filter((w) => w.label === 'reflections.ssr.params').at(-1)?.bytes;
    const res0 = writes.filter((w) => w.label === 'reflections.resolve.params').at(-1)?.bytes;
    expect(ssr0?.[26]).toBe(3);
    expect(res0?.[3]).toBe(3);

    // Frame 1: falling back to full-res reverts cleanly to targets.views.waterSurface and tile.z === 1.
    pass.encode({
      ...baseCtx,
      waterPrepassHalfRes: false,
    } as unknown as ReflectionFrameContext);
    expect(boundWaterViews.at(-1)).toBe(fullWs);
    const ssr1 = writes.filter((w) => w.label === 'reflections.ssr.params').at(-1)?.bytes;
    const res1 = writes.filter((w) => w.label === 'reflections.resolve.params').at(-1)?.bytes;
    expect(ssr1?.[26]).toBe(1);
    expect(res1?.[3]).toBe(1);
    pass.destroy();
  });
});
