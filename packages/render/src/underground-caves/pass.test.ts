import type { FrameContext, ViewState } from '@arcward/core';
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

  it('cancels stale async init without leaking buffers, sizes coalesced viewport to internal dims, and cleans up standalone pass in try/finally (#1293)', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      let resolvePipe!: (pipe: GPURenderPipeline) => void;
      const destroyedBuffers: string[] = [];
      const viewports: [number, number, number, number][] = [];
      const scissors: [number, number, number, number][] = [];
      let endCalls = 0;
      let capturedDesc: GPURenderPassDescriptor | null = null;
      let throwOnDraw = false;
      let seq = 0;

      const asyncDevice = {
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
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((res) => {
            resolvePipe = res;
          }),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const ring = debugRing();
      const pass = new UndergroundCavesPass();

      // 1. Destroy while async pipeline compilation is in flight -> paramsBuffer destroyed, no leak.
      const pending = pass.init(asyncDevice, ring);
      pass.destroy();
      resolvePipe({} as GPURenderPipeline);
      await pending;
      expect(destroyedBuffers).toEqual(['underground-caves-uniforms-1']);

      // 2. Resolved async init sizes coalesced sharedColorPass viewport/scissor to internal dims.
      const readyDevice = {
        ...asyncDevice,
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
      } as unknown as GPUDevice;
      await pass.init(readyDevice, ring);
      pass.setDebugOverride({ depthBelowM: 40, enclosure: 0.9 });

      const encoder = {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          capturedDesc = desc;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              if (throwOnDraw) throw new Error('simulated draw throw');
            },
            end: () => {
              endCalls++;
            },
          };
        },
      } as unknown as GPUCommandEncoder;

      const sharedEncoder = {
        setViewport: (x: number, y: number, w: number, h: number) => viewports.push([x, y, w, h]),
        setScissorRect: (x: number, y: number, w: number, h: number) => scissors.push([x, y, w, h]),
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
      } as unknown as GPURenderPassEncoder;

      const baseCtx: FrameContext = {
        device: readyDevice,
        encoder,
        colorView: { id: 'color' } as unknown as GPUTextureView,
        depthView: { id: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        view: {
          ts0: 0,
          s: 100,
          u: 0,
          h: -30,
          yaw: 0,
          pitch: 0,
          fovRad: 1.1,
          timeS: 10,
        } as ViewState,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
      };

      const hifiCtx: HifiFrameContext = {
        ...baseCtx,
        targets: {
          views: {},
          textures: {},
          internalWidth: 1280,
          internalHeight: 720,
          outputWidth: 1920,
          outputHeight: 1080,
          requestDepthCopy: () => {},
        },
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      };
      pass.encode(hifiCtx);
      expect(pass.lastCoalesced).toBe(true);
      expect(viewports).toEqual([[0, 0, 1280, 720]]);
      expect(scissors).toEqual([[0, 0, 1280, 720]]);

      // 3. Standalone draw throw still calls rp.end() and clears colorAttachment.view in finally.
      throwOnDraw = true;
      expect(() => pass.encode(baseCtx)).toThrow('simulated draw throw');
      expect(endCalls).toBe(1);
      const att = (capturedDesc as GPURenderPassDescriptor | null)
        ?.colorAttachments?.[0] as GPURenderPassColorAttachment;
      expect(att?.view).toBeUndefined();

      pass.destroy();
      pass.destroy();
      expect(destroyedBuffers).toEqual([
        'underground-caves-uniforms-1',
        'underground-caves-uniforms-2',
      ]);
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });
});
