import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createArchSunbeamsPass, {
  ARCH_SUNBEAMS_HDR_CAP,
  ARCH_SUNBEAMS_PASS_ORDER,
  ARCH_SUNBEAMS_SHADER_F16_WGSL,
  ARCH_SUNBEAMS_SHADER_WGSL,
  type ArchSunbeamsPass,
  buildArchSunbeamsShaderWgsl,
  flag,
} from './pass.ts';
import {
  ARCH_SUNBEAMS_STORAGE_FLOATS,
  ARCH_SUNBEAMS_UNIFORM_FLOATS,
  MAX_SUNBEAM_SHAFTS,
  packSunbeamShaftsInto,
  safeArchSunbeamsDeltaS,
  wrapArchSunbeamsAbsS,
} from './sunbeams.ts';

describe('ArchSunbeamsPass (Node unit)', () => {
  it('registers behind ?flags=arch-sunbeams at order 342 between clouds and resolve', () => {
    const all = [{ id: 'arch-sunbeams', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'arch-sunbeams');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ARCH_SUNBEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 32);
    expect(ARCH_SUNBEAMS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'arch-sunbeams')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'arch-sunbeams')).toBe(true);
  });

  it('packs seam-wrapped cylindrical sunbeam shafts, skips full eclipse / vacuum, and enforces WCAG drift & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const storage = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    const sampleShafts = [
      {
        pos: { ts0: 0, s: 25, u: 0, h: 0 },
        radiusM: 45,
        lengthM: 600,
        intensity: 0.9,
        palette: 'amber-gold' as const,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        radiusM: 30,
        lengthM: 300,
        intensity: 0.7,
        palette: 'zenith-crisp' as const,
      },
    ];

    expect(
      packSunbeamShaftsInto(
        uniforms,
        storage,
        sampleShafts,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 0, s: 0, u: 0, h: 40 },
        { skyLight: 0.5, sunVisible: true, sunDirLocal: [0.2, 0.1, 0.95], penumbraFactor: 0.8 },
        10,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });

    expect(
      packSunbeamShaftsInto(
        uniforms,
        storage,
        sampleShafts,
        ring,
        { ts0: 0, s: 0, u: 0, h: 40 },
        { skyLight: 0.01, sunVisible: false, sunDirLocal: [0.2, 0.1, 0.95], penumbraFactor: 0 },
        10,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'full-eclipse' });

    const seamRes = packSunbeamShaftsInto(
      uniforms,
      storage,
      sampleShafts,
      ring,
      { ts0: 0, s: C - 25, u: 0, h: 40 },
      { skyLight: 0.45, sunVisible: true, sunDirLocal: [0.3, 0.05, 0.95], penumbraFactor: 0.95 },
      12,
      true,
    );
    expect(seamRes).toEqual({ instances: 1, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(50, 2);
    expect(uniforms[1]).toBe(0); // timeS frozen to 0 under reducedMotion
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    const many = Array.from({ length: MAX_SUNBEAM_SHAFTS + 5 }, (_, i) => ({
      pos: { ts0: 0, s: i * 120, u: 0, h: 0 },
      radiusM: 40,
      lengthM: 500,
      intensity: 0.85,
      palette: 'zenith-crisp' as const,
    }));
    const capped = packSunbeamShaftsInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 40 },
      { skyLight: 0.7, sunVisible: true, sunDirLocal: [0.1, 0, 0.99], penumbraFactor: 0.5 },
      12,
      false,
    );
    expect(capped.instances).toBe(MAX_SUNBEAM_SHAFTS);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.25);

    // Overflow-safe wrapArchSunbeamsAbsS / safeArchSunbeamsDeltaS stay finite at extreme ts0 and normalize -0 -> 0
    const extremeS = wrapArchSunbeamsAbsS({ ts0: 1e305, s: 19.5 }, C);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(C);
    expect(Object.is(wrapArchSunbeamsAbsS({ ts0: 0, s: -0 }, C), 0)).toBe(true);
    expect(safeArchSunbeamsDeltaS({ ts0: 1e305, s: 0 }, { ts0: 1e305, s: 75 }, C)).toBeCloseTo(
      75,
      4,
    );
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('override SB_HW_DEPTH: bool = false;');
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('fn fs(');

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setShafts(null as never);
    pass.setLighting(null);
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

  it('compiles read-only-depth hardware Early-Z pipeline (SB_HW_DEPTH=1, greater-equal) and applies standalone dynres viewport', async () => {
    const ring = debugRing();
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const writeSizes: number[] = [];
    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBindGroup: () => ({}) as GPUBindGroup,
      createBuffer: () => ({ destroy: () => {} }),
      queue: {
        writeBuffer: (
          _buf: GPUBuffer,
          _off: number,
          data: ArrayBufferLike | ArrayBufferView,
          _srcOff?: number,
          size?: number,
        ) => {
          writeSizes.push(size ?? data.byteLength);
        },
      },
    } as unknown as GPUDevice;

    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
    await pass.init(device, ring);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.fragment?.constants?.SB_HW_DEPTH).toBe(0);
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.fragment?.constants?.SB_HW_DEPTH).toBe(1);
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    pass.setShafts([
      {
        pos: { ts0: 0, s: 120, u: 0, h: 10 },
        radiusM: 45,
        lengthM: 600,
        intensity: 1.0,
        palette: 'amber-gold',
      },
    ]);
    pass.setLighting({
      skyLight: 0.8,
      sunVisible: true,
      sunDirLocal: [0.2, 0.05, 0.97],
      penumbraFactor: 0.7,
    });

    const encoder = {
      beginRenderPass: () => ({
        setViewport: (...args: number[]) => standaloneViewports.push(args),
        setScissorRect: (...args: number[]) => standaloneScissors.push(args),
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    pass.encode({
      device,
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1920,
      height: 1080,
      quality: 'high',
      timeS: 10,
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.05, fovRad: 1.1 },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as never);
    expect(pass.lastInstanceCount).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(writeSizes.at(-1)).toBe(32);
    expect(standaloneViewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(standaloneScissors).toEqual([[0, 0, 960, 540]]);
    pass.destroy();
  });

  it('guards pre-writeBuffer standalone encoders, coalesces ro-depth without colorView, and clears attachment on end() throw', async () => {
    const ring = debugRing();
    let writeCount = 0;
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBindGroup: () => ({}) as GPUBindGroup,
      createBuffer: () => ({ destroy: () => {} }),
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
    await pass.init(device, ring);
    pass.setShafts([
      {
        pos: { ts0: 0, s: 120, u: 0, h: 10 },
        radiusM: 45,
        lengthM: 600,
        intensity: 1.0,
        palette: 'amber-gold',
      },
    ]);
    pass.setLighting({
      skyLight: 0.8,
      sunVisible: true,
      sunDirLocal: [0.2, 0.05, 0.97],
      penumbraFactor: 0.7,
    });

    const missingColorCtx = {
      device,
      encoder: { beginRenderPass: () => ({}) },
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.05, fovRad: 1.1 },
    };
    pass.encode(missingColorCtx as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    pass.encode({ ...missingColorCtx, colorView: {} as GPUTextureView, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    const sharedPipes: unknown[] = [];
    pass.encode({
      ...missingColorCtx,
      sharedColorPass: {
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: (p: unknown) => sharedPipes.push(p),
          setBindGroup: () => {},
          draw: () => {},
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeCount).toBe(2);
    expect((sharedPipes[0] as { label?: string } | undefined)?.label).toContain('ro-depth');

    // Second identical coalesced frame skips redundant uniform+storage writes (0 uploaded bytes)
    pass.encode({
      ...missingColorCtx,
      encoder: {} as GPUCommandEncoder,
      sharedColorPass: {
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as never);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(2);

    let capturedDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        ...missingColorCtx,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('simulated sb end throw');
              },
            };
          },
        },
      } as never),
    ).toThrow(/simulated sb end throw/);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    pass.destroy();
  });

  it('composes shader-f16 and f32 WGSL with zero pow()/derivatives/meta: and strictly ordered smoothstep bounds, skips O-Neill Option A/B, and tracks usingF16', async () => {
    const f32Wgsl = buildArchSunbeamsShaderWgsl(false);
    const f16Wgsl = buildArchSunbeamsShaderWgsl(true);
    expect(f32Wgsl).toBe(ARCH_SUNBEAMS_SHADER_WGSL);
    expect(f16Wgsl).toBe(ARCH_SUNBEAMS_SHADER_F16_WGSL);
    expect(ARCH_SUNBEAMS_HDR_CAP).toBeCloseTo(1.85, 5);
    expect(f32Wgsl).toContain('alias sbf16 = f32;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sbf16 = f16;');
    expect(f16Wgsl).toContain('alias sbvec3 = vec3<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      expect(src).toContain('sbClampHdr(');
      expect(src).toContain('SB_HDR_CAP / max(peak, 1e-6)');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      const smoothsteps = [
        ...src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(6);
      for (const m of smoothsteps) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option A (bands: 1) & Option B (even 6 / odd 3) skip cleanly with cylinder-shielded.
    const ring = debugRing();
    const uniforms = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const storage = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const sample = [
      {
        pos: { ts0: 0, s: 120, u: 0, h: 10 },
        radiusM: 45,
        lengthM: 600,
        intensity: 1.0,
        palette: 'amber-gold' as const,
      },
    ];
    for (const bands of [1, 6, 3]) {
      expect(
        packSunbeamShaftsInto(
          uniforms,
          storage,
          sample,
          { ...ring, ends: 'caps', bands },
          { ts0: 0, s: 0, u: 0, h: 40 },
          { skyLight: 0.7, sunVisible: true, sunDirLocal: [0.2, 0.05, 0.97], penumbraFactor: 0.8 },
          10,
          false,
        ),
      ).toEqual({ instances: 0, reason: 'cylinder-shielded' });
    }

    // Hardware shader-f16 activation, f32 fallback, and destroy() reset.
    const codes: string[] = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: new Set(hasF16 ? ['shader-f16'] : []),
        createShaderModule: (d: { code: string }) => {
          codes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      }) as unknown as GPUDevice;

    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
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
    expect(codes[1]).toContain('alias sbf16 = f32;');
    expect(codes[1]).not.toContain('enable f16;');
    pass.destroy();

    // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('f16')) throw new Error('simulated f16 compile fail');
        return {};
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () => Promise.reject(new Error('simulated async fail')),
      createRenderPipeline: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    await pass.init(fbDevice, ring);
    expect(pass.usingF16).toBe(false);
    expect(fbLabels).toContain('arch-sunbeams-f16');
    expect(fbLabels).toContain('arch-sunbeams-f32');
    pass.destroy();
  });
});
