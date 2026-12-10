import { emptyViewState, PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createSkyTrailsPass, { flag, SKY_TRAILS_PASS_ORDER, SkyTrailsPass } from './pass.ts';
import {
  packSkyTrailsInto,
  SKY_TRAIL_MAX_NODES,
  SKY_TRAIL_NODE_FLOATS,
  SKY_TRAIL_SHIMMER_HZ,
  SKY_TRAIL_STORAGE_FLOATS,
  SKY_TRAIL_UNIFORM_FLOATS,
} from './trails.ts';

describe('SkyTrailsPass (Node)', () => {
  it('auto-discovers cleanly behind ?flags=sky-trails at PASS_ORDER.clouds + 38 (348)', () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-trails')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-trails')).toBe(true);
    const pass = createSkyTrailsPass();
    expect(pass.name).toBe('sky-trails');
    expect(pass.order).toBe(SKY_TRAILS_PASS_ORDER);
    expect(SKY_TRAILS_PASS_ORDER).toBe(PASS_ORDER.clouds + 38);
    expect(SKY_TRAIL_SHIMMER_HZ).toBeLessThanOrEqual(0.3);
  });

  it('packs cargo & glider trails with ring-seam wrap, degenerate len2 <= 1e-8 filtering, and reducedMotion calm flags', () => {
    const ring = debugRing();
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 200;
    view.u = 50;
    view.h = 40;

    const uniforms = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
    const storage = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);

    const empty = packSkyTrailsInto(uniforms, storage, [], ring, view, 4.5, false);
    expect(empty.instances).toBe(0);
    expect(empty.reason).toBe('empty');

    const packed = packSkyTrailsInto(
      uniforms,
      storage,
      [
        {
          // Degenerate zero-length tangent must be skipped safely (len2 <= 1e-8)
          pos: { ts0: 0, s: 1_000, u: 100, h: 4_000 },
          tanS: 1e-6,
          tanU: 0,
          tanH: 0,
          lengthM: 12_000,
          widthM: 40,
          curveU: 300,
          intensity: 1,
          kind: 'cargo',
        },
        {
          // Out-of-range node (> 220 km) must be culled
          pos: { ts0: 0, s: 320_000, u: 0, h: 8_000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 20_000,
          widthM: 60,
          curveU: 0,
          intensity: 1,
          kind: 'cargo',
        },
        {
          // NaN position must be skipped cleanly
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 2_000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 8_000,
          widthM: 24,
          curveU: 150,
          intensity: 1,
          kind: 'glider',
        },
        {
          // Valid glider vapor arc
          pos: { ts0: 0, s: 12_000, u: -1_200, h: 2_200 },
          tanS: 0.96,
          tanU: 0.28,
          tanH: 0,
          lengthM: 9_000,
          widthM: 28,
          curveU: -420,
          intensity: 0.9,
          kind: 'glider',
          phaseSeed: 1.25,
        },
      ],
      ring,
      view,
      12.4,
      true,
    );

    expect(packed.reason).toBe('ok');
    expect(packed.instances).toBe(1);
    expect(uniforms[0]).toBe(1);
    expect(uniforms[2]).toBe(1); // reducedMotion
    expect(uniforms[3]).toBe(0); // shimmerHz zeroed on reducedMotion
    expect(storage[0]).toBeCloseTo(11_800, 3);
    expect(storage[1]).toBeCloseTo(-1_250, 3);
    expect(storage[8]).toBe(1); // glider kind
    expect(storage[9]).toBe(-420);

    // Caps at SKY_TRAIL_MAX_NODES
    const many = Array.from({ length: SKY_TRAIL_MAX_NODES + 6 }, (_, idx) => ({
      pos: { ts0: 0, s: 1_500 + idx * 500, u: idx * 200, h: 4_000 + idx * 100 },
      tanS: 1,
      tanU: 0.1,
      tanH: 0,
      lengthM: 10_000,
      widthM: 45,
      curveU: 250,
      intensity: 0.95,
      kind: (idx % 2 === 0 ? 'cargo' : 'glider') as 'cargo' | 'glider',
    }));
    const capped = packSkyTrailsInto(uniforms, storage, many, ring, view, 5.0, false);
    expect(capped.instances).toBe(SKY_TRAIL_MAX_NODES);
    expect(uniforms[3]).toBeCloseTo(SKY_TRAIL_SHIMMER_HZ, 5);
    expect(storage[(SKY_TRAIL_MAX_NODES - 1) * SKY_TRAIL_NODE_FLOATS + 7]).toBeCloseTo(0.95, 5);
  });

  it('safely skips uninitialized encode and resets cleanly on idempotent destroy()', () => {
    const pass = new SkyTrailsPass();
    pass.setNodes([
      {
        pos: { ts0: 0, s: 2_000, u: 0, h: 3_000 },
        tanS: 1,
        tanU: 0,
        tanH: 0,
        lengthM: 12_000,
        widthM: 40,
        curveU: 200,
        intensity: 1,
        kind: 'cargo',
      },
    ]);
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);

    pass.destroy();
    pass.destroy();
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('uploads only active instance storage floats and applies 5-arg dynamic resolution viewports', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 };

    try {
      const writeLengths: number[] = [];
      const viewports: Array<[number, number, number, number]> = [];
      const rpMock = {
        setViewport: (x: number, y: number, w: number, h: number) => viewports.push([x, y, w, h]),
        setScissorRect: () => {},
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      };
      const fakeDevice = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer: (
            _buf: unknown,
            _off: number,
            data: Float32Array,
            _dOff?: number,
            size?: number,
          ) => {
            writeLengths.push(size ?? data.length);
          },
        },
      } as unknown as GPUDevice;

      const pass = new SkyTrailsPass();
      const ring = debugRing();
      await pass.init(fakeDevice, ring);
      pass.setNodes([
        {
          pos: { ts0: 0, s: 5_000, u: 0, h: 8_000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 8_000,
          widthM: 60,
          curveU: 200,
          intensity: 1,
          kind: 'cargo',
        },
      ]);

      const encoder = { beginRenderPass: () => rpMock } as unknown as GPUCommandEncoder;
      pass.encode({
        device: fakeDevice,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.2, fovRad: 1, timeS: 10 } as never,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: { internalWidth: 640, internalHeight: 360 } as never,
      } as never);
      expect(pass.lastInstanceCount).toBe(1);
      expect(writeLengths).toEqual([SKY_TRAIL_UNIFORM_FLOATS, SKY_TRAIL_NODE_FLOATS]);
      expect(viewports.at(-1)).toEqual([0, 0, 640, 360]);

      // Invalid internal dims fall back cleanly to ctx.width/ctx.height inside sharedColorPass.
      pass.encode({
        device: fakeDevice,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.2, fovRad: 1, timeS: 10 } as never,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: { internalWidth: 0, internalHeight: Number.NaN } as never,
        sharedColorPass: { encoder: rpMock, hasDepth: false, hasReadOnlyDepth: false },
      } as never);
      expect(pass.lastCoalesced).toBe(true);
      expect(viewports.at(-1)).toEqual([0, 0, 1280, 720]);
      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('specializes ST_HW_DEPTH greater-equal ro-depth pipeline and skips bad standalone encoders before writeBuffer', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 };

    try {
      const pipeDescs: GPURenderPipelineDescriptor[] = [];
      const setPipes: unknown[] = [];
      let writeCalls = 0;
      const rpMock = {
        setViewport: () => {},
        setScissorRect: () => {},
        setPipeline: (p: unknown) => setPipes.push(p),
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      };
      const fakeDevice = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
          pipeDescs.push(desc);
          return { label: desc.label };
        },
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer: () => {
            writeCalls++;
          },
        },
      } as unknown as GPUDevice;

      const pass = new SkyTrailsPass();
      const ring = debugRing();
      await pass.init(fakeDevice, ring);
      expect(pipeDescs.length).toBe(2);
      expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
      expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);
      expect(pipeDescs[1]?.vertex?.constants).toEqual({ ST_HW_DEPTH: 1 });
      expect(pipeDescs[1]?.fragment?.constants).toEqual({ ST_HW_DEPTH: 1 });

      pass.setNodes([
        {
          pos: { ts0: 0, s: 5_000, u: 0, h: 8_000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 8_000,
          widthM: 60,
          curveU: 200,
          intensity: 1,
          kind: 'cargo',
        },
      ]);

      // Invalid standalone encoder skips cleanly before queue.writeBuffer
      pass.encode({
        device: fakeDevice,
        encoder: {} as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.2, fovRad: 1, timeS: 10 } as never,
        ring,
        timeS: 10,
        quality: 'high',
        width: 1280,
        height: 720,
      } as never);
      expect(pass.lastSkipReason).toBe('uninitialized');
      expect(writeCalls).toBe(0);

      // Read-only depth shared pass binds the HW-Z ro-depth pipeline
      pass.encode({
        device: fakeDevice,
        encoder: {} as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.2, fovRad: 1, timeS: 10 } as never,
        ring,
        timeS: 10,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: { encoder: rpMock, hasDepth: true, hasReadOnlyDepth: true },
      } as never);
      expect(pass.lastCoalesced).toBe(true);
      expect(writeCalls).toBe(2);
      expect((setPipes[0] as { label?: string })?.label).toBe('sky-trails (ro-depth)');
      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });
});
