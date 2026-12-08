import type { FrameContext } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { MicroLifePass } from './pass.ts';

function makeMockDevice(opts: { throwOnPipeline?: boolean } = {}) {
  const destroyedBuffers: string[] = [];
  const bindGroupBufferIds: number[] = [];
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
    createBindGroup(desc: {
      entries: Array<{ binding: number; resource: { buffer: { __id?: number } } }>;
    }) {
      const entry = desc.entries.find((e) => e.binding === 1);
      bindGroupBufferIds.push(entry?.resource.buffer.__id ?? -1);
      return {};
    },
  } as unknown as GPUDevice;

  return { device, destroyedBuffers, bindGroupBufferIds };
}

describe('MicroLifePass lifecycle & guards (#709)', () => {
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

  it('destroys prior paramsBuffer, rebuilds bindGroup on re-init, and cleans up on pipeline failure', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);

    const sharedFrameUniforms = {} as GPUBuffer;
    const fakeCtx = {
      frameUniforms: sharedFrameUniforms,
      colorView: {},
      depthView: {},
      quality: 'high',
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      encoder: {
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      },
    } as unknown as FrameContext;

    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1]);

    // Re-init must destroy buffer 1 and invalidate the cached bindGroup so encode binds buffer 2.
    await pass.init(mock.device, ring);
    expect(mock.destroyedBuffers).toEqual(['micro-life-uniforms-1']);
    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1, 2]);

    // Pipeline creation error must destroy the newly allocated paramsBuffer without leaking.
    const failing = makeMockDevice({ throwOnPipeline: true });
    await expect(pass.init(failing.device, ring)).rejects.toThrow('pipeline failed');
    expect(failing.destroyedBuffers).toEqual(['micro-life-uniforms-1']);
    pass.destroy();
  });
});
