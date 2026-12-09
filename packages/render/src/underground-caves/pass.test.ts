import type { FrameContext } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { flag, UNDERGROUND_CAVES_PASS_ORDER, UndergroundCavesPass } from './pass.ts';

function makeMockDevice(failPipeline = false): {
  device: GPUDevice;
  destroyedBuffers: string[];
} {
  const destroyedBuffers: string[] = [];
  let seq = 0;
  const device = {
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createBuffer(desc: GPUBufferDescriptor) {
      const id = `${desc.label ?? 'buf'}-${++seq}`;
      return {
        label: id,
        destroy() {
          destroyedBuffers.push(id);
        },
      } as unknown as GPUBuffer;
    },
    createRenderPipeline() {
      if (failPipeline) throw new Error('simulated pipeline error');
      return {} as GPURenderPipeline;
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  return { device, destroyedBuffers };
}

describe('UndergroundCavesPass lifecycle (Node)', () => {
  it('exports the underground-caves flag and releases uniform buffers on destroy or init error', async () => {
    expect(flag).toBe('underground-caves');
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeGreaterThan(310);
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeLessThan(800);

    const ring = debugRing();
    const ok = makeMockDevice(false);
    const pass = new UndergroundCavesPass();
    // Ensure GPUShaderStage / GPUBufferUsage exist in Node fake-device run.
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      await pass.init(ok.device, ring);
      pass.destroy();
      expect(ok.destroyedBuffers).toEqual(['underground-caves-uniforms-1']);

      const failing = makeMockDevice(true);
      await expect(pass.init(failing.device, ring)).rejects.toThrow(/simulated pipeline error/);
      expect(failing.destroyedBuffers).toEqual(['underground-caves-uniforms-1']);
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });

  it('cancels stale async pipeline init, sizes coalesced viewport from targets.internalWidth/Height, and cleans up standalone pass in finally (#1295)', async () => {
    const ring = debugRing();
    const pass = new UndergroundCavesPass();
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      // 1. Stale async init destroyed before resolution cleans up paramsBuffer.
      let resolvePipe!: (p: GPURenderPipeline) => void;
      const destroyed: string[] = [];
      const asyncDevice = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createBindGroup: () => ({}),
        createBuffer: (desc: GPUBufferDescriptor) => ({
          destroy: () => destroyed.push(desc.label ?? 'buf'),
        }),
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((res) => {
            resolvePipe = res;
          }),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const initPromise = pass.init(asyncDevice, ring);
      pass.destroy();
      resolvePipe({} as GPURenderPipeline);
      await initPromise;
      expect(destroyed).toEqual(['underground-caves-uniforms']);

      // 2. Coalesced pass prefers targets.internalWidth/Height over ctx.width/height.
      const ok = makeMockDevice(false);
      await pass.init(ok.device, ring);
      pass.setDebugOverride({ depthBelowM: 25, enclosure: 0.9 });

      const calls: string[] = [];
      const sharedPass = {
        setViewport(x: number, y: number, w: number, h: number) {
          calls.push(`vp:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          calls.push(`sc:${x},${y},${w},${h}`);
        },
        setPipeline() {},
        setBindGroup() {},
        draw() {},
      } as unknown as GPURenderPassEncoder;

      pass.encode({
        device: ok.device,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -20 },
        quality: 'high',
        width: 1920,
        height: 1080,
        timeS: 5,
        view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0 } as FrameContext['view'],
        encoder: {} as GPUCommandEncoder,
        targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(calls).toEqual(['vp:0,0,960,540', 'sc:0,0,960,540']);

      // 3. Standalone pass closes rp.end() and clears colorAttachment.view on draw throw.
      let endCount = 0;
      let capturedDesc: GPURenderPassDescriptor | null = null;
      expect(() =>
        pass.encode({
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'cave-color' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          quality: 'high',
          timeS: 5,
          view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0 },
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              capturedDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {
                  throw new Error('cave draw boom');
                },
                end() {
                  endCount++;
                },
              };
            },
          },
        } as unknown as FrameContext),
      ).toThrow('cave draw boom');
      expect(endCount).toBe(1);
      const att = Array.from(
        (capturedDesc as unknown as GPURenderPassDescriptor).colorAttachments,
      )[0];
      expect(att?.view).toBeUndefined();

      pass.destroy();
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });
});
