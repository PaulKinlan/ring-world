import type { FrameContext, RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DepthProbePass } from './depth-probe.ts';

const FAKE_RING = {
  radiusM: 1_000_000,
  circumferenceM: 2 * Math.PI * 1_000_000,
} as RingSpec;

function makeMockDevice(
  opts: {
    deferPipeline?: boolean;
    throwOnGetMappedRange?: boolean;
    failBufferOnLabel?: string;
  } = {},
) {
  const destroyedBuffers: string[] = [];
  let createdBuffers = 0;
  let unmapCount = 0;
  let writtenReq: Float32Array | null = null;
  let shaderCode = '';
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
    createShaderModule: (desc: { code: string }) => {
      shaderCode = desc.code;
      return {};
    },
    createBindGroup: () => ({}),
    createComputePipelineAsync: () =>
      opts.deferPipeline
        ? new Promise<GPUComputePipeline>((r) => {
            resolvePipeline = r;
          })
        : Promise.resolve({} as GPUComputePipeline),
    createBuffer(desc: { label?: string }) {
      if (opts.failBufferOnLabel && desc.label === opts.failBufferOnLabel) {
        throw new Error(`oom:${desc.label}`);
      }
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
    getShaderCode: () => shaderCode,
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

  it('unprojects from textureDimensions(depthTex) under TAA dynres, rolls back partial init buffers on OOM, and recovers from encode throws (#1331)', async () => {
    // 1. OOM during third buffer allocation destroys earlier buffers cleanly.
    const oomMock = makeMockDevice({ failBufferOnLabel: 'depth-probe readback' });
    const pass = new DepthProbePass();
    await expect(pass.init(oomMock.device, FAKE_RING)).rejects.toThrow('oom:depth-probe readback');
    expect(oomMock.destroyedBuffers).toEqual(['depth-probe out', 'depth-probe req']);

    // 2. WGSL uses textureDimensions(depthTex, 0) instead of output frame.viewport.zw, clamps coords, and guards unproj.w.
    const ok = makeMockDevice();
    await pass.init(ok.device, FAKE_RING);
    const code = ok.getShaderCode();
    expect(code).toContain('textureDimensions(depthTex, 0)');
    expect(code).toContain('clamp(i32(req.coords[idx].x), 0, dims.x - 1)');
    expect(code).toContain('abs(unproj.w) <= 1e-6');
    expect(code).not.toContain('frame.viewport');

    // 3. Output-to-internal coordinate scaling maps screen center (960, 540) at 1920x1080 output
    //    into (480, 270) at 960x540 internal (both via ctx.width/height and targets.outputWidth/Height),
    //    clamps out-of-range coords, and a dispatch throw closes the compute pass, rejects the sample
    //    promise, and clears #reading.
    let passEnded = 0;
    const failedSample = pass.samplePixels([
      [960, 540],
      [5000, 4000],
    ]);
    const failCtx = {
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 540 },
      frameUniforms: {},
      depthView: {},
      ring: FAKE_RING,
      view: { ts0: 0, s: 0, u: 0, h: 10 },
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('dispatch boom');
          },
          end() {
            passEnded++;
          },
        }),
        copyBufferToBuffer() {},
      },
    } as unknown as FrameContext;

    expect(() => pass.encode(failCtx)).toThrow('dispatch boom');
    await expect(failedSample).rejects.toThrow('dispatch boom');
    expect(passEnded).toBe(1);
    expect(ok.getWrittenReq()?.[0]).toBe(480);
    expect(ok.getWrittenReq()?.[1]).toBe(270);
    expect(ok.getWrittenReq()?.[4]).toBe(959);
    expect(ok.getWrittenReq()?.[5]).toBe(539);

    // Next samplePixels() call succeeds rather than rejecting with "depth probe already in flight",
    // and scales cleanly when live Renderer sets ctx.width = internalWidth alongside targets.outputWidth.
    const nextSample = pass.samplePixels([[960, 540]]);
    pass.encode({
      ...failCtx,
      width: 960,
      height: 540,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
      },
    } as unknown as FrameContext);
    expect(ok.getWrittenReq()?.[0]).toBe(480);
    expect(ok.getWrittenReq()?.[1]).toBe(270);
    const samples = await nextSample;
    expect(samples).toHaveLength(1);
    pass.destroy();
  });
});
