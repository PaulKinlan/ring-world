import type { FrameContext } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { MicroLifePass } from './pass.ts';

function makeMockDevice(opts: { throwOnPipeline?: boolean } = {}) {
  const destroyedBuffers: string[] = [];
  const bindGroupBufferIds: number[] = [];
  const bindGroupDepthViews: unknown[] = [];
  let bufferId = 0;

  const device = {
    queue: { writeBuffer() {} },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBuffer(desc: { label?: string }) {
      const id = ++bufferId;
      const label = `${desc.label ?? 'buf'}-${id}`;
      return {
        __id: id,
        destroy: () => destroyedBuffers.push(label),
      };
    },
    createRenderPipeline() {
      if (opts.throwOnPipeline) throw new Error('pipeline failed');
      return {};
    },
    createBindGroup(desc: { entries: Array<{ binding: number; resource: unknown }> }) {
      const entry = desc.entries.find((e) => e.binding === 1);
      const res = entry?.resource as { buffer?: { __id?: number } } | undefined;
      bindGroupBufferIds.push(res?.buffer?.__id ?? -1);
      const depthEntry = desc.entries.find((e) => e.binding === 2);
      bindGroupDepthViews.push(depthEntry?.resource);
      return {};
    },
  } as unknown as GPUDevice;

  return { device, destroyedBuffers, bindGroupBufferIds, bindGroupDepthViews };
}

describe('MicroLifePass lifecycle & guards (#709, #736)', () => {
  let origStage: unknown;
  let origBuf: unknown;

  beforeEach(() => {
    const g = globalThis as Record<string, unknown>;
    origStage = g.GPUShaderStage;
    origBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2 };
  });

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    g.GPUShaderStage = origStage;
    g.GPUBufferUsage = origBuf;
  });

  it('destroys prior paramsBuffer, rebuilds bindGroup on re-init or depthView resize, omits depthStencilAttachment, and cleans up on pipeline failure', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);

    const sharedFrameUniforms = {} as GPUBuffer;
    const depthView1 = { tag: 'depth-1' } as unknown as GPUTextureView;
    const depthView2 = { tag: 'depth-2' } as unknown as GPUTextureView;
    const passDescs: GPURenderPassDescriptor[] = [];
    const drawCalls: Array<[number, number]> = [];
    const fakeCtx = {
      frameUniforms: sharedFrameUniforms,
      colorView: {},
      depthView: depthView1,
      quality: 'high',
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      encoder: {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          passDescs.push(desc);
          return {
            setPipeline() {},
            setBindGroup() {},
            draw(vertexCount: number, instanceCount: number) {
              drawCalls.push([vertexCount, instanceCount]);
            },
            end() {},
          };
        },
      },
    } as unknown as FrameContext;

    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1]);
    expect(passDescs[0]?.depthStencilAttachment).toBeUndefined();
    expect(drawCalls[0]).toEqual([4, 384]);

    // Depth view replacement (e.g. viewport resize) must rebuild the bind group with the new view.
    (fakeCtx as { depthView: GPUTextureView }).depthView = depthView2;
    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1, 1]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1, depthView2]);

    // Re-init must destroy buffer 1 and invalidate the cached bindGroup so encode binds buffer 2.
    await pass.init(mock.device, ring);
    expect(mock.destroyedBuffers).toEqual(['micro-life-uniforms-1']);
    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1, 1, 2]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1, depthView2, depthView2]);

    // Pipeline creation error must destroy the newly allocated paramsBuffer without leaking.
    const failing = makeMockDevice({ throwOnPipeline: true });
    await expect(pass.init(failing.device, ring)).rejects.toThrow('pipeline failed');
    expect(failing.destroyedBuffers).toEqual(['micro-life-uniforms-1']);
    pass.destroy();
  });
});
