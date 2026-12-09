import type { FrameContext, RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { DepthProbePass } from './depth-probe.ts';

const FAKE_RING = {
  radiusM: 1_000_000,
  circumferenceM: 2 * Math.PI * 1_000_000,
} as RingSpec;

function makeMockDevice(opts: { deferPipeline?: boolean; throwOnGetMappedRange?: boolean } = {}) {
  const destroyedBuffers: string[] = [];
  let createdBuffers = 0;
  let unmapCount = 0;
  let writtenReq: Float32Array | null = null;
  let resolvePipeline!: (p: GPUComputePipeline) => void;

  const device = {
    queue: {
      writeBuffer(_buf: GPUBuffer, _off: number, data: ArrayBufferView) {
        writtenReq = new Float32Array(
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        );
      },
      onSubmittedWorkDone: () => Promise.resolve(),
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createBindGroup: () => ({}),
    createComputePipelineAsync: () =>
      opts.deferPipeline
        ? new Promise<GPUComputePipeline>((r) => {
            resolvePipeline = r;
          })
        : Promise.resolve({} as GPUComputePipeline),
    createBuffer(desc: { label?: string }) {
      createdBuffers++;
      const label = desc.label ?? `buf-${createdBuffers}`;
      return {
        destroy: () => destroyedBuffers.push(label),
        mapAsync: () => Promise.resolve(),
        getMappedRange: () => {
          if (opts.throwOnGetMappedRange) throw new Error('mapped range failed');
          return new ArrayBuffer(16 * 16);
        },
        unmap: () => {
          unmapCount++;
        },
      };
    },
  } as unknown as GPUDevice;

  return {
    device,
    destroyedBuffers,
    getCreatedBuffers: () => createdBuffers,
    getUnmapCount: () => unmapCount,
    getWrittenReq: () => writtenReq,
    resolvePipeline: () => resolvePipeline({} as GPUComputePipeline),
  };
}

describe('DepthProbePass lifecycle & guards (#691)', () => {
  let origGpuMapMode: unknown;
  let origGpuShaderStage: unknown;
  let origGpuBufferUsage: unknown;

  beforeEach(() => {
    const g = globalThis as Record<string, unknown>;
    origGpuMapMode = g.GPUMapMode;
    origGpuShaderStage = g.GPUShaderStage;
    origGpuBufferUsage = g.GPUBufferUsage;
    g.GPUMapMode = { READ: 1 };
    g.GPUShaderStage = { COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, STORAGE: 4, COPY_SRC: 8, MAP_READ: 16 };
  });

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    g.GPUMapMode = origGpuMapMode;
    g.GPUShaderStage = origGpuShaderStage;
    g.GPUBufferUsage = origGpuBufferUsage;
  });

  it('destroys prior GPU buffers on re-init and cancels mid-init allocation on destroy()', async () => {
    const pass = new DepthProbePass();
    const first = makeMockDevice();
    await pass.init(first.device, FAKE_RING);
    expect(first.getCreatedBuffers()).toBe(3);

    // Re-init must destroy the first 3 buffers.
    const second = makeMockDevice();
    await pass.init(second.device, FAKE_RING);
    expect(first.destroyedBuffers).toEqual([
      'depth-probe req',
      'depth-probe out',
      'depth-probe readback',
    ]);
    expect(second.getCreatedBuffers()).toBe(3);

    // destroy() racing during async pipeline creation must not allocate buffers afterward.
    const third = makeMockDevice({ deferPipeline: true });
    const pendingInit = pass.init(third.device, FAKE_RING);
    pass.destroy();
    third.resolvePipeline();
    await pendingInit;
    expect(third.getCreatedBuffers()).toBe(0);
  });

  it('unmaps staging buffer in try/finally and sanitizes non-finite pixel coordinates', async () => {
    const mock = makeMockDevice({ throwOnGetMappedRange: true });
    const pass = new DepthProbePass();
    await pass.init(mock.device, FAKE_RING);

    const samplePromise = pass.samplePixels([
      [Number.NaN, Number.POSITIVE_INFINITY],
      [10, 20],
    ]);
    const fakeCtx = {
      width: 100,
      height: 80,
      frameUniforms: {},
      depthView: {},
      ring: FAKE_RING,
      view: { ts0: 0, s: 0, u: 0, h: 10 },
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      },
    } as unknown as FrameContext;

    pass.encode(fakeCtx);
    const req = mock.getWrittenReq();
    expect(req?.[0]).toBe(0);
    expect(req?.[1]).toBe(0);
    expect(req?.[4]).toBe(10);
    expect(req?.[5]).toBe(20);

    await expect(samplePromise).rejects.toThrow('mapped range failed');
    expect(mock.getUnmapCount()).toBe(1);
    pass.destroy();
  });

  it('scales coordinates to internal targets under TAA dynres and resets reading state on encode throw (#1333)', async () => {
    const mock = makeMockDevice();
    const pass = new DepthProbePass();
    await pass.init(mock.device, FAKE_RING);

    // 1. Throwing inside dispatchWorkgroups closes the compute pass, rejects the pending promise,
    //    and resets #reading so subsequent samplePixels() calls do not deadlock.
    let ended = 0;
    const failedPromise = pass.samplePixels([[10, 20]]);
    const throwingCtx = {
      width: 200,
      height: 100,
      frameUniforms: {},
      depthView: {},
      ring: FAKE_RING,
      view: { ts0: 0, s: 0, u: 0, h: 10 },
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('simulated dispatch throw');
          },
          end() {
            ended++;
          },
        }),
        copyBufferToBuffer() {},
      },
    } as unknown as FrameContext;

    expect(() => pass.encode(throwingCtx)).toThrow(/simulated dispatch throw/);
    expect(ended).toBe(1);
    await expect(failedPromise).rejects.toThrow(/simulated dispatch throw/);

    // 2. Next samplePixels() succeeds and maps output coords (200x100) into internal targets (100x50).
    const dynPromise = pass.samplePixels([
      [150, 75],
      [199, 99],
    ]);
    const dynCtx = {
      width: 200,
      height: 100,
      targets: { internalWidth: 100, internalHeight: 50, outputWidth: 200, outputHeight: 100 },
      frameUniforms: {},
      depthView: {},
      ring: FAKE_RING,
      view: { ts0: 0, s: 0, u: 0, h: 10 },
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      },
    } as unknown as HifiFrameContext;

    pass.encode(dynCtx);
    const req = mock.getWrittenReq();
    expect(req?.[0]).toBe(75);
    expect(req?.[1]).toBe(37);
    expect(req?.[4]).toBe(99);
    expect(req?.[5]).toBe(49);
    const samples = await dynPromise;
    expect(samples).toHaveLength(2);
    pass.destroy();
  });
});
