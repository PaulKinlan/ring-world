import { emptyViewState, PASS_ORDER, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  isMeteorBlockedByOneillHull,
  METEOR_MAX_STREAKS,
  METEOR_NODE_FLOATS,
  METEOR_SHOWER_HDR_CAP,
  METEOR_STORAGE_FLOATS,
  METEOR_UNIFORM_FLOATS,
  METEOR_WCAG_MAX_RATE_HZ,
  meteorShowerOneillBandPairCount,
  packMeteorShowerInto,
  safeMeteorShowerDeltaS,
  wrapMeteorShowerAbsS,
} from './meteors.ts';
import * as localPassModule from './pass.ts';
import createMeteorShowerPass, {
  buildMeteorShowerShaderWgsl,
  flag,
  METEOR_SHOWER_PASS_ORDER,
  METEOR_SHOWER_SHADER_F16_WGSL,
  METEOR_SHOWER_SHADER_WGSL,
  MeteorShowerPass,
} from './pass.ts';

describe('MeteorShowerPass (Node)', () => {
  it('auto-discovers cleanly behind ?flags=meteor-shower at PASS_ORDER.clouds + 40 (350)', () => {
    const all = [{ id: 'meteor-shower', module: localPassModule }] satisfies PassEntry[];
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
    expect(uniforms[1]).toBe(0); // timeS frozen to 0 under reducedMotion
    expect(uniforms[2]).toBe(1); // reducedMotion
    expect(uniforms[3]).toBe(0); // glideRateHz zeroed
    expect(uniforms[10]).toBeCloseTo(METEOR_SHOWER_HDR_CAP, 5);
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

  it('composes f16 and f32 WGSL cleanly with zero pow(), zero derivatives, no meta: field, and strictly ordered smoothstep bounds', () => {
    const f32Wgsl = buildMeteorShowerShaderWgsl(false);
    const f16Wgsl = buildMeteorShowerShaderWgsl(true);
    expect(f32Wgsl).toBe(METEOR_SHOWER_SHADER_WGSL);
    expect(f16Wgsl).toBe(METEOR_SHOWER_SHADER_F16_WGSL);

    expect(f32Wgsl).toContain('alias msf16 = f32;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias msf16 = f16;');
    expect(f16Wgsl).toContain('alias msvec3 = vec3<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).toContain('fn clampMeteorShowerHdr(');
      expect(src).toContain('safeCap / max(peak, 1e-6)');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      const smoothsteps = [
        ...src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(6);
      for (const m of smoothsteps) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('respects O-Neill Option A enclosed hulls and Option B even 6 / odd 3 glass window strips across multi-tile absS', () => {
    const base = debugRing();
    const circM = 192_000;
    const openRing = { ...base, circumferenceM: circM, ends: 'rim' as const };
    const optionA = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 1 };
    const optionBEven = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 6 };
    const optionBOdd = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 3 };

    // Multi-tile positions: ts0 > 0 exercises absS(pos) + floorMod wrap math.
    const landAbsS = Math.round(circM * 0.08);
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 6_000 };

    const winAbsS = Math.round(circM * 0.25);
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winPos = { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M, u: 0, h: 6_000 };

    expect(isMeteorBlockedByOneillHull(openRing, landPos)).toBe(false);
    expect(isMeteorBlockedByOneillHull(openRing, winPos)).toBe(false);

    expect(isMeteorBlockedByOneillHull(optionA, landPos)).toBe(true);
    expect(isMeteorBlockedByOneillHull(optionA, winPos)).toBe(true);

    for (const optB of [optionBEven, optionBOdd]) {
      expect(isMeteorBlockedByOneillHull(optB, landPos)).toBe(true);
      expect(isMeteorBlockedByOneillHull(optB, winPos)).toBe(false);
    }

    const view = emptyViewState();
    view.ts0 = landTs0;
    view.s = landPos.s;
    view.u = 0;
    view.h = 40;
    const uniforms = new Float32Array(METEOR_UNIFORM_FLOATS);
    const storage = new Float32Array(METEOR_STORAGE_FLOATS);
    const makeStreak = (pos: { ts0: number; s: number; u: number; h: number }) => ({
      pos,
      dirS: 0.85,
      dirU: 0.25,
      dirH: -0.45,
      lengthM: 8_000,
      widthM: 36,
      dropM: 360,
      intensity: 1.1,
      palette: 'bolide' as const,
    });

    // Option A blocks all meteors -> skip reason 'oneill-hull'.
    const resA = packMeteorShowerInto(
      uniforms,
      storage,
      [makeStreak(landPos), makeStreak(winPos)],
      optionA,
      view,
      0.05,
      12.0,
      false,
    );
    expect(resA.instances).toBe(0);
    expect(resA.reason).toBe('oneill-hull');

    // Option B (even 6 and odd 3) blocks Land Strip meteors and packs Window Strip meteors.
    for (const optB of [optionBEven, optionBOdd]) {
      const onlyLand = packMeteorShowerInto(
        uniforms,
        storage,
        [makeStreak(landPos)],
        optB,
        view,
        0.05,
        12.0,
        false,
      );
      expect(onlyLand.instances).toBe(0);
      expect(onlyLand.reason).toBe('oneill-hull');

      const mixed = packMeteorShowerInto(
        uniforms,
        storage,
        [makeStreak(landPos), makeStreak(winPos)],
        optB,
        view,
        0.05,
        12.0,
        false,
      );
      expect(mixed.instances).toBe(1);
      expect(mixed.reason).toBe('ok');
    }

    // Defaulted `oneill-banded-v1` (bands omitted) defaults to 3 pairs, caps at 12, Option A -> 0
    expect(
      meteorShowerOneillBandPairCount({
        ...optionBEven,
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(meteorShowerOneillBandPairCount({ ...optionBEven, bands: 30 })).toBe(12);
    expect(meteorShowerOneillBandPairCount(optionA)).toBe(0);

    // Overflow-safe wrapMeteorShowerAbsS / safeMeteorShowerDeltaS stay finite at extreme ts0 and normalize -0 -> 0
    const extremeS = wrapMeteorShowerAbsS({ ts0: 1e305, s: 120.5 }, circM);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circM);
    expect(Object.is(wrapMeteorShowerAbsS({ ts0: 0, s: -0 }, circM), 0)).toBe(true);
    expect(safeMeteorShowerDeltaS({ ts0: 1e305, s: 0 }, { ts0: 1e305, s: 250 }, circM)).toBeCloseTo(
      250,
      4,
    );
  });

  it('tracks shader-f16 activation, f32 fallback, and resets usingF16/lastUsedF16 on destroy()', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 };

    try {
      const codes: string[] = [];
      const makeDevice = (hasF16: boolean) =>
        ({
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createShaderModule: (desc: { code: string }) => {
            codes.push(desc.code);
            return {};
          },
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createRenderPipelineAsync: async () => ({}),
          createBuffer: () => ({ destroy: () => {} }),
          createBindGroup: () => ({}),
          queue: { writeBuffer: () => {} },
        }) as unknown as GPUDevice;

      const pass = new MeteorShowerPass();
      const ring = debugRing();

      await pass.init(makeDevice(true), ring);
      expect(pass.usingF16).toBe(true);
      expect(pass.lastUsedF16).toBe(true);
      expect(codes[0]).toContain('enable f16;');

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);

      await pass.init(makeDevice(false), ring);
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(codes[1]).toContain('alias msf16 = f32;');
      expect(codes[1]).not.toContain('enable f16;');
      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('specializes MS_HW_DEPTH greater-equal ro-depth pipeline and skips bad standalone encoders before writeBuffer', async () => {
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
        features: new Set<string>(['shader-f16']),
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

      const pass = new MeteorShowerPass();
      const ring = debugRing();
      await pass.init(fakeDevice, ring);
      expect(pipeDescs.length).toBe(2);
      expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
      expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);
      expect(pipeDescs[1]?.vertex?.constants).toEqual({ MS_HW_DEPTH: 1 });
      expect(pipeDescs[1]?.fragment?.constants).toEqual({ MS_HW_DEPTH: 1 });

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
      expect(pass.lastUploadedBytes).toBeGreaterThan(0);
      expect(writeCalls).toBe(2);
      expect((setPipes[0] as { label?: string })?.label).toBe('meteor-shower (ro-depth)');

      // Identical coalesced frame skips redundant uniform+storage writes (0 uploaded bytes) even without colorView
      pass.encode({
        device: fakeDevice,
        encoder: {} as GPUCommandEncoder,
        colorView: undefined as unknown as GPUTextureView,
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
      expect(pass.lastUploadedBytes).toBe(0);
      expect(writeCalls).toBe(2);
      pass.destroy();

      // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
      const fbLabels: string[] = [];
      const fbDevice = {
        features: new Set<string>(['shader-f16']),
        createShaderModule: (d: { label?: string }) => {
          fbLabels.push(d.label ?? '');
          if (d.label?.includes('f16')) throw new Error('simulated f16 compile fail');
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => Promise.reject(new Error('simulated async fail')),
        createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({ label: d.label }),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;
      const fbPass = new MeteorShowerPass();
      await fbPass.init(fbDevice, ring);
      expect(fbPass.usingF16).toBe(false);
      expect(fbLabels).toContain('meteor-shower-f16');
      expect(fbLabels).toContain('meteor-shower-f32');
      fbPass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });
});
