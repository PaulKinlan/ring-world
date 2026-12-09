// Node lifecycle, non-finite input, LUT rebuild loop, and render-pass cleanup tests for AtmospherePass (#995).
import { emptyViewState, type FrameContext, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AtmospherePass } from './pass.ts';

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

    // Degenerate ring dimensions (radiusM <= 0 / widthM <= 0) must bail cleanly without writing Infinity/NaN.
    writtenBuffers.length = 0;
    pass.encode(makeCtx({ ...baseRing, radiusM: 0, widthM: 0 }));
    for (const buf of writtenBuffers) {
      for (let i = 0; i < buf.length; i++) {
        expect(Number.isFinite(buf[i] ?? Number.NaN), `badRing[${i}]`).toBe(true);
      }
    }

    // Throwing during draw() on lut, blend, or main atmosphere pass must always call pass.end().
    pass.invalidateLuts();
    throwOnDrawLabel = 'atmosphere lut';
    expect(() => pass.encode(makeCtx(baseRing))).toThrow(/simulated draw error on atmosphere lut/);
    expect(passEnds).toBe(passStarts);

    throwOnDrawLabel = 'atmosphere';
    expect(() => pass.encode(makeCtx(baseRing))).toThrow(/simulated draw error on atmosphere/);
    expect(passEnds).toBe(passStarts);
    const atmoColor = Array.from(lastAtmoDesc?.colorAttachments ?? [])[0];
    expect(atmoColor?.view).toBeUndefined();
    expect(lastAtmoDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });
});
