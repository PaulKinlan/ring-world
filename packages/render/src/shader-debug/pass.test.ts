import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { NEAR_M } from '../frame/camera.ts';
import {
  evalDepthColor,
  evalDepthHeatmap,
  SHADER_DEBUG_ORDER,
  SHADER_DEBUG_WGSL,
  type ShaderDebugMode,
  ShaderDebugPass,
  shaderDebugModeIndex,
} from './pass.ts';
import {
  clampProbeCoord,
  decodeProbeReadback,
  SHADER_DEBUG_PROBE_WGSL,
  ShaderDebugProbeSampler,
} from './probe.ts';

describe('shader-debug pure math', () => {
  it('places all modes strictly after debug-grid (790) and before resolve/post (800/850)', () => {
    const modes: readonly ShaderDebugMode[] = ['split', 'depth', 'normals', 'distance'];
    expect(SHADER_DEBUG_ORDER).toBe(PASS_ORDER.resolve - 5);
    for (const mode of modes) {
      const pass = new ShaderDebugPass({ mode });
      expect(pass.order).toBeGreaterThan(790);
      expect(pass.order).toBeLessThan(PASS_ORDER.resolve);
      expect(pass.order).toBeLessThan(PASS_ORDER.post);
    }
  });

  it('maps modes to stable shader uniform indices', () => {
    expect(shaderDebugModeIndex('split')).toBe(0);
    expect(shaderDebugModeIndex('depth')).toBe(1);
    expect(shaderDebugModeIndex('normals')).toBe(2);
    expect(shaderDebugModeIndex('distance')).toBe(3);
  });

  it('returns distinct sky indigo at depth = 0 and smooth near-to-far heatmap ramp', () => {
    const sky = evalDepthColor(0);
    expect(sky).toEqual([0.02, 0.025, 0.06]);

    const near = evalDepthColor(NEAR_M / 0.2);
    const mid = evalDepthColor(NEAR_M / 50);
    const far = evalDepthColor(NEAR_M / 50_000);
    // Near is warm yellow-gold (high R), far is cool deep blue (high B relative to R).
    expect(near[0]).toBeGreaterThan(0.7);
    expect(mid[1]).toBeGreaterThan(0.5);
    expect(far[2]).toBeGreaterThan(far[0]);

    // Clamping outside [0, 1] stays bounded.
    expect(evalDepthHeatmap(-5)).toEqual(evalDepthHeatmap(0));
    expect(evalDepthHeatmap(5)).toEqual(evalDepthHeatmap(1));
  });

  it('clamps probe coordinates and decodes sky, surface, and degenerate readbacks', () => {
    expect(clampProbeCoord(-0.5)).toBe(0);
    expect(clampProbeCoord(2)).toBe(1);
    expect(clampProbeCoord(Number.NaN)).toBe(0.5);

    const sky = decodeProbeReadback(0.25, 0.1, new Float32Array(8));
    expect(sky).toEqual({
      normX: 0.25,
      normY: 0.1,
      depth: 0,
      distanceM: Number.POSITIVE_INFINITY,
      worldPos: null,
      normal: null,
    });

    const hit = decodeProbeReadback(0.5, 0.75, new Float32Array([12, -3, -4, 0.004, 0, 0, 1, 1]));
    expect(hit.depth).toBeCloseTo(0.004, 6);
    expect(hit.distanceM).toBeCloseTo(13, 5);
    expect(hit.worldPos).toEqual([12, -3, -4]);
    expect(hit.normal).toEqual([0, 0, 1]);

    const degen = decodeProbeReadback(0.5, 0.5, new Float32Array([3, 4, 0, 0.01, 0, 0, 1, 0]));
    expect(degen.worldPos).toEqual([3, 4, 0]);
    expect(degen.normal).toBeNull();

    // Non-finite heatmap/depth/probe readbacks stay strictly finite/safe.
    expect(evalDepthHeatmap(Number.NaN)).toEqual(evalDepthHeatmap(0));
    expect(evalDepthColor(Number.NaN)).toEqual([0.02, 0.025, 0.06]);
    expect(evalDepthColor(Number.POSITIVE_INFINITY)).toEqual([0.02, 0.025, 0.06]);
    expect(evalDepthColor(0.01, Number.NaN, Number.NaN)).toEqual([0.02, 0.025, 0.06]);

    const infDepth = decodeProbeReadback(
      0.5,
      0.5,
      new Float32Array([1, 2, 3, Number.POSITIVE_INFINITY, 0, 0, 1, 1]),
    );
    expect(infDepth.worldPos).toBeNull();
    expect(infDepth.distanceM).toBe(Number.POSITIVE_INFINITY);

    const nanNormal = decodeProbeReadback(
      0.5,
      0.5,
      new Float32Array([3, 4, 0, 0.01, Number.NaN, 0, 1, 1]),
    );
    expect(nanNormal.worldPos).toEqual([3, 4, 0]);
    expect(nanNormal.normal).toBeNull();
  });

  it('prevents mid-init destroy leaks, destroys old paramsBuffer on re-init, and revives probe after destroy', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      MAP_READ: 0x01,
    };
    try {
      let resolvePipeline!: (p: GPURenderPipeline) => void;
      const createdBuffers: Array<{ label: string; destroyed: boolean }> = [];
      const mockDevice = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((res) => {
            resolvePipeline = res;
          }),
        createBuffer: (desc: { label?: string }) => {
          const rec = { label: desc.label ?? 'buf', destroyed: false };
          createdBuffers.push(rec);
          return {
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const pass = new ShaderDebugPass({ splitX: Number.NaN, maxLogRange: Number.NaN });
      pass.setSplitX(Number.NaN);
      const initPromise = pass.init(mockDevice, {} as RingSpec);
      pass.destroy();
      resolvePipeline({} as GPURenderPipeline);
      await initPromise;
      // Destroyed mid-init: must not allocate or leak paramsBuffer.
      expect(createdBuffers).toHaveLength(0);

      // Re-init after destroy revives the pass & probe, and a second init destroys the first buffer.
      const syncDevice = {
        ...mockDevice,
        createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
      } as unknown as GPUDevice;
      await pass.init(syncDevice, {} as RingSpec);
      expect(createdBuffers).toHaveLength(1);
      expect(createdBuffers[0]?.destroyed).toBe(false);
      // Probe request should stay pending (not immediately resolved to null as if still destroyed).
      const probeP = pass.requestProbe(0.5, 0.5);
      await pass.init(syncDevice, {} as RingSpec);
      expect(await probeP).toBeNull();
      expect(createdBuffers).toHaveLength(2);
      expect(createdBuffers[0]?.destroyed).toBe(true);
      expect(createdBuffers[1]?.destroyed).toBe(false);
      pass.destroy();
      expect(createdBuffers[1]?.destroyed).toBe(true);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('guards ShaderDebugProbeSampler against stale generation readbacks clobbering active reads and unmaps stale mapped buffers', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevMap = globalThis.GPUMapMode;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { COMPUTE: 4 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      MAP_READ: 0x01,
    };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      let resolveMap1!: () => void;
      let unmapped1 = 0;
      const readBuf1 = {
        mapState: 'unmapped' as 'unmapped' | 'mapped',
        mapAsync: () =>
          new Promise<void>((res) => {
            resolveMap1 = () => {
              readBuf1.mapState = 'mapped';
              res();
            };
          }),
        getMappedRange: () => new Float32Array(8).buffer,
        unmap() {
          readBuf1.mapState = 'unmapped';
          unmapped1 += 1;
        },
        destroy() {},
      };
      const makeDevice = (readBuf: unknown) =>
        ({
          createBindGroupLayout: () => ({}),
          createShaderModule: () => ({}),
          createPipelineLayout: () => ({}),
          createComputePipeline: () => ({}),
          createBindGroup: () => ({}),
          createBuffer: (desc: { label?: string }) =>
            desc.label === 'shader-debug probe read' ? readBuf : { destroy() {} },
          queue: {
            writeBuffer() {},
            onSubmittedWorkDone: () => Promise.resolve(),
          },
        }) as unknown as GPUDevice;
      const mockEncoder = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      } as unknown as GPUCommandEncoder;

      const sampler = new ShaderDebugProbeSampler();
      const dev1 = makeDevice(readBuf1);
      const p1 = sampler.request(0.25, 0.25);
      sampler.encode(dev1, mockEncoder, {} as GPUBuffer, {} as GPUTextureView);
      await Promise.resolve();
      await Promise.resolve();

      // Reset sampler (e.g. device recovery) and start generation 2 while gen 1's mapAsync is still pending.
      sampler.reset();
      const readBuf2 = {
        mapState: 'unmapped' as 'unmapped' | 'mapped',
        mapAsync: () => new Promise<void>(() => {}),
        getMappedRange: () => new Float32Array(8).buffer,
        unmap() {
          readBuf2.mapState = 'unmapped';
        },
        destroy() {},
      };
      const dev2 = makeDevice(readBuf2);
      const p2 = sampler.request(0.5, 0.5);
      sampler.encode(dev2, mockEncoder, {} as GPUBuffer, {} as GPUTextureView);
      const p3 = sampler.request(0.75, 0.75); // queued behind active gen 2 read

      // Now gen 1's mapAsync resolves late: it must unmap readBuf1, resolve p1 to null,
      // and NOT clear #reading for gen 2 (so hasPending stays false!).
      resolveMap1();
      expect(await p1).toBeNull();
      await new Promise((r) => setTimeout(r, 0));
      expect(unmapped1).toBe(1);
      expect(sampler.hasPending).toBe(false);

      sampler.destroy();
      expect(await p2).toBeNull();
      expect(await p3).toBeNull();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('cleans up partial GPU resources on OOM in ShaderDebugPass.init and ShaderDebugProbeSampler (#896)', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevMap = globalThis.GPUMapMode;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      MAP_READ: 0x01,
    };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      // 1. ShaderDebugPass.init() rolls back half-initialized state when params buffer throws.
      const failingPassDevice = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
        createBuffer: () => {
          throw new Error('OOM on shader-debug params');
        },
        createBindGroup: () => {
          throw new Error('must not be called after failed init');
        },
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const pass = new ShaderDebugPass();
      await expect(pass.init(failingPassDevice, {} as RingSpec)).rejects.toThrow(
        'OOM on shader-debug params',
      );
      // encode() stays a clean no-op after failed init.
      let renderPasses = 0;
      pass.encode({
        encoder: {
          beginRenderPass() {
            renderPasses++;
            return {} as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
      } as unknown as Parameters<ShaderDebugPass['encode']>[0]);
      expect(renderPasses).toBe(0);
      pass.destroy();

      // 2. ShaderDebugProbeSampler destroys partial buffers on OOM, resolves pending to null,
      //    clears #device so a subsequent probe retries cleanly and succeeds!
      const created: Array<{ label: string; destroyed: boolean }> = [];
      let failThirdBuffer = true;
      let createCount = 0;
      const readData = new Float32Array([3, 4, 0, 0.05, 0, 0, 1, 1]);
      const mockDevice = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createBuffer: (desc: { label?: string }) => {
          createCount++;
          if (failThirdBuffer && createCount === 3) {
            throw new Error('OOM on probe read buffer');
          }
          const rec = { label: desc.label ?? 'buf', destroyed: false };
          created.push(rec);
          return {
            mapState: 'unmapped' as 'unmapped' | 'mapped',
            mapAsync() {
              this.mapState = 'mapped';
              return Promise.resolve();
            },
            getMappedRange: () => readData.buffer,
            unmap() {
              this.mapState = 'unmapped';
            },
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        queue: {
          writeBuffer() {},
          onSubmittedWorkDone: () => Promise.resolve(),
        },
      } as unknown as GPUDevice;
      const mockEncoder = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      } as unknown as GPUCommandEncoder;

      const sampler = new ShaderDebugProbeSampler();
      const failedProbe = sampler.request(0.5, 0.5);
      sampler.encode(mockDevice, mockEncoder, {} as GPUBuffer, {} as GPUTextureView);
      expect(await failedProbe).toBeNull();
      expect(created).toHaveLength(2);
      expect(created.every((b) => b.destroyed)).toBe(true);
      expect(sampler.hasPending).toBe(false);

      // Recovery on the exact same device instance: #device was cleared, so next encode re-inits.
      failThirdBuffer = false;
      const recoveredProbe = sampler.request(0.25, 0.75);
      sampler.encode(mockDevice, mockEncoder, {} as GPUBuffer, {} as GPUTextureView);
      const result = await recoveredProbe;
      expect(result).not.toBeNull();
      expect(result?.distanceM).toBeCloseTo(5, 5);
      expect(result?.worldPos).toEqual([3, 4, 0]);
      sampler.destroy();
      expect(created.every((b) => b.destroyed)).toBe(true);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('guards invalid ShaderDebugPass modes and recovers when probe encode throws synchronously (#966)', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevMap = globalThis.GPUMapMode;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      MAP_READ: 0x01,
    };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
    try {
      const bogusPass = new ShaderDebugPass({ mode: 'bogus' as unknown as ShaderDebugMode });
      expect(bogusPass.mode).toBe('split');
      expect(Number.isFinite(bogusPass.order)).toBe(true);
      expect(bogusPass.order).toBe(SHADER_DEBUG_ORDER);
      bogusPass.setMode('invalid' as unknown as ShaderDebugMode);
      expect(bogusPass.mode).toBe('split');
      expect(shaderDebugModeIndex('bogus' as unknown as ShaderDebugMode)).toBe(0);

      let throwWrite = true;
      const readData = new Float32Array([3, 4, 0, 0.05, 0, 0, 1, 1]);
      const mockDevice = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createBuffer: () => ({
          mapState: 'unmapped' as 'unmapped' | 'mapped',
          mapAsync() {
            this.mapState = 'mapped';
            return Promise.resolve();
          },
          getMappedRange: () => readData.buffer,
          unmap() {
            this.mapState = 'unmapped';
          },
          destroy() {},
        }),
        queue: {
          writeBuffer() {
            if (throwWrite) throw new Error('device lost during writeBuffer');
          },
          onSubmittedWorkDone: () => Promise.resolve(),
        },
      } as unknown as GPUDevice;
      const mockEncoder = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      } as unknown as GPUCommandEncoder;

      const sampler = new ShaderDebugProbeSampler();
      const p1 = sampler.request(0.5, 0.5);
      // Must not wedge #reading or leave p1 unresolved when writeBuffer throws synchronously.
      expect(() =>
        sampler.encode(mockDevice, mockEncoder, {} as GPUBuffer, {} as GPUTextureView),
      ).not.toThrow();
      expect(await p1).toBeNull();

      // Next probe after recovery must still encode and resolve cleanly.
      throwWrite = false;
      const p2 = sampler.request(0.25, 0.25);
      expect(sampler.hasPending).toBe(true);
      sampler.encode(mockDevice, mockEncoder, {} as GPUBuffer, {} as GPUTextureView);
      const res = await p2;
      expect(res).not.toBeNull();
      expect(res?.distanceM).toBeCloseTo(5, 5);
      sampler.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });

  it('derives internal dimensions from textureDimensions(depthTex, 0) instead of frame.viewport and cleans up passes in try/finally (#1256)', async () => {
    // Strip comments and check shader bodies after FRAME_UNIFORMS_WGSL so TAA dynamic resolution
    // (`internalSize < viewport`) never regresses back to output `frame.viewport`.
    const stripComments = (src: string) => src.replace(/\/\/[^\n]*/g, '');
    const debugBody = stripComments(SHADER_DEBUG_WGSL);
    const probeBody = stripComments(SHADER_DEBUG_PROBE_WGSL);
    expect(debugBody).toContain('textureDimensions(depthTex, 0)');
    expect(probeBody).toContain('textureDimensions(depthTex, 0)');
    expect(debugBody).not.toContain('frame.viewport');
    expect(probeBody).not.toContain('frame.viewport');

    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
      MAP_READ: 0x01,
    };
    try {
      const mockDevice = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        queue: { writeBuffer() {}, onSubmittedWorkDone: () => Promise.resolve() },
      } as unknown as GPUDevice;

      const pass = new ShaderDebugPass({ mode: 'split' });
      await pass.init(mockDevice, {} as RingSpec);

      let passEnded = 0;
      let capturedDesc: GPURenderPassDescriptor | null = null;
      const throwingEncoder = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {
              throw new Error('simulated draw failure');
            },
            end() {
              passEnded++;
            },
          };
        },
      } as unknown as GPUCommandEncoder;

      expect(() =>
        pass.encode({
          encoder: throwingEncoder,
          colorView: { label: 'transient-color' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
        } as unknown as Parameters<ShaderDebugPass['encode']>[0]),
      ).toThrow('simulated draw failure');

      // Render pass ended cleanly in finally and released transient colorView reference.
      expect(passEnded).toBe(1);
      const attachments = Array.from(
        (capturedDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [],
      );
      expect(attachments[0]?.view).toBeUndefined();
      pass.destroy();

      // Compute probe also closes its compute pass via try/finally when dispatch throws.
      const sampler = new ShaderDebugProbeSampler();
      let computeEnded = 0;
      const throwingComputeEnc = {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              throw new Error('simulated dispatch failure');
            },
            end() {
              computeEnded++;
            },
          };
        },
        copyBufferToBuffer() {},
      } as unknown as GPUCommandEncoder;
      const p = sampler.request(0.75, 0.75);
      sampler.encode(mockDevice, throwingComputeEnc, {} as GPUBuffer, {} as GPUTextureView);
      expect(computeEnded).toBe(1);
      expect(await p).toBeNull();
      sampler.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('clears #color.view when beginRenderPass throws, falls back to sync createRenderPipeline, and guards WGSL (#1625)', async () => {
    const prevStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = {
      VERTEX: 1,
      FRAGMENT: 2,
      COMPUTE: 4,
    };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 64,
      COPY_DST: 8,
    };
    try {
      let syncCreated = 0;
      const syncDevice = {
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => {
          syncCreated++;
          return {};
        },
        createBindGroup: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const pass = new ShaderDebugPass({ mode: 'depth' });
      await pass.init(syncDevice, {} as RingSpec);
      expect(syncCreated).toBe(1);

      let capturedDesc: GPURenderPassDescriptor | null = null;
      const throwingBeginEnc = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          throw new Error('simulated beginRenderPass failure');
        },
      } as unknown as GPUCommandEncoder;

      expect(() =>
        pass.encode({
          encoder: throwingBeginEnc,
          colorView: { label: 'transient-color' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
        } as unknown as Parameters<ShaderDebugPass['encode']>[0]),
      ).toThrow('simulated beginRenderPass failure');

      const attachments = Array.from(
        (capturedDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [],
      );
      expect(attachments[0]?.view).toBeUndefined();

      expect(SHADER_DEBUG_WGSL).toContain('abs(u.w) > 1e-12');
      expect(SHADER_DEBUG_WGSL).toContain('dims.x <= 0 || dims.y <= 0');
      expect(SHADER_DEBUG_WGSL).toContain('nearM / max(depth, 1e-30)');
      expect(SHADER_DEBUG_WGSL).toContain('let nearM = max(dbg.config.z, 1e-4);');
      expect(SHADER_DEBUG_PROBE_WGSL).toContain('abs(u.w) > 1e-12');
      expect(SHADER_DEBUG_PROBE_WGSL).toContain('dims.x <= 0 || dims.y <= 0');

      // Throwing pass.end() still clears #color.view, and throwing destroy() is isolated.
      let endThrowDesc: GPURenderPassDescriptor | null = null;
      expect(() =>
        pass.encode({
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              endThrowDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {
                  throw new Error('simulated shader-debug end throw');
                },
              };
            },
          } as unknown as GPUCommandEncoder,
          colorView: { label: 'end-throw-color' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
        } as unknown as Parameters<ShaderDebugPass['encode']>[0]),
      ).toThrow('simulated shader-debug end throw');
      expect(
        Array.from((endThrowDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [])[0]
          ?.view,
      ).toBeUndefined();

      // decodeProbeReadback guards nullish data and clamps normX/normY.
      const safeNullProbe = decodeProbeReadback(Number.NaN, 5, null as unknown as Float32Array);
      expect(safeNullProbe.normX).toBe(0.5);
      expect(safeNullProbe.normY).toBe(1);
      expect(safeNullProbe.worldPos).toBeNull();

      // Synchronous onSubmittedWorkDone() throw resolves probe to null without wedging #reading,
      // and #releaseGpuResources isolates per-buffer destroy throws.
      const prevMap = globalThis.GPUMapMode;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
      try {
        let destroyedBufs = 0;
        const syncThrowDevice = {
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createShaderModule: () => ({}),
          createComputePipeline: () => ({}),
          createBindGroup: () => ({}),
          createBuffer: () => ({
            mapState: 'unmapped',
            destroy() {
              destroyedBufs++;
              throw new Error('lost device');
            },
          }),
          queue: {
            writeBuffer() {},
            onSubmittedWorkDone() {
              throw new Error('sync workDone throw');
            },
          },
        } as unknown as GPUDevice;
        const enc = {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          copyBufferToBuffer() {},
        } as unknown as GPUCommandEncoder;
        const sampler = new ShaderDebugProbeSampler();
        const p = sampler.request(0.5, 0.5);
        sampler.encode(syncThrowDevice, enc, {} as GPUBuffer, {} as GPUTextureView);
        expect(await p).toBeNull();
        expect(() => sampler.destroy()).not.toThrow();
        expect(destroyedBufs).toBe(3);
      } finally {
        (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
      }

      pass.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('works without browser WebGPU globals, tracks lastUploadedBytes, guards opts prototypes/arrays, and uses Metal-3 ordered WGSL checks', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevMap = globalThis.GPUMapMode;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = undefined;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = undefined;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = undefined;
    try {
      // Prototype-inherited / array constructor options are rejected safely.
      const protoOpts = Object.create({
        mode: 'depth',
        name: 'polluted',
        splitX: 0.1,
        maxLogRange: 9,
      });
      const fromProto = new ShaderDebugPass(protoOpts);
      expect(fromProto.mode).toBe('split');
      expect(fromProto.name).toBe('shader-debug');

      const fromArray = new ShaderDebugPass(['depth'] as unknown as { mode: ShaderDebugMode });
      expect(fromArray.mode).toBe('split');
      expect(fromArray.name).toBe('shader-debug');
      expect(Object.is(clampProbeCoord(-0), 0)).toBe(true);

      const layoutVisibilities: number[] = [];
      const bufferUsages: number[] = [];
      const mapModes: number[] = [];
      const readData = new Float32Array([3, 4, 0, 0.05, 0, 0, 1, 1]);

      const device = {
        createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
          for (const e of desc.entries) layoutVisibilities.push(e.visibility);
          return {};
        },
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createBuffer(desc: GPUBufferDescriptor) {
          bufferUsages.push(desc.usage);
          return {
            mapState: 'unmapped' as 'unmapped' | 'mapped',
            mapAsync(mode: number) {
              mapModes.push(mode);
              this.mapState = 'mapped';
              return Promise.resolve();
            },
            getMappedRange: () => readData.buffer,
            unmap() {
              this.mapState = 'unmapped';
            },
            destroy() {},
          };
        },
        queue: {
          writeBuffer() {},
          onSubmittedWorkDone: () => Promise.resolve(),
        },
      } as unknown as GPUDevice;

      const pass = new ShaderDebugPass({ mode: 'split' });
      await pass.init(device, {} as RingSpec);
      expect(pass.lastUploadedBytes).toBe(0);

      const viewportCalls: number[][] = [];
      const scissorCalls: number[][] = [];
      const enc = {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => {
            viewportCalls.push(args);
          },
          setScissorRect: (...args: number[]) => {
            scissorCalls.push(args);
          },
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      } as unknown as GPUCommandEncoder;

      const ctx = {
        encoder: enc,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
      } as unknown as Parameters<ShaderDebugPass['encode']>[0];

      // First encode uploads 16 bytes; steady-state frame uploads 0 bytes; mode switch uploads 16 bytes.
      const probePromise = pass.requestProbe(0.5, 0.5);
      pass.encode(ctx);
      expect(pass.lastUploadedBytes).toBe(16);

      const probe = await probePromise;
      expect(probe?.distanceM).toBeCloseTo(5, 5);
      expect(probe?.normal).toEqual([0, 0, 1]);

      pass.encode(ctx);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(viewportCalls).toHaveLength(0);
      expect(scissorCalls).toHaveLength(0);

      // Scaled internal target routes viewport/scissor to internalWidth/internalHeight.
      pass.encode({
        ...ctx,
        width: 1280,
        height: 720,
        targets: { internalWidth: 800, internalHeight: 450 },
      } as unknown as Parameters<ShaderDebugPass['encode']>[0]);
      expect(viewportCalls).toEqual([[0, 0, 800, 450, 0, 1]]);
      expect(scissorCalls).toEqual([[0, 0, 800, 450]]);

      pass.setMode('distance');
      pass.encode(ctx);
      expect(pass.lastUploadedBytes).toBe(16);

      // Missing encoder/attachments skips cleanly with lastUploadedBytes === 0.
      pass.encode({ encoder: null } as unknown as Parameters<ShaderDebugPass['encode']>[0]);
      expect(pass.lastUploadedBytes).toBe(0);

      // Verify exact WebGPU spec bitflag fallbacks without any browser globals.
      expect(layoutVisibilities).toEqual([0x2, 0x2, 0x2, 0x4, 0x4, 0x4, 0x4]);
      expect(bufferUsages).toEqual([0x40 | 0x08, 0x40 | 0x08, 0x80 | 0x04, 0x01 | 0x08]);
      expect(mapModes).toEqual([0x1]);

      // Probe sampler fails pending probe cleanly when given nullish arguments.
      const nullSampler = new ShaderDebugProbeSampler();
      const nullProbe = nullSampler.request(0.5, 0.5);
      nullSampler.encode(
        null as unknown as GPUDevice,
        null as unknown as GPUCommandEncoder,
        null as unknown as GPUBuffer,
        null as unknown as GPUTextureView,
      );
      expect(await nullProbe).toBeNull();
      nullSampler.destroy();

      pass.destroy();
      expect(pass.lastUploadedBytes).toBe(0);

      // Metal-3 fast-math ordered finite guards (zero self-equality NaN checks).
      expect(SHADER_DEBUG_WGSL).toContain('(d > 0.0) && (d <= 1.0)');
      expect(SHADER_DEBUG_WGSL).toContain('if (!(depthC > 0.0) || !(depthC <= 1.0))');
      expect(SHADER_DEBUG_WGSL).toContain('(col >= vec3<f32>(0.0)) & (col <= vec3<f32>(4.0))');
      expect(SHADER_DEBUG_PROBE_WGSL).toContain('(req.uv.x >= -1e6) && (req.uv.x <= 1e6)');
      expect(SHADER_DEBUG_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
      expect(SHADER_DEBUG_PROBE_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
      (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMap;
    }
  });
});
