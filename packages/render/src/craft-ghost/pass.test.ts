import { type FrameContext, fromAbsS, PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import * as localPassModule from './pass.ts';
import createCraftGhostPass, {
  buildCraftGhostShaderWgsl,
  CRAFT_GHOST_PASS_ORDER,
  CRAFT_GHOST_SHADER_F16_WGSL,
  CRAFT_GHOST_SHADER_WGSL,
  type CraftGhostPass,
  flag,
} from './pass.ts';
import {
  CRAFT_GHOST_MAX_HDR,
  createGhostPackScratch,
  GHOST_HEADER_VEC4S,
  GHOST_ITEM_VEC4S,
  GHOST_UNIFORM_FLOATS,
  MAX_GHOST_INSTANCES,
  MAX_GHOST_TRAIL_POINTS,
  packGhostInto,
  safeGhostDeltaS,
} from './trail.ts';

function makeFakeDevice(opts: { hasF16?: boolean; throwCreateBuffer?: boolean } = {}) {
  const buffers: Array<{ destroyed: boolean; destroy(): void }> = [];
  const writeBuffer = vi.fn();
  const shaderCodes: string[] = [];
  const device = {
    features: {
      has: vi.fn((feat: string) => Boolean(opts.hasF16 && feat === 'shader-f16')),
    },
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    }),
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
  return { device, buffers, writeBuffer, shaderCodes };
}

describe('CraftGhostPass (?flags=craft-ghost)', () => {
  it('auto-discovers cleanly behind ?flags=craft-ghost and packs seam-crossing trail + silhouette back-to-front', () => {
    const all = [{ id: 'craft-ghost', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft-ghost');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_GHOST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_GHOST_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-ghost')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-ghost')).toBe(true);
    expect(CRAFT_GHOST_MAX_HDR).toBe(2.6);
    expect(buildCraftGhostShaderWgsl(false)).toBe(CRAFT_GHOST_SHADER_WGSL);
    expect(buildCraftGhostShaderWgsl(true)).toBe(CRAFT_GHOST_SHADER_F16_WGSL);
    expect(CRAFT_GHOST_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CRAFT_GHOST_SHADER_WGSL).not.toContain('enable f16;');
    for (const wgsl of [CRAFT_GHOST_SHADER_WGSL, CRAFT_GHOST_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('override GG_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('const GG_MAX_HDR: f32 = 2.6;');
      expect(wgsl).toContain('clampGhostHdr(');
      expect(wgsl).not.toContain('return normalize(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('discard;');
      expect(wgsl).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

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
    expect(out[3]).toBe(0); // reducedMotion freezes animTime to 0 for 0-byte dedup
    expect(out[7]).toBe(1); // reducedMotion
    expect(out[8]).toBe(1); // champion mode
    for (let i = 0; i < res.instanceCount; i++) {
      const itemBase = (GHOST_HEADER_VEC4S + i * GHOST_ITEM_VEC4S) * 4;
      expect(Number.isFinite(out[itemBase])).toBe(true);
    }

    // Overflow-safe delta on non-quantised circumference & extreme ts0 = 1e305.
    expect(safeGhostDeltaS({ ts0: 0, s: 10 }, { ts0: 0, s: 34 }, 10_000.37)).toBeCloseTo(24, 3);
    expect(safeGhostDeltaS({ ts0: 1e305, s: 10 }, { ts0: 1e305, s: 25 }, 64_000)).toBeCloseTo(
      15,
      3,
    );
    const nonQuantRes = { instanceCount: 0 };
    packGhostInto(
      out,
      scratch,
      { ...ring, circumferenceM: 10_000.37 },
      { ts0: 0, s: 10, u: 0, h: 50 },
      0,
      0,
      25,
      false,
      { pos: { ts0: 0, s: 40, u: 0, h: 55 }, mode: 'pb' },
      nonQuantRes,
    );
    expect(nonQuantRes.instanceCount).toBe(1);
  });

  it('runs headlessly (zero WebGPU globals), falls back f16->f32, fast-skips empty/inactive, coalesces without ctx.encoder, deduplicates reducedMotion (0 B), and isolates destroy/OOM', async () => {
    const pass = createCraftGhostPass() as CraftGhostPass;

    // 1. f16 -> f32 compile fallback when f16 pipeline throws.
    const fb = makeFakeDevice({ hasF16: true });
    let pipeCalls = 0;
    (fb.device.createRenderPipeline as ReturnType<typeof vi.fn>).mockImplementation(
      (desc: GPURenderPipelineDescriptor) => {
        pipeCalls++;
        if (pipeCalls === 1) throw new Error('simulated f16 compile fail');
        return { label: desc.label };
      },
    );
    await pass.init(fb.device, debugRing());
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(fb.shaderCodes.length).toBe(2);
    expect(fb.shaderCodes[0]).toContain('enable f16;');
    expect(fb.shaderCodes[1]).not.toContain('enable f16;');
    pass.destroy();

    // 2. Normal f16 init (zero WebGPU globals!).
    const { device, buffers, writeBuffer } = makeFakeDevice({ hasF16: true });
    const ring = debugRing();
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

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
    expect(pass.lastUploadedBytes).toBe(96);
    expect(endSpy).toHaveBeenCalledTimes(1);

    // Steady-state reducedMotion uploads 0 bytes even as timeS advances, and coalesces without ctx.encoder!
    pass.setReducedMotion(true);
    const sharedDraw = vi.fn();
    const hifiCtx: HifiFrameContext = {
      ...(baseCtx as HifiFrameContext),
      colorView: undefined as unknown as GPUTextureView,
      encoder: undefined as unknown as GPUCommandEncoder,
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
    expect(pass.lastUploadedBytes).toBe(96);
    expect(sharedDraw).toHaveBeenCalledWith(4, 1);

    writeBuffer.mockClear();
    pass.encode({ ...hifiCtx, timeS: 99.5 });
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();
    pass.setReducedMotion(false);

    // Missing standalone beginRenderPass skips BEFORE writeBuffer!
    writeBuffer.mockClear();
    pass.encode({
      ...baseCtx,
      timeS: 44,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    expect(() => pass.encode(null as unknown as FrameContext)).not.toThrow();

    pass.destroy();
    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(buffers[0]?.destroyed).toBe(true);

    const oom = makeFakeDevice({ throwCreateBuffer: true });
    await expect(pass.init(oom.device, {} as RingSpec)).rejects.toThrow('OOM ghost uniforms');
  });

  it('specializes GG_HW_DEPTH=0/1 with greater-equal, applies 5-arg dynres viewports, and clears attachments on throw', async () => {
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
      passDescs[0]?.colorAttachments as Array<GPURenderPassColorAttachment | undefined> | undefined
    )?.[0];
    expect(attachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('packs GhostVOut varyings & craft/wake fragment shading into shader-f16 with ordered HDR clamp and zero h-suffix literals (#736)', () => {
    expect(CRAFT_GHOST_SHADER_WGSL).toContain('alias gg_vec2 = vec2<f32>;');
    expect(CRAFT_GHOST_SHADER_WGSL).toContain('alias gg_vec4 = vec4<f32>;');
    expect(CRAFT_GHOST_SHADER_F16_WGSL).toContain('alias gg_vec2 = vec2<f16>;');
    expect(CRAFT_GHOST_SHADER_F16_WGSL).toContain('alias gg_vec4 = vec4<f16>;');

    for (const src of [CRAFT_GHOST_SHADER_WGSL, CRAFT_GHOST_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('@location(0) uv: gg_vec2,');
      expect(noComments).toContain('@location(1) @interpolate(flat, either) kind: gg_f,');
      expect(noComments).toContain('@location(2) @interpolate(flat, either) ageBoost: gg_f,');
      expect(noComments).toContain('@location(3) @interpolate(flat, either) mode: gg_f,');
      expect(noComments).toContain('@location(4) @interpolate(flat, either) distFade: gg_f,');
      expect(noComments).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))');
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }
  });
});
