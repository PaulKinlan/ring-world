// Node lifecycle, non-finite input, LUT rebuild loop, and render-pass cleanup tests for AtmospherePass (#995).
import { emptyViewState, type FrameContext, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringAirThicknessM } from '../sky/geometry.ts';
import {
  ATMOS_SHADER_WGSL,
  AtmospherePass,
  buildAtmosShaderWgsl,
  PRECOMPILED_ATMOS_KEYS,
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

  it('skips LUT rebuilds, uniform writes, and bind-group allocations when required frame handles are missing', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 });

    const baseRing = ringSpecFromSeed(3n, 'atmos-guard-missing', presets.orbital).spec;
    const vacuumRing: RingSpec = {
      ...baseRing,
      atmosphere: { ...baseRing.atmosphere, density: 0, haze: 0 },
    };
    const writeBuffer = vi.fn();
    const createBindGroup = vi.fn(() => ({}));
    const beginRenderPass = vi.fn(() => ({
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw() {},
      end() {},
    }));
    const encoder = { beginRenderPass, finish: () => ({}) } as unknown as GPUCommandEncoder;
    const device = {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBindGroup,
      createSampler: () => ({}),
      createCommandEncoder: () => encoder,
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ destroy() {}, createView: () => ({}) }),
      queue: { writeBuffer, submit() {} },
    } as unknown as GPUDevice;

    const pass = new AtmospherePass();
    await pass.init(device, vacuumRing);
    writeBuffer.mockClear();
    createBindGroup.mockClear();
    beginRenderPass.mockClear();

    const baseCtx: FrameContext = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      quality: 'high',
      ring: baseRing,
      view: { ...emptyViewState(), h: 100 },
      origin: { absS: 0, u: 0, h: 100 },
      timeS: 0,
    };

    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });

    expect(pass.stats.lutRebuilds).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(createBindGroup).not.toHaveBeenCalled();
    expect(beginRenderPass).not.toHaveBeenCalled();

    // Valid context after guarded skips succeeds cleanly.
    pass.encode(baseCtx);
    expect(pass.stats.lutRebuilds).toBe(1);
    expect(writeBuffer.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(createBindGroup).toHaveBeenCalledTimes(1);
    expect(beginRenderPass.mock.calls.length).toBeGreaterThanOrEqual(2);

    pass.destroy();
  });
});
