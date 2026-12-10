import { type FrameContext, fromAbsS, PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  createLandingBeaconPackScratch,
  evaluateLandingSlope,
  LANDING_BEACONS_UNIFORM_FLOATS,
  MAX_LANDING_BEACONS,
  packLandingBeaconsInto,
} from './beacons.ts';
import createLandingBeaconsPass, {
  flag,
  LANDING_BEACONS_PASS_ORDER,
  LANDING_BEACONS_SHADER_WGSL,
  type LandingBeaconsPass,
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
      if (opts.throwCreateBuffer) throw new Error('OOM beacons uniforms');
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

describe('LandingBeaconsPass (?flags=landing-beacons)', () => {
  it('auto-discovers cleanly, classifies terrain flatness, and packs seam-wrapping pads back-to-front', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'landing-beacons');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(LANDING_BEACONS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(LANDING_BEACONS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'landing-beacons')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'landing-beacons')).toBe(true);
    expect(LANDING_BEACONS_SHADER_WGSL).not.toContain('return normalize(');
    expect(LANDING_BEACONS_SHADER_WGSL).not.toContain('pow(');

    const ring = debugRing();
    const flat = evaluateLandingSlope(ring, 100, 0, () => 18);
    expect(flat.state).toBe('clear');
    expect(flat.slopeDeg).toBeCloseTo(0, 6);

    const steep = evaluateLandingSlope(ring, 100, 0, (s) => s * 0.5);
    expect(steep.state).toBe('steep');
    expect(steep.slopeDeg).toBeGreaterThan(20);

    const C = ring.circumferenceM;
    const camPos = fromAbsS(C - 20, C, 0, 50);
    const items = Array.from({ length: 24 }, (_, i) => ({
      pos: fromAbsS((i * 25) % C, C, 0, 18),
      radiusM: 12,
      slopeDeg: i % 3 === 0 ? 2 : 18,
      state: (i === 0 ? 'locked' : i % 3 === 0 ? 'clear' : 'steep') as 'clear' | 'steep' | 'locked',
    }));

    const out = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
    const scratch = createLandingBeaconPackScratch();
    const res = { instanceCount: 0 };
    packLandingBeaconsInto(out, scratch, ring, camPos, 0, 0, 10, true, items, res);
    expect(res.instanceCount).toBe(MAX_LANDING_BEACONS);
    expect(out[7]).toBe(1); // reducedMotion
  });

  it('fast-skips empty/inactive, coalesces sharedColorPass with 2 quads per beacon, and isolates destroy/OOM', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    try {
      const pass = createLandingBeaconsPass() as LandingBeaconsPass;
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

      pass.setBeacons([{ pos: { ts0: 0, s: 90, u: 0, h: 15 }, state: 'locked' }]);
      pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
      expect(pass.lastSkipReason).toBe('uninitialized');
      pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.lastSkipReason).toBe('uninitialized');
      expect(writeBuffer).not.toHaveBeenCalled();
      pass.setBeacons([]);

      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('empty');
      expect(writeBuffer).not.toHaveBeenCalled();

      pass.setBeacons([{ pos: { ts0: 0, s: 90, u: 0, h: 15 }, state: 'locked' }]);
      pass.setActive(false);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('inactive');

      pass.setActive(true);
      pass.encode(baseCtx);
      expect(pass.lastSkipReason).toBe('ok');
      expect(pass.lastInstanceCount).toBe(1);
      expect(drawCalls).toEqual([2]); // ring + vertical pillar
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
      expect(sharedDraw).toHaveBeenCalledWith(4, 2);

      expect(() => pass.encode(null as unknown as FrameContext)).not.toThrow();

      pass.destroy();
      pass.destroy();
      expect(buffers[0]?.destroyed).toBe(true);

      const oom = makeFakeDevice({ throwCreateBuffer: true });
      await expect(pass.init(oom.device, {} as RingSpec)).rejects.toThrow('OOM beacons uniforms');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
