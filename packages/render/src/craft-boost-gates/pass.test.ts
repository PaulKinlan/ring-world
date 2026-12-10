import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createCraftBoostGatesPass, {
  buildCraftBoostGatesWgsl,
  CRAFT_BOOST_GATES_PASS_ORDER,
  CRAFT_BOOST_GATES_SHADER_F16_WGSL,
  CRAFT_BOOST_GATES_SHADER_WGSL,
  type CraftBoostGatesPass,
  flag,
} from './pass.ts';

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
      if (opts.throwCreateBuffer) throw new Error('OOM uniforms');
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

describe('CraftBoostGatesPass (?flags=craft-boost-gates)', () => {
  it('auto-discovers cleanly behind ?flags=craft-boost-gates and keeps WGSL safe', () => {
    const all = [{ id: 'craft-boost-gates', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft-boost-gates');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_BOOST_GATES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_BOOST_GATES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-boost-gates')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-boost-gates')).toBe(
      true,
    );
    expect(CRAFT_BOOST_GATES_SHADER_WGSL).not.toContain('return normalize(');
    expect(CRAFT_BOOST_GATES_SHADER_WGSL).not.toContain('pow(');
    expect(CRAFT_BOOST_GATES_SHADER_WGSL).not.toContain('enable f16;');
    expect(buildCraftBoostGatesWgsl(false)).toBe(CRAFT_BOOST_GATES_SHADER_WGSL);
    expect(buildCraftBoostGatesWgsl(true)).toContain('enable f16;');
    expect(buildCraftBoostGatesWgsl(true)).toContain('alias gf16 = f16;');
  });

  it('fast-skips with 0 GPU work when empty/inactive, coalesces sharedColorPass, and isolates try/finally + OOM destroy', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    try {
      const pass = createCraftBoostGatesPass() as CraftBoostGatesPass;
      const { device, buffers, writeBuffer } = makeFakeDevice();
      const ring = debugRing();
      await pass.init(device, ring);

      const drawCalls: number[] = [];
      const endSpy = vi.fn();
      const setViewportSpy = vi.fn();
      const setScissorSpy = vi.fn();
      const baseCtx = {
        device,
        encoder: {
          beginRenderPass: () => ({
            setViewport: setViewportSpy,
            setScissorRect: setScissorSpy,
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: (_v: number, inst: number) => drawCalls.push(inst),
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

      // Missing depthView or frameUniforms skips before any writeBuffer.
      pass.setBoostGates([{ pos: { ts0: 0, s: 120, u: 0, h: 65 }, radiusM: 18, state: 'next' }]);
      pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
      expect(pass.lastSkipReason).toBe('uninitialized');
      pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.lastSkipReason).toBe('uninitialized');
      expect(writeBuffer).not.toHaveBeenCalled();

      // 1. Empty gates list skips with 0 buffer writes and 0 draws.
      pass.setBoostGates([]);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('empty');
      expect(writeBuffer).not.toHaveBeenCalled();

      // 2. Inactive flag mutes draw cleanly.
      pass.setBoostGates([{ pos: { ts0: 0, s: 120, u: 0, h: 65 }, radiusM: 18, state: 'next' }]);
      pass.setActive(false);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('inactive');
      expect(writeBuffer).not.toHaveBeenCalled();

      // 3. Active standalone draw + coalesced sharedColorPass draw.
      pass.setActive(true);
      pass.setReducedMotion(true);
      expect(pass.reducedMotion).toBe(true);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('ok');
      expect(pass.lastInstanceCount).toBe(1);
      expect(pass.lastCoalesced).toBe(false);
      expect(setViewportSpy).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(setScissorSpy).toHaveBeenCalledWith(0, 0, 1280, 720);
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

      // 4. Null/throwing beginRenderPass guards cleanly via try/finally.
      expect(() => pass.encode(null as unknown as FrameContext)).not.toThrow();

      // 5. Idempotent destroy releases uniform buffer strictly once.
      pass.destroy();
      pass.destroy();
      expect(buffers[0]?.destroyed).toBe(true);

      // 6. OOM during createBuffer cleans up cleanly and rejects.
      const oom = makeFakeDevice({ throwCreateBuffer: true });
      await expect(pass.init(oom.device, {} as RingSpec)).rejects.toThrow('OOM uniforms');
      expect(pass.lastSkipReason).toBe('uninitialized');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards missing colorView or beginRenderPass before writeBuffer and tracks usingF16 cleanup', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    try {
      const { device, writeBuffer } = makeFakeDevice();
      (device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
      const pass = createCraftBoostGatesPass() as CraftBoostGatesPass;
      await pass.init(device, debugRing());
      expect(pass.usingF16).toBe(true);
      pass.setBoostGates([{ pos: { ts0: 0, s: 120, u: 0, h: 65 }, radiusM: 18, state: 'next' }]);

      const incompleteCtx = {
        device,
        encoder: {} as unknown as GPUCommandEncoder,
        colorView: undefined as unknown as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
      } as unknown as FrameContext;

      pass.encode(incompleteCtx);
      expect(pass.lastSkipReason).toBe('uninitialized');
      expect(writeBuffer).not.toHaveBeenCalled();

      pass.destroy();
      expect(pass.usingF16).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs without WebGPU globals, removes discard for Early-Z, clamps HDR in f32, and uploads 0 bytes on steady-state reducedMotion', async () => {
    vi.unstubAllGlobals();
    expect(CRAFT_BOOST_GATES_SHADER_F16_WGSL).toBe(buildCraftBoostGatesWgsl(true));
    expect(CRAFT_BOOST_GATES_SHADER_WGSL).not.toContain('discard;');
    expect(CRAFT_BOOST_GATES_SHADER_WGSL).toContain('fn clampBoostGateHdr(');
    expect(CRAFT_BOOST_GATES_SHADER_F16_WGSL).not.toContain('discard;');

    const { device, writeBuffer } = makeFakeDevice();
    (device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const pass = createCraftBoostGatesPass() as CraftBoostGatesPass;
    await pass.init(device, debugRing());
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    pass.setReducedMotion(true);
    pass.setBoostGates([{ pos: { ts0: 0, s: 120, u: 0, h: 65 }, radiusM: 18, state: 'next' }]);
    const sharedDraw = vi.fn();
    const ctx = {
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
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
    } as unknown as HifiFrameContext;

    // Frame 1 uploads uniforms; Frame 2 at timeS=5000 draws with 0 bytes uploaded.
    pass.encode(ctx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...ctx, timeS: 5000 } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(sharedDraw).toHaveBeenCalledTimes(2);

    // Disabling reducedMotion immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({ ...ctx, timeS: 5001 } as unknown as HifiFrameContext);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
