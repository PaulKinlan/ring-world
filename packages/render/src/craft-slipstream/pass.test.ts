import { type FrameContext, PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import * as localPassModule from './pass.ts';
import createCraftSlipstreamPass, {
  buildCraftSlipstreamShaderWgsl,
  CRAFT_SLIPSTREAM_PASS_ORDER,
  CRAFT_SLIPSTREAM_SHADER_F16_WGSL,
  CRAFT_SLIPSTREAM_SHADER_WGSL,
  type CraftSlipstreamPass,
  flag,
} from './pass.ts';
import {
  CRAFT_SLIPSTREAM_MAX_HDR,
  CRAFT_SLIPSTREAM_STORAGE_FLOATS,
  CRAFT_SLIPSTREAM_UNIFORM_FLOATS,
  MAX_SLIPSTREAM_NODES,
  packCraftSlipstreamInto,
  SLIPSTREAM_ELEMENTS_PER_NODE,
  safeSlipstreamDeltaS,
} from './slipstream.ts';

describe('CraftSlipstreamPass (Node unit)', () => {
  it('registers behind ?flags=craft-slipstream at order 346 between clouds and resolve', () => {
    const all = [{ id: 'craft-slipstream', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft-slipstream');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_SLIPSTREAM_PASS_ORDER).toBe(PASS_ORDER.clouds + 36);
    expect(CRAFT_SLIPSTREAM_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-slipstream')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-slipstream')).toBe(true);
  });

  it('packs seam-wrapped cylindrical slipstream nodes, skips stationary/vacuum, and enforces WCAG shimmer & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
    const storage = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);

    const nodes = [
      {
        pos: { ts0: 0, s: 20, u: 0, h: 60 },
        velS: 90,
        velU: 10,
        velH: 2,
        rollRad: 0.25,
        widthM: 5.5,
        lengthM: 60,
        intensity: 0.9,
        boostFactor: 0.8,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 50 },
        velS: 40,
        velU: 0,
        velH: 0,
        rollRad: 0,
        widthM: 4,
        lengthM: 30,
        intensity: 0.8,
        boostFactor: 0,
      },
    ];

    expect(
      packCraftSlipstreamInto(
        uniforms,
        storage,
        nodes,
        ring,
        { ts0: 0, s: 0, u: 0, h: 55 },
        { tier: 'flycycle', speedMps: 0.4, boostActive: false },
        5,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'stationary' });

    expect(
      packCraftSlipstreamInto(
        uniforms,
        storage,
        nodes,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 0, s: 0, u: 0, h: 55 },
        { tier: 'flycycle', speedMps: 90, boostActive: false },
        5,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });

    const seamRes = packCraftSlipstreamInto(
      uniforms,
      storage,
      nodes,
      ring,
      { ts0: 0, s: C - 15, u: 0, h: 55 },
      { tier: 'ship', speedMps: 420, boostActive: true },
      12,
      true,
    );
    expect(seamRes).toEqual({ instances: SLIPSTREAM_ELEMENTS_PER_NODE, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(35, 2);
    expect(uniforms[1]).toBe(0); // reducedMotion freezes animTimeS to 0 for 0-byte upload dedup
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Non-quantised circumference & extreme ts0 never throw in safeSlipstreamDeltaS.
    const nonQuantRing = { ...ring, circumferenceM: 20_106, radiusM: 3_200 };
    expect(
      safeSlipstreamDeltaS(
        { ts0: 1e15, s: 20_096, u: 0, h: 55 },
        { ts0: 1e15, s: 10, u: 0, h: 55 },
        nonQuantRing.circumferenceM,
      ),
    ).toBeCloseTo(20, 3);
    const outScratch = { instances: 0, reason: 'empty' as const };
    const nonQuantRes = packCraftSlipstreamInto(
      uniforms,
      storage,
      nodes,
      nonQuantRing,
      { ts0: 0, s: 20_096, u: 0, h: 55 },
      { tier: 'ship', speedMps: 420, boostActive: true },
      43_200,
      true,
      outScratch,
    );
    expect(nonQuantRes).toBe(outScratch);
    expect(nonQuantRes.reason).toBe('ok');
    expect(uniforms[1]).toBe(0);

    const many = Array.from({ length: MAX_SLIPSTREAM_NODES + 4 }, (_, i) => ({
      pos: { ts0: 0, s: i * 15, u: 0, h: 60 },
      velS: 120,
      velU: 0,
      velH: 0,
      rollRad: 0.1,
      widthM: 6,
      lengthM: 50,
      intensity: 0.85,
      boostFactor: 1,
    }));
    const capped = packCraftSlipstreamInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 60 },
      { tier: 'ship', speedMps: 500, boostActive: true },
      12,
      false,
    );
    expect(capped.instances).toBe(MAX_SLIPSTREAM_NODES * SLIPSTREAM_ELEMENTS_PER_NODE);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.31);
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    expect(CRAFT_SLIPSTREAM_MAX_HDR).toBe(2.5);
    expect(buildCraftSlipstreamShaderWgsl(false)).toBe(CRAFT_SLIPSTREAM_SHADER_WGSL);
    expect(buildCraftSlipstreamShaderWgsl(true)).toBe(CRAFT_SLIPSTREAM_SHADER_F16_WGSL);
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).not.toContain('enable f16;');
    expect(CRAFT_SLIPSTREAM_SHADER_F16_WGSL).toContain('enable f16;');
    for (const src of [CRAFT_SLIPSTREAM_SHADER_WGSL, CRAFT_SLIPSTREAM_SHADER_F16_WGSL]) {
      expect(src).toContain('override CS_HW_DEPTH: bool = false;');
      expect(src).toContain('fn clampCraftSlipstreamHdr(');
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).toContain('textureLoad(depthTex');
      expect(src).toContain('fn fs(');
      expect(src).not.toContain('discard;');
    }

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setNodes(null as never);
    pass.setCraftState(null);
    pass.destroy();
    pass.destroy();

    const ring = debugRing();
    let triggerResolve: () => void = () => {};
    const fakeDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;

    const initPromise = pass.init(fakeDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('specializes CS_HW_DEPTH=0/1 with greater-equal, applies 5-arg dynres viewports, and clears attachments on throw', async () => {
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const passDescs: GPURenderPassDescriptor[] = [];
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    await pass.init(device, ring);

    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.fragment?.constants?.CS_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.fragment?.constants?.CS_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.depthStencil).toEqual({
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    pass.setCraftState({ tier: 'ship', speedMps: 300, boostActive: true });
    pass.setNodes([
      {
        pos: { ts0: 0, s: 40, u: 0, h: 55 },
        velS: 120,
        velU: 4,
        velH: 0,
        rollRad: 0.1,
        widthM: 8,
        lengthM: 60,
        intensity: 1,
        boostFactor: 1,
      },
    ]);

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
      timeS: 4,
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

  it('guards standalone missing colorView/beginRenderPass before queue.writeBuffer', async () => {
    const writeMock = vi.fn();
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer: writeMock },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    await pass.init(device, ring);
    pass.setCraftState({ tier: 'ship', speedMps: 300, boostActive: true });
    pass.setNodes([
      {
        pos: { ts0: 0, s: 40, u: 0, h: 55 },
        velS: 120,
        velU: 4,
        velH: 0,
        rollRad: 0.1,
        widthM: 8,
        lengthM: 60,
        intensity: 1,
        boostFactor: 1,
      },
    ]);

    const baseCtx = {
      device,
      encoder: { beginRenderPass: vi.fn() },
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 4,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
    };

    pass.encode(baseCtx as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeMock).not.toHaveBeenCalled();

    pass.encode({ ...baseCtx, colorView: {} as GPUTextureView, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeMock).not.toHaveBeenCalled();

    // Coalesced sharedColorPass works even when standalone ctx.encoder is undefined,
    // and steady-state reducedMotion deduplicates BOTH uniform & storage uploads -> 0 bytes!
    const sharedDraw = vi.fn();
    const coalCtx = {
      ...baseCtx,
      encoder: undefined,
      colorView: undefined,
      sharedColorPass: {
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    };
    pass.setReducedMotion(true);
    pass.encode(coalCtx as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeMock.mock.calls.length;
    pass.encode({ ...coalCtx, timeS: 999.5 } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeMock).toHaveBeenCalledTimes(writesAfterFirst);
    pass.destroy();

    // shader-f16 pipeline compile failure falls back cleanly to f32 without leaking buffers.
    let fbCode = '';
    let fbDestroyed = 0;
    const fbDevice = {
      ...device,
      features: new Set<string>(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        fbCode = d.code;
        return {};
      },
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        if (fbCode.includes('enable f16;')) {
          throw new Error('simulated f16 failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({
        destroy: () => {
          fbDestroyed++;
        },
      }),
    } as unknown as GPUDevice;
    const fbPass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    await fbPass.init(fbDevice, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.destroy();
    expect(fbDestroyed).toBe(2);
  });

  it('packs slipstream VOut varyings & Mach-ring/ribbon ALU into shader-f16 with hue-preserving tint clamp and zero h-suffix literals (#736)', () => {
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).toContain('alias cs_vec2 = vec2<f32>;');
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).toContain('alias cs_vec4 = vec4<f32>;');
    expect(CRAFT_SLIPSTREAM_SHADER_F16_WGSL).toContain('alias cs_vec2 = vec2<f16>;');
    expect(CRAFT_SLIPSTREAM_SHADER_F16_WGSL).toContain('alias cs_vec4 = vec4<f16>;');

    for (const src of [CRAFT_SLIPSTREAM_SHADER_WGSL, CRAFT_SLIPSTREAM_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('@location(0) uv: cs_vec2,');
      expect(noComments).toContain('@location(1) color: cs_vec3,');
      expect(noComments).toContain('@location(2) @interpolate(flat, either) mode: cs_f,');
      expect(noComments).toContain('fn csSafeF16Vec3(rgb: vec3<f32>, maxVal: f32) -> cs_vec3');
      expect(noComments).toContain(
        'fn csPalette(tierId: f32, isBoostRing: bool, axialFrac: cs_f) -> cs_vec3',
      );
      expect(noComments).not.toMatch(/\b([A-Za-z_]\w*(?:\.\w+)?)\s*==\s*\1\b/);
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }
  });
});
