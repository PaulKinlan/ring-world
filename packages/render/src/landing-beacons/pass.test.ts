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
  LANDING_BEACONS_SHADER_F16_WGSL,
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

  it('wires VERTEX|FRAGMENT depthTex BGL, pure-f32 fallback + LB_HW_DEPTH Early-Z, sequential init abort, 5-arg viewports, pre-write guards, and throw cleanup', async () => {
    expect(LANDING_BEACONS_SHADER_WGSL).not.toContain('enable f16;');
    expect(LANDING_BEACONS_SHADER_WGSL).toContain('override LB_HW_DEPTH: bool = false;');
    expect(LANDING_BEACONS_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(LANDING_BEACONS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(LANDING_BEACONS_SHADER_F16_WGSL).not.toContain('return normalize(');
    expect(LANDING_BEACONS_SHADER_F16_WGSL).not.toContain('pow(');

    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    let writeCount = 0;
    let lastPassDesc: GPURenderPassDescriptor | null = null;
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    let rpViewport: number[] | null = null;
    let rpScissor: number[] | null = null;
    let rpEndCount = 0;
    let throwOnDraw = false;
    let drawnPipe: GPURenderPipeline | null = null;
    const readDrawnLabel = () => (drawnPipe as GPURenderPipeline | null)?.label;

    const rpEnc = {
      setViewport(x: number, y: number, w: number, h: number) {
        rpViewport = [x, y, w, h];
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        rpScissor = [x, y, w, h];
      },
      setPipeline(p: GPURenderPipeline) {
        drawnPipe = p;
      },
      setBindGroup() {},
      draw() {
        if (throwOnDraw) throw new Error('boom-lb-draw');
      },
      end() {
        rpEndCount++;
      },
    } as unknown as GPURenderPassEncoder;

    const pendingResolves: Array<(p: GPURenderPipeline) => void> = [];
    let deferAsync = false;
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule() {
        return {} as GPUShaderModule;
      },
      createBindGroupLayout(d: GPUBindGroupLayoutDescriptor) {
        bglEntries.push([...d.entries]);
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout() {
        return {} as GPUPipelineLayout;
      },
      createRenderPipelineAsync(d: GPURenderPipelineDescriptor) {
        pipeDescs.push(d);
        if (deferAsync) {
          return new Promise<GPURenderPipeline>((resolve) => {
            pendingResolves.push(resolve);
          });
        }
        return Promise.resolve({ label: d.label } as unknown as GPURenderPipeline);
      },
      createBuffer() {
        return { destroy() {} } as unknown as GPUBuffer;
      },
      createBindGroup() {
        return {} as GPUBindGroup;
      },
      queue: {
        writeBuffer() {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createLandingBeaconsPass() as LandingBeaconsPass;
    const ring = debugRing();
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(bglEntries).toHaveLength(1);
    expect((bglEntries[0]?.find((e) => e.binding === 2)?.visibility ?? 0) & 0x3).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ LB_HW_DEPTH: 0 });
    expect(pipeDescs[1]?.vertex.constants).toEqual({ LB_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    pass.setBeacons([{ pos: { ts0: 0, s: 90, u: 0, h: 15 }, state: 'locked' }]);

    const baseCtx = {
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
      width: 640,
      height: 360,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass(d: GPURenderPassDescriptor) {
          lastPassDesc = d;
          return rpEnc;
        },
      } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 320, internalHeight: 180 },
    } as unknown as FrameContext;

    pass.encode(baseCtx);
    expect(readDrawnLabel()).toBe('landing-beacons (ro-depth)');
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

    pass.encode({ ...baseCtx, targets: { internalWidth: Number.NaN, internalHeight: 0 } } as never);
    expect(rpViewport).toEqual([0, 0, 640, 360]);

    let sharedVp: number[] | null = null;
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      targets: { internalWidth: 0, internalHeight: Number.NaN },
      sharedColorPass: {
        hasDepth: true,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport(x: number, y: number, w: number, h: number) {
            sharedVp = [x, y, w, h];
          },
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
        },
      },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedVp).toEqual([0, 0, 640, 360]);

    const writesBeforeGuard = writeCount;
    pass.encode({ ...baseCtx, frameUniforms: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...baseCtx, colorView: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...baseCtx, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(writesBeforeGuard);

    throwOnDraw = true;
    const endsBefore = rpEndCount;
    expect(() => pass.encode(baseCtx)).toThrow('boom-lb-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();

    deferAsync = true;
    const countBeforeAbort = pipeDescs.length;
    const pAbort = pass.init(device, ring);
    pass.destroy();
    pendingResolves.shift()?.({ label: 'stale' } as unknown as GPURenderPipeline);
    await pAbort;
    expect(pipeDescs.length).toBe(countBeforeAbort + 1);
  });
});
