import { emptyViewState, PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  METEOR_MAX_STREAKS,
  METEOR_NODE_FLOATS,
  METEOR_STORAGE_FLOATS,
  METEOR_UNIFORM_FLOATS,
  METEOR_WCAG_MAX_RATE_HZ,
  packMeteorShowerInto,
} from './meteors.ts';
import createMeteorShowerPass, {
  flag,
  METEOR_SHOWER_PASS_ORDER,
  MeteorShowerPass,
} from './pass.ts';

describe('MeteorShowerPass (Node)', () => {
  it('auto-discovers cleanly behind ?flags=meteor-shower at PASS_ORDER.clouds + 40 (350)', () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'meteor-shower')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'meteor-shower')).toBe(true);
    const pass = createMeteorShowerPass();
    expect(pass.name).toBe('meteor-shower');
    expect(pass.order).toBe(METEOR_SHOWER_PASS_ORDER);
    expect(METEOR_SHOWER_PASS_ORDER).toBe(PASS_ORDER.clouds + 40);
    expect(METEOR_WCAG_MAX_RATE_HZ).toBeLessThanOrEqual(0.3);
  });

  it('skips vacuum and bright-noon frames, filters len2 <= 1e-8/NaN/out-of-range, and freezes reducedMotion', () => {
    const ring = debugRing();
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 100;
    view.u = 0;
    view.h = 40;

    const uniforms = new Float32Array(METEOR_UNIFORM_FLOATS);
    const storage = new Float32Array(METEOR_STORAGE_FLOATS);

    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    expect(packMeteorShowerInto(uniforms, storage, [], vacuumRing, view, 0, 5, false).reason).toBe(
      'vacuum',
    );
    expect(packMeteorShowerInto(uniforms, storage, [], ring, view, 0.92, 5, false).reason).toBe(
      'bright-noon',
    );
    expect(packMeteorShowerInto(uniforms, storage, [], ring, view, 0.1, 5, false).reason).toBe(
      'empty',
    );

    const packed = packMeteorShowerInto(
      uniforms,
      storage,
      [
        {
          // Degenerate zero-length direction must be skipped safely (len2 <= 1e-8)
          pos: { ts0: 0, s: 8_000, u: 0, h: 12_000 },
          dirS: 1e-6,
          dirU: 0,
          dirH: 0,
          lengthM: 6_000,
          widthM: 35,
          dropM: 350,
          intensity: 1,
          palette: 'bolide',
        },
        {
          // Out-of-range meteor (> 240 km) must be culled
          pos: { ts0: 0, s: 360_000, u: 0, h: 12_000 },
          dirS: 1,
          dirU: 0,
          dirH: -0.3,
          lengthM: 6_000,
          widthM: 35,
          dropM: 350,
          intensity: 1,
          palette: 'emerald',
        },
        {
          // NaN coordinates must be dropped
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 10_000 },
          dirS: 1,
          dirU: 0,
          dirH: -0.3,
          lengthM: 5_000,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'amber',
        },
        {
          // Valid emerald ablation streak in dusk sky
          pos: { ts0: 0, s: 18_000, u: -1_500, h: 8_500 },
          dirS: 0.85,
          dirU: 0.35,
          dirH: -0.39,
          lengthM: 9_000,
          widthM: 42,
          dropM: 450,
          intensity: 1.2,
          palette: 'emerald',
          phaseSeed: 0.7,
        },
      ],
      ring,
      view,
      0.15,
      9.4,
      true,
    );

    expect(packed.reason).toBe('ok');
    expect(packed.instances).toBe(1);
    expect(uniforms[0]).toBe(1);
    expect(uniforms[2]).toBe(1); // reducedMotion
    expect(uniforms[3]).toBe(0); // glideRateHz zeroed
    expect(storage[0]).toBeCloseTo(17_900, 3);
    expect(storage[8]).toBe(1); // emerald palette
    expect(storage[9]).toBe(450);

    const many = Array.from({ length: METEOR_MAX_STREAKS + 5 }, (_, idx) => ({
      pos: { ts0: 0, s: 2_000 + idx * 900, u: idx * 300, h: 7_500 },
      dirS: 0.9,
      dirU: 0.2,
      dirH: -0.35,
      lengthM: 8_000,
      widthM: 32,
      dropM: 300,
      intensity: 1.0,
      palette: 'bolide' as const,
    }));
    const capped = packMeteorShowerInto(uniforms, storage, many, ring, view, 0, 5.0, false);
    expect(capped.instances).toBe(METEOR_MAX_STREAKS);
    expect(uniforms[3]).toBeCloseTo(METEOR_WCAG_MAX_RATE_HZ, 5);
    expect(storage[(METEOR_MAX_STREAKS - 1) * METEOR_NODE_FLOATS + 3]).toBe(32);
  });

  it('skips cleanly when uninitialized and resets on idempotent destroy()', () => {
    const pass = new MeteorShowerPass();
    pass.setDaylight(0.2);
    pass.setNodes([
      {
        pos: { ts0: 0, s: 5_000, u: 0, h: 8_000 },
        dirS: 1,
        dirU: 0,
        dirH: -0.3,
        lengthM: 8_000,
        widthM: 30,
        dropM: 300,
        intensity: 1,
        palette: 'bolide',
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

      const pass = new MeteorShowerPass();
      const ring = debugRing();
      await pass.init(fakeDevice, ring);
      pass.setDaylight(0.05);
      pass.setNodes([
        {
          pos: { ts0: 0, s: 5_000, u: 0, h: 8_000 },
          dirS: 1,
          dirU: 0,
          dirH: -0.3,
          lengthM: 8_000,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'bolide',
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
      expect(writeLengths).toEqual([METEOR_UNIFORM_FLOATS, METEOR_NODE_FLOATS]);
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
});
