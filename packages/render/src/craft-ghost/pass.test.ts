import { type FrameContext, fromAbsS, PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import createCraftGhostPass, {
  CRAFT_GHOST_PASS_ORDER,
  CRAFT_GHOST_SHADER_WGSL,
  type CraftGhostPass,
  flag,
} from './pass.ts';
import {
  createGhostPackScratch,
  GHOST_HEADER_VEC4S,
  GHOST_ITEM_VEC4S,
  GHOST_UNIFORM_FLOATS,
  MAX_GHOST_INSTANCES,
  MAX_GHOST_TRAIL_POINTS,
  packGhostInto,
} from './trail.ts';

function makeFakeDevice(opts: { throwCreateBuffer?: boolean } = {}) {
  const buffers: Array<{ destroyed: boolean; destroy(): void }> = [];
  const writeBuffer = vi.fn();
  const device = {
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label })),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => {
      if (opts.throwCreateBuffer) throw new Error('OOM ghost uniforms');
      const b = {
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(b);
      return b;
    }),
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return { device, buffers, writeBuffer };
}

describe('CraftGhostPass (?flags=craft-ghost)', () => {
  it('auto-discovers cleanly behind ?flags=craft-ghost and packs seam-crossing trail + silhouette back-to-front', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'craft-ghost');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_GHOST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_GHOST_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-ghost')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-ghost')).toBe(true);
    expect(CRAFT_GHOST_SHADER_WGSL).toContain('override GG_HW_DEPTH: bool = false;');
    expect(CRAFT_GHOST_SHADER_WGSL).not.toContain('return normalize(');
    expect(CRAFT_GHOST_SHADER_WGSL).not.toContain('pow(');
    expect(CRAFT_GHOST_SHADER_WGSL).not.toContain('discard;');

    const ring = debugRing();
    const C = ring.circumferenceM;
    const camPos = fromAbsS(C - 30, C, 0, 50);
    const trail = Array.from({ length: MAX_GHOST_TRAIL_POINTS + 10 }, (_, i) => ({
      pos: fromAbsS((20 - i * 4 + C) % C, C, 0, 55),
      age01: i / MAX_GHOST_TRAIL_POINTS,
      boostActive: i < 5,
    }));

    const out = new Float32Array(GHOST_UNIFORM_FLOATS);
    const scratch = createGhostPackScratch();
    const res = { instanceCount: 0 };

    packGhostInto(
      out,
      scratch,
      ring,
      camPos,
      0,
      0,
      10,
      true,
      {
        pos: fromAbsS(25, C, 0, 58),
        yaw: 0.2,
        roll: -0.1,
        speedMps: 180,
        boostActive: true,
        mode: 'champion',
        trail,
      },
      res,
    );

    expect(res.instanceCount).toBe(MAX_GHOST_INSTANCES);
    expect(out[7]).toBe(1); // reducedMotion
    expect(out[8]).toBe(1); // champion mode
    for (let i = 0; i < res.instanceCount; i++) {
      const itemBase = (GHOST_HEADER_VEC4S + i * GHOST_ITEM_VEC4S) * 4;
      expect(Number.isFinite(out[itemBase])).toBe(true);
    }
  });

  it('fast-skips empty/inactive at 0 GPU work, coalesces sharedColorPass, and isolates destroy/OOM', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    try {
      const pass = createCraftGhostPass() as CraftGhostPass;
      const { device, buffers, writeBuffer } = makeFakeDevice();
      const ring = debugRing();
      await pass.init(device, ring);

      const endSpy = vi.fn();
      const baseCtx = {
        device,
        encoder: {
          beginRenderPass: () => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: endSpy,
          }),
        },
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
      } as unknown as FrameContext;

      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('empty');
      expect(writeBuffer).not.toHaveBeenCalled();

      pass.setGhostPose({ pos: { ts0: 0, s: 80, u: 0, h: 60 }, mode: 'pb' });
      pass.setActive(false);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('inactive');

      pass.setActive(true);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('ok');
      expect(pass.lastInstanceCount).toBe(1);
      expect(endSpy).toHaveBeenCalledTimes(1);

      const sharedDraw = vi.fn();
      const hifiCtx: HifiFrameContext = {
        ...(baseCtx as HifiFrameContext),
        sharedColorPass: {
          encoder: {
            setViewport: vi.fn(),
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: sharedDraw,
          } as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
      };
      pass.encode(hifiCtx);
      expect(pass.lastCoalesced).toBe(true);
      expect(sharedDraw).toHaveBeenCalledWith(4, 1);

      expect(() => pass.encode(null as unknown as FrameContext)).not.toThrow();

      pass.destroy();
      pass.destroy();
      expect(buffers[0]?.destroyed).toBe(true);

      const oom = makeFakeDevice({ throwCreateBuffer: true });
      await expect(pass.init(oom.device, {} as RingSpec)).rejects.toThrow('OOM ghost uniforms');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes GG_HW_DEPTH=0/1 with greater-equal, applies 5-arg dynres viewports, and clears attachments on throw', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    try {
      const pipelineDescs: GPURenderPipelineDescriptor[] = [];
      const passDescs: GPURenderPassDescriptor[] = [];
      const bglEntries: GPUBindGroupLayoutEntry[][] = [];
      const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
          bglEntries.push([...desc.entries]);
          return {};
        },
        createPipelineLayout: () => ({}),
        createBindGroup: () => ({}),
        createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
          pipelineDescs.push(desc);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
        createBuffer: () => ({ destroy: () => {} }),
        queue: { writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createCraftGhostPass() as CraftGhostPass;
      await pass.init(device, debugRing());

      expect(bglEntries[0]?.find((e) => e.binding === 2)?.visibility).toBe(1 | 2);
      expect(pipelineDescs).toHaveLength(2);
      expect(pipelineDescs[0]?.vertex?.constants?.GG_HW_DEPTH).toBe(0);
      expect(pipelineDescs[0]?.fragment?.constants?.GG_HW_DEPTH).toBe(0);
      expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
      expect(pipelineDescs[1]?.vertex?.constants?.GG_HW_DEPTH).toBe(1);
      expect(pipelineDescs[1]?.fragment?.constants?.GG_HW_DEPTH).toBe(1);
      expect(pipelineDescs[1]?.depthStencil).toEqual({
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      });

      pass.setGhostPose({ pos: { ts0: 0, s: 60, u: 0, h: 50 }, mode: 'pb' });
      const sharedSetViewport = vi.fn();
      const sharedSetScissorRect = vi.fn();
      const sharedSetPipeline = vi.fn();
      const sharedCtx = {
        device,
        encoder: { beginRenderPass: vi.fn() },
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        timeS: 1,
        view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
        targets: { internalWidth: 640, internalHeight: 360 },
        sharedColorPass: {
          encoder: {
            setViewport: sharedSetViewport,
            setScissorRect: sharedSetScissorRect,
            setPipeline: sharedSetPipeline,
            setBindGroup: vi.fn(),
            draw: vi.fn(),
          } as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      } as unknown as HifiFrameContext;

      pass.encode(sharedCtx);
      expect(pass.lastCoalesced).toBe(true);
      expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
      expect(sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
      expect(
        (sharedSetPipeline.mock.calls[0]?.[0] as { label?: string } | undefined)?.label,
      ).toContain('ro-depth');

      const stdSetViewport = vi.fn();
      const stdSetScissorRect = vi.fn();
      const stdCtx = {
        ...sharedCtx,
        sharedColorPass: undefined,
        colorView: {} as GPUTextureView,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            passDescs.push(desc);
            return {
              setViewport: stdSetViewport,
              setScissorRect: stdSetScissorRect,
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              draw: vi.fn(),
              end: () => {
                throw new Error('end fail');
              },
            } as unknown as GPURenderPassEncoder;
          },
        },
      } as unknown as FrameContext;

      expect(() => pass.encode(stdCtx)).toThrow('end fail');
      expect(stdSetViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
      expect(stdSetScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
      const attachment = (
        passDescs[0]?.colorAttachments as
          | Array<GPURenderPassColorAttachment | undefined>
          | undefined
      )?.[0];
      expect(attachment?.view).toBeUndefined();
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
