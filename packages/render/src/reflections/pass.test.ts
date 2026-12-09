import { GPU_PASS_BUDGETS_MS, PASS_ORDER, RENDER_TARGETS, renderTargetExtent } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import createReflectionsPass, { flag, REFLECTION_AT_WGSL, ReflectionsPass } from './pass.ts';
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
});
