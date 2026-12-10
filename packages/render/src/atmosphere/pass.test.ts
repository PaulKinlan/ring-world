// Node lifecycle, non-finite input, LUT rebuild loop, and render-pass cleanup tests for AtmospherePass (#995).
import { emptyViewState, type FrameContext, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import {
  ATMOS_HDR_CAP,
  ATMOS_LUT_SHADER_WGSL,
  ATMOS_SHADER_F16_WGSL,
  ATMOS_SHADER_WGSL,
  AtmospherePass,
  buildAtmosShaderWgsl,
  PRECOMPILED_ATMOS_KEYS,
  wrapAtmosAbsS,
} from './pass.ts';

describe('AtmospherePass non-finite guards and render-pass cleanup (#995)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sanitizes NaN ring/view/time inputs, prevents NaN LUT rebuild loops, and ends render passes on throw', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 });

    const writtenBuffers: Float32Array[] = [];
    let throwOnDrawLabel: string | null = null;
    let passStarts = 0;
    let passEnds = 0;
    let lastAtmoDesc: GPURenderPassDescriptor | undefined;

    const makeEncoder = () =>
      ({
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          passStarts++;
          const label = desc.label ?? '';
          if (label === 'atmosphere') lastAtmoDesc = desc;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {
              if (throwOnDrawLabel && label === throwOnDrawLabel) {
                throw new Error(`simulated draw error on ${label}`);
              }
            },
            end() {
              passEnds++;
            },
          };
        },
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder;

    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createCommandEncoder: makeEncoder,
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ destroy() {}, createView: () => ({}) }),
      queue: {
        writeBuffer: (
          _buf: GPUBuffer,
          _off: number,
          data: ArrayBuffer,
          byteOff = 0,
          size?: number,
        ) => {
          const slice = data.slice(byteOff, size !== undefined ? byteOff + size : undefined);
          writtenBuffers.push(new Float32Array(slice));
        },
        submit() {},
      },
    } as unknown as GPUDevice;

    const baseRing = ringSpecFromSeed(1n, 'atmos-995', presets.orbital).spec;
    const nanColorRing: RingSpec = {
      ...baseRing,
      atmosphere: {
        ...baseRing.atmosphere,
        tintRGB: [Number.NaN, 0.5, 1.0],
      },
      star: {
        ...baseRing.star,
        colorRGB: [1.0, Number.NaN, 0.8],
      },
    };

    const pass = new AtmospherePass();
    await pass.init(device, nanColorRing);
    expect(pass.stats.lutRebuilds).toBe(1);

    const enc = makeEncoder();
    const fakeView = {} as GPUTextureView;
    const makeCtx = (
      ring: RingSpec,
      viewOverrides: Partial<FrameContext['view']> = {},
      timeS = 0,
    ): FrameContext => ({
      device,
      encoder: enc,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: 64,
      height: 64,
      quality: 'high',
      ring,
      view: { ...emptyViewState(), h: 100, ...viewOverrides },
      origin: { absS: 0, u: 0, h: 100 },
      timeS,
    });

    // Repeated frames with NaN tintRGB/star.colorRGB must NOT rebuild LUT every frame!
    pass.encode(makeCtx(nanColorRing));
    pass.encode(makeCtx(nanColorRing));
    expect(pass.stats.lutRebuilds).toBe(1);

    // Non-finite view/time inputs must write 100% finite floats into AtmosUniforms.
    writtenBuffers.length = 0;
    pass.encode(
      makeCtx(
        baseRing,
        {
          ts0: Number.NaN,
          s: Number.NaN,
          u: Number.NaN,
          h: Number.NaN,
          yaw: Number.NaN,
          pitch: Number.NaN,
        },
        Number.NaN,
      ),
    );
    expect(writtenBuffers.length).toBeGreaterThan(0);
    for (const buf of writtenBuffers) {
      for (let i = 0; i < buf.length; i++) {
        expect(Number.isFinite(buf[i] ?? Number.NaN), `uniform[${i}]`).toBe(true);
      }
    }
    const atmosUniforms = writtenBuffers.find((buf) => buf.length === 48);
    expect(atmosUniforms?.[5]).toBeCloseTo(1 / ringAirThicknessM(baseRing), 6);

    // Degenerate ring dimensions (radiusM <= 0 / widthM <= 0) must bail cleanly without writing Infinity/NaN.
    writtenBuffers.length = 0;
    pass.encode(makeCtx({ ...baseRing, radiusM: 0, widthM: 0 }));
    for (const buf of writtenBuffers) {
      for (let i = 0; i < buf.length; i++) {
        expect(Number.isFinite(buf[i] ?? Number.NaN), `badRing[${i}]`).toBe(true);
      }
    }

    // Throwing during draw() on lut, blend, or main atmosphere pass must always call pass.end().
    const rebuildsBeforeFail = pass.stats.lutRebuilds;
    pass.invalidateLuts();
    throwOnDrawLabel = 'atmosphere lut';
    expect(() => pass.encode(makeCtx(baseRing))).toThrow(/simulated draw error on atmosphere lut/);
    expect(passEnds).toBe(passStarts);
    // LUT must NOT be marked clean when its draw threw; next frame must retry and rebuild it!
    expect(pass.stats.lutRebuilds).toBe(rebuildsBeforeFail);

    throwOnDrawLabel = 'atmosphere';
    expect(() => pass.encode(makeCtx(baseRing))).toThrow(/simulated draw error on atmosphere/);
    expect(passEnds).toBe(passStarts);
    expect(pass.stats.lutRebuilds).toBe(rebuildsBeforeFail + 1);
    const atmoColor = Array.from(lastAtmoDesc?.colorAttachments ?? [])[0];
    expect(atmoColor?.view).toBeUndefined();
    expect(lastAtmoDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('compiles all 8 pipelines concurrently before allocating VRAM and leaks zero resources on cancel or throw (#1595)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 });

    const ring = ringSpecFromSeed(2n, 'atmos-1595-init', presets.orbital).spec;

    // 1. Concurrent compile + cancel before resolve: zero textures/buffers allocated.
    const resolvers: Array<() => void> = [];
    let createdTex = 0;
    let createdBuf = 0;
    const cancelDevice = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, never>>((resolve) => {
          resolvers.push(() => resolve({}));
        }),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createCommandEncoder: () => ({ beginRenderPass: () => ({}), finish: () => ({}) }),
      createBuffer: () => {
        createdBuf++;
        return { destroy() {} };
      },
      createTexture: () => {
        createdTex++;
        return { destroy() {}, createView: () => ({}) };
      },
      queue: { writeBuffer() {}, submit() {} },
    } as unknown as GPUDevice;

    const pass = new AtmospherePass();
    const initPromise = pass.init(cancelDevice, ring);
    // All 8 pipelines (lut + blend + 6 screen specializations) launch concurrently in one Promise.all.
    expect(resolvers.length).toBe(2 + PRECOMPILED_ATMOS_KEYS.length);
    expect(createdTex).toBe(0);
    expect(createdBuf).toBe(0);

    pass.destroy();
    for (const r of resolvers) r();
    await initPromise;
    expect(createdTex).toBe(0);
    expect(createdBuf).toBe(0);

    // 2. Throw mid-allocation destroys every already-created local texture and buffer.
    let allocTex = 0;
    let destroyedTex = 0;
    let allocBuf = 0;
    let destroyedBuf = 0;
    const failDevice = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createCommandEncoder: () => ({ beginRenderPass: () => ({}), finish: () => ({}) }),
      createBuffer: () => {
        allocBuf++;
        if (allocBuf === 3) throw new Error('simulated OOM on 3rd uniform buffer');
        return {
          destroy() {
            destroyedBuf++;
          },
        };
      },
      createTexture: () => {
        allocTex++;
        return {
          destroy() {
            destroyedTex++;
          },
          createView: () => ({}),
        };
      },
      queue: { writeBuffer() {}, submit() {} },
    } as unknown as GPUDevice;

    await expect(pass.init(failDevice, ring)).rejects.toThrow(/simulated OOM/);
    expect(allocTex).toBe(4);
    expect(destroyedTex).toBe(4);
    expect(destroyedBuf).toBe(2);
  });

  it('skips LUT rebuilds on vacuum/degenerate rings and clears views when beginRenderPass throws (#1595)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 });

    let throwOnBeginLabel: string | null = null;
    let lastAtmoDesc: GPURenderPassDescriptor | undefined;
    let renderPassesStarted = 0;

    const makeEncoder = () =>
      ({
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          renderPassesStarted++;
          if (desc.label === 'atmosphere') lastAtmoDesc = desc;
          if (throwOnBeginLabel && desc.label === throwOnBeginLabel) {
            throw new Error(`simulated beginRenderPass error on ${desc.label}`);
          }
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {},
          };
        },
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder;

    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createCommandEncoder: makeEncoder,
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ destroy() {}, createView: () => ({}) }),
      queue: { writeBuffer() {}, submit() {} },
    } as unknown as GPUDevice;

    const baseRing = ringSpecFromSeed(3n, 'atmos-1595-vac', presets.orbital).spec;
    const vacuumRing: RingSpec = {
      ...baseRing,
      atmosphere: { ...baseRing.atmosphere, density: 0, haze: 0 },
    };

    const pass = new AtmospherePass();
    await pass.init(device, vacuumRing);
    expect(pass.stats.lutRebuilds).toBe(0);
    expect(renderPassesStarted).toBe(0);

    const fakeView = {} as GPUTextureView;
    const makeCtx = (ring: RingSpec): FrameContext => ({
      device,
      encoder: makeEncoder(),
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: 64,
      height: 64,
      quality: 'high',
      ring,
      view: { ...emptyViewState(), h: 100 },
      origin: { absS: 0, u: 0, h: 100 },
      timeS: 0,
    });

    // Vacuum and degenerate rings must skip LUT render passes in encode().
    pass.encode(makeCtx(vacuumRing));
    pass.encode(makeCtx({ ...baseRing, radiusM: 0, widthM: 0 }));
    expect(pass.stats.lutRebuilds).toBe(0);
    expect(renderPassesStarted).toBe(0);

    // Valid ring builds LUT once, then throwing inside beginRenderPass must still clear views.
    throwOnBeginLabel = 'atmosphere';
    expect(() => pass.encode(makeCtx(baseRing))).toThrow(/simulated beginRenderPass error/);
    expect(pass.stats.lutRebuilds).toBe(1);
    const colorAtt = Array.from(lastAtmoDesc?.colorAttachments ?? [])[0];
    expect(colorAtt?.view).toBeUndefined();
    expect(lastAtmoDesc?.depthStencilAttachment?.view).toBeUndefined();

    // WGSL source includes singular clip.w, clamped depthTex, airThicknessM, absDy, and atan2 guards.
    expect(ATMOS_SHADER_WGSL).toContain('abs(clip1.w) > 1e-12');
    expect(ATMOS_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(ATMOS_SHADER_WGSL).toContain('1.0 / max(airThicknessM, 1e-6)');
    expect(ATMOS_SHADER_WGSL).toContain('wallDist / max(absDy, 1e-12)');
    expect(ATMOS_SHADER_WGSL).toContain('atmosFastAtan2(phiY, select(1.0, phiX, phiValid))');
    expect(ATMOS_SHADER_WGSL).toContain('override ATMOS_LIGHT_KIND: u32 = 3u;');
    expect(ATMOS_SHADER_WGSL).toContain('atmosPlateEdgePoly(');
    expect(ATMOS_SHADER_WGSL).toContain('atmosFarH(');
    expect(ATMOS_SHADER_WGSL).toContain('atmosFastLutUv(');
    expect(ATMOS_SHADER_WGSL).toContain('@location(0) raySun: vec4<f32>');

    // Conditional shader-f16 gating preserves pure-f32 fallback and keeps ray/airmass geometry in f32.
    expect(ATMOS_SHADER_WGSL).not.toContain('enable f16;');
    expect(ATMOS_SHADER_WGSL).toContain('alias hf = f32;');
    const f16Wgsl = buildAtmosShaderWgsl(true);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias hf = f16;');
    expect(f16Wgsl).toContain('alias hvec3 = vec3<f16>;');
    expect(f16Wgsl).toContain('alias hvec4 = vec4<f16>;');
    expect(f16Wgsl).not.toContain('alias hf = f32;');
    expect(f16Wgsl).toContain(
      'fn evalNearSlabLut(m1: f32, sunDot: f32, invRayLen: f32, verticalTau: f32) -> hvec4',
    );

    const capturedCodes: string[] = [];
    const probeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: (desc: { code: string }) => {
          capturedCodes.push(desc.code);
          return {};
        },
        createRenderPipelineAsync: async () => ({}),
        createBindGroup: () => ({}),
        createSampler: () => ({}),
        createCommandEncoder: () => ({ beginRenderPass: () => ({}), finish: () => ({}) }),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ destroy() {}, createView: () => ({}) }),
        queue: { writeBuffer() {}, submit() {} },
      }) as unknown as GPUDevice;

    await pass.init(probeDevice(false), vacuumRing);
    expect(capturedCodes.some((c) => c.startsWith('enable f16;\n'))).toBe(false);
    capturedCodes.length = 0;
    await pass.init(probeDevice(true), vacuumRing);
    expect(capturedCodes.some((c) => c.startsWith('enable f16;\n'))).toBe(true);

    // Standalone beginRenderPass applies 5-arg viewport/scissor matching internal targets or ctx dims.
    const viewports: Array<readonly number[]> = [];
    const scissors: Array<readonly number[]> = [];
    const vpEncoder = {
      beginRenderPass: () => ({
        setViewport: (...args: number[]) => viewports.push(args),
        setScissorRect: (...args: number[]) => scissors.push(args),
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
      finish: () => ({}),
    } as unknown as GPUCommandEncoder;
    const vpDev = {
      ...probeDevice(true),
      createCommandEncoder: () => vpEncoder,
    } as unknown as GPUDevice;
    await pass.init(vpDev, baseRing);
    pass.encode({
      device: vpDev,
      encoder: vpEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: baseRing,
      view: { ...emptyViewState(), h: 50_000 },
      origin: { absS: 0, u: 0, h: 50_000 },
      timeS: 0,
    });
    expect(viewports.at(-1)).toEqual([0, 0, 1920, 1080, 0, 1]);
    expect(scissors.at(-1)).toEqual([0, 0, 1920, 1080]);

    pass.destroy();
  });

  it('exposes prebuilt ATMOS_SHADER_F16_WGSL, ATMOS_HDR_CAP, race-free usingF16, pow-free WGSL, and safe sharedColorPass coalescing', async () => {
    expect(ATMOS_HDR_CAP).toBe(32);
    expect(ATMOS_SHADER_WGSL).toBe(buildAtmosShaderWgsl(false));
    expect(ATMOS_SHADER_F16_WGSL).toBe(buildAtmosShaderWgsl(true));

    // All composed WGSL shaders stay strictly pow()-free, derivative-free, and finite HDR-clamped.
    for (const src of [ATMOS_SHADER_WGSL, ATMOS_SHADER_F16_WGSL, ATMOS_LUT_SHADER_WGSL]) {
      const stripped = src.replace(/\/\/[^\n]*/g, '');
      expect(stripped).not.toMatch(/\bpow\s*\(/);
      expect(stripped).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(stripped).not.toContain('meta:');
    }
    expect(ATMOS_SHADER_WGSL).toContain('const ATMOS_HDR_CAP: f32 = 32.0;');
    expect(ATMOS_SHADER_WGSL).toContain('fn atmosClampHdr(');
    expect(ATMOS_SHADER_F16_WGSL).toContain('fn atmosClampHdr(');

    // Safe numeric WebGPU bitflags work even without global GPUShaderStage/GPUBufferUsage/GPUTextureUsage.
    let beginRenderPassCalls = 0;
    const standaloneViewports: Array<readonly number[]> = [];
    const sharedViewports: Array<readonly number[]> = [];
    let sharedDraws = 0;
    let sharedEnds = 0;

    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBindGroup: () => ({}),
        createSampler: () => ({}),
        createCommandEncoder: () => ({
          beginRenderPass: () => ({
            setViewport() {},
            setScissorRect() {},
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {},
          }),
          finish: () => ({}),
        }),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ destroy() {}, createView: () => ({}) }),
        queue: { writeBuffer() {}, submit() {} },
      }) as unknown as GPUDevice;

    const ring = ringSpecFromSeed(7n, 'atmos-polish', presets.orbital).spec;
    const pass = new AtmospherePass();
    expect(pass.usingF16).toBe(false);

    // 1. f32 device -> usingF16 stays false.
    await pass.init(makeDevice(false), ring);
    expect(pass.usingF16).toBe(false);
    pass.destroy();
    expect(pass.usingF16).toBe(false);

    // 2. Cancelled f16 init -> usingF16 stays false after late pipeline resolve.
    const pendingResolvers: Array<() => void> = [];
    const cancelF16Device = {
      ...makeDevice(true),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, never>>((resolve) => {
          pendingResolvers.push(() => resolve({}));
        }),
    } as unknown as GPUDevice;
    const pendingInit = pass.init(cancelF16Device, ring);
    pass.destroy();
    for (const r of pendingResolvers) r();
    await pendingInit;
    expect(pass.usingF16).toBe(false);

    // 3. Active f16 device -> usingF16 === true, resets on destroy().
    const devF16 = makeDevice(true);
    await pass.init(devF16, ring);
    expect(pass.usingF16).toBe(true);

    const enc = {
      beginRenderPass: () => {
        beginRenderPassCalls++;
        return {
          setViewport: (...args: number[]) => standaloneViewports.push(args),
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;
    const sharedEnc = {
      setViewport: (...args: number[]) => sharedViewports.push(args),
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw() {
        sharedDraws++;
      },
      end() {
        sharedEnds++;
      },
    } as unknown as GPURenderPassEncoder;

    const makeHifiCtx = (sharedColorPass?: HifiFrameContext['sharedColorPass']): HifiFrameContext =>
      ({
        device: devF16,
        encoder: enc,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1920,
        height: 1080,
        quality: 'high',
        ring,
        view: { ...emptyViewState(), h: 300 },
        origin: { absS: 0, u: 0, h: 300 },
        timeS: 0,
        targets: { internalWidth: 1280, internalHeight: 720 },
        sharedColorPass,
      }) as unknown as HifiFrameContext;

    // 3a. Warm up once (may run warmth blend sub-pass on frame 1 at timeS=0 if warmth > 1e-4).
    pass.encode(makeHifiCtx());
    beginRenderPassCalls = 0;
    standaloneViewports.length = 0;
    sharedViewports.length = 0;
    sharedDraws = 0;
    sharedEnds = 0;

    // 3b. Steady state with compatible ro-depth sharedColorPass: coalesces with 0 beginRenderPass and 0 end().
    pass.encode(makeHifiCtx({ encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true }));
    expect(beginRenderPassCalls).toBe(0);
    expect(sharedDraws).toBe(1);
    expect(sharedEnds).toBe(0);
    expect(sharedViewports).toEqual([[0, 0, 1280, 720, 0, 1]]);

    // 3c. Incompatible sharedColorPass (depthless or writable depth) falls back to standalone pass cleanly.
    pass.encode(makeHifiCtx({ encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false }));
    pass.encode(makeHifiCtx({ encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: false }));
    expect(sharedDraws).toBe(1);
    expect(beginRenderPassCalls).toBe(2);
    expect(standaloneViewports.at(-1)).toEqual([0, 0, 1280, 720, 0, 1]);

    // 3d. LUT rebuild frame flushes any open sharedColorPass, so AtmospherePass opens standalone safely.
    beginRenderPassCalls = 0;
    pass.invalidateLuts();
    pass.encode(makeHifiCtx({ encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true }));
    expect(sharedDraws).toBe(1);
    expect(beginRenderPassCalls).toBeGreaterThanOrEqual(2); // LUT pass + standalone atmosphere pass

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('falls back from shader-f16 to f32 on compile failure, guards missing targets before GPU writes, deduplicates steady-state uniform uploads, and stays finite at extreme ts0', async () => {
    // 1. Metal-3 ordered finite WGSL guards across f32, f16, and LUT shaders (zero x == x).
    for (const [label, code] of [
      ['f32', ATMOS_SHADER_WGSL],
      ['f16', ATMOS_SHADER_F16_WGSL],
      ['lut', ATMOS_LUT_SHADER_WGSL],
    ] as const) {
      expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
        /\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
      );
      expect(code, `${label} must use ordered 1e20 ceiling`).toContain('1e20');
    }
    expect(ATMOS_SHADER_F16_WGSL).toContain('fn atmosSafeF16Vec3(');

    // 2. Overflow-safe wrapAtmosAbsS at extreme ts0 = 5 * 2 ** 1018 (exact multiple of 320 tiles).
    const circ = 320 * TILE_BASE_M;
    const hugeTs0 = 5 * 2 ** 1018;
    expect(wrapAtmosAbsS({ ts0: hugeTs0, s: 420.5 }, circ)).toBeCloseTo(420.5, 6);
    expect(Object.is(wrapAtmosAbsS({ ts0: hugeTs0, s: -0 }, circ), -0)).toBe(false);
    expect(wrapAtmosAbsS({ ts0: Number.NaN, s: 10 }, circ)).toBe(0);

    // 3. shader-f16 -> f32 compile fallback when screen pipeline compile rejects on f16 module.
    const shaderLabels: string[] = [];
    const writeBuffer = vi.fn();
    const beginRenderPass = vi.fn(() => ({
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw() {},
      end() {},
    }));
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      },
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        const modLabel = (desc.vertex.module as unknown as { label?: string }).label;
        if (modLabel === 'atmosphere.f16') {
          throw new Error('simulated f16 compile failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      }),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass,
        finish: () => ({}),
      }),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ destroy() {}, createView: () => ({}) }),
      queue: { writeBuffer, submit() {} },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(11n, 'atmos-milestone-150', presets.orbital).spec;
    const pass = new AtmospherePass();
    await pass.init(fallbackDevice, ring);
    expect(pass.usingF16).toBe(false);
    expect(shaderLabels).toContain('atmosphere.f16');
    expect(shaderLabels).toContain('atmosphere');

    // 4. Guards missing frameUniforms / depthView / viewport / standalone targets before writeBuffer or beginRenderPass.
    const writesAfterInit = writeBuffer.mock.calls.length;
    const passesAfterInit = beginRenderPass.mock.calls.length;
    const makeCtx = (overrides: Partial<HifiFrameContext> = {}): HifiFrameContext =>
      ({
        device: fallbackDevice,
        encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        quality: 'high',
        ring,
        view: { ...emptyViewState(), ts0: hugeTs0, s: 120, h: 300 },
        origin: { absS: 0, u: 0, h: 300 },
        timeS: 10,
        ...overrides,
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx({ frameUniforms: undefined as unknown as GPUBuffer }));
    pass.encode(makeCtx({ depthView: undefined as unknown as GPUTextureView }));
    pass.encode(makeCtx({ colorView: undefined as unknown as GPUTextureView }));
    pass.encode(makeCtx({ width: 0, height: 720 }));
    pass.encode(makeCtx({ encoder: {} as unknown as GPUCommandEncoder }));
    expect(writeBuffer.mock.calls.length).toBe(writesAfterInit);
    expect(beginRenderPass.mock.calls.length).toBe(passesAfterInit);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // 5. Steady-state bit-exact Uint32Array uniform dedup (first frame uploads >= 192 B, identical second frame uploads 0 B).
    const baseCtx = makeCtx();
    pass.encode(baseCtx);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThanOrEqual(192);
    const writesAfterFrame1 = writeBuffer.mock.calls.length;

    pass.encode(baseCtx);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFrame1);

    // Changing camera altitude re-uploads the 192 B uniform block.
    pass.encode(makeCtx({ view: { ...emptyViewState(), ts0: hugeTs0, s: 120, h: 305 } }));
    expect(pass.stats.lastUploadedBytes).toBe(192);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFrame1 + 1);

    pass.destroy();
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });
});
