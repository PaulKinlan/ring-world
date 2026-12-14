import { GPU_PASS_BUDGETS_MS, PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { PostToneMapHook } from '../frame/tonemap.ts';
import { skyPresetById } from '../sky/presets.ts';
import { BLOOM_F16_WGSL, BLOOM_WGSL, BloomPyramid } from './bloom.ts';
import {
  createPostPass,
  flag,
  type PostFrameContext,
  PostPass,
  runPostToneMapHooks,
} from './pass.ts';
import {
  DEFAULT_POST_DIALS,
  POST_TONEMAP_F16_WGSL,
  POST_TONEMAP_WGSL,
  packTonemapParams,
  TONEMAP_PARAMS_FLOATS,
} from './tonemap.ts';

describe('PostPass contract and hook ordering', () => {
  it('registers behind flag "render-post" at PASS_ORDER.post = 850', () => {
    expect(flag).toBe('render-post');
    const pass = createPostPass();
    expect(pass).toBeInstanceOf(PostPass);
    expect(pass.name).toBe('post');
    expect(pass.order).toBe(850);
    expect(pass.order).toBe(PASS_ORDER.post);
    expect(GPU_PASS_BUDGETS_MS.laptop.resolveAndPost).toBeGreaterThanOrEqual(0.3);
    expect(GPU_PASS_BUDGETS_MS.hero.resolveAndPost).toBeGreaterThanOrEqual(0.25);
  });

  it('derives star white balance from RingSpec when setRing is called', () => {
    const pass = createPostPass();
    const base = skyPresetById('tuned').spec;
    pass.setRing(base);
    expect(pass.resolvedWhiteBalance[0]).toBeCloseTo(1, 5);
    expect(pass.resolvedWhiteBalance[1]).toBeCloseTo(1, 5);
    expect(pass.resolvedWhiteBalance[2]).toBeCloseTo(1, 5);

    pass.setRing({
      ...base,
      star: { ...base.star, starClass: 'red', colorRGB: [1.0, 0.522, 0.195] },
    });
    expect(pass.resolvedWhiteBalance[2]).toBeGreaterThan(pass.resolvedWhiteBalance[0]);
  });

  it('invokes local and context post-tone-map (flash-limit) hooks in registration order and supports removal', () => {
    const order: string[] = [];
    const encoder = {} as GPUCommandEncoder;
    const view = {} as GPUTextureView;
    const texture = {} as GPUTexture;

    const h1: PostToneMapHook = vi.fn((e, v, t) => {
      expect(e).toBe(encoder);
      expect(v).toBe(view);
      expect(t).toBe(texture);
      order.push('local-1');
    });
    const h2: PostToneMapHook = vi.fn(() => {
      order.push('local-2');
    });
    const ctxHook: PostToneMapHook = vi.fn(() => {
      order.push('ctx-flash-limit');
    });

    const pass = createPostPass();
    const remove1 = pass.addPostToneMapHook(h1);
    pass.addPostToneMapHook(h2);
    remove1();

    runPostToneMapHooks([h1], [ctxHook], encoder, view, texture);
    expect(order).toEqual(['local-1', 'ctx-flash-limit']);
    pass.destroy();
  });

  it('leaves postToneMapHooksRan unset before init() and encodes FrameUniforms override flags', () => {
    const pass = createPostPass();
    const ctx = {
      encoder: {} as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 64,
      height: 64,
      quality: 'high',
      outputView: {} as GPUTextureView,
      outputTexture: {} as GPUTexture,
      outputFormat: 'rgba8unorm',
    } as PostFrameContext;
    pass.encode(ctx);
    expect(ctx.postToneMapHooksRan).toBeUndefined();
    pass.resetHistory();

    const buf = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(buf, {
      dials: DEFAULT_POST_DIALS,
      whiteBalance: [1, 1, 1],
      grainSeed: 0,
      useFrameArtDials: true,
      useFrameExposureComp: true,
    });
    expect(buf[27]).toBe(1);
    expect(buf[28]).toBe(1);
    packTonemapParams(buf, {
      dials: DEFAULT_POST_DIALS,
      whiteBalance: [1, 1, 1],
      grainSeed: 0,
    });
    expect(buf[27]).toBe(0);
    expect(buf[28]).toBe(0);
  });

  it('reclaims bloom pyramid VRAM when bloom turns off, cleans partial init/resize failures, and blocks NaN GPU uploads', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      COPY_SRC: 4,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
    try {
      const makeMockDevice = (opts?: {
        failOnTextureCall?: number;
        failOnPipelineCall?: number;
      }) => {
        const textures: Array<{ label: string; destroyed: boolean }> = [];
        const buffers: Array<{ label: string; destroyed: boolean }> = [];
        const writtenFloats: Array<{ label: string; data: Float32Array }> = [];
        let texCalls = 0;
        let pipeCalls = 0;

        const device = {
          createSampler: vi.fn(() => ({}) as GPUSampler),
          createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
          createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
          createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
          createComputePipeline: vi.fn(() => {
            pipeCalls++;
            if (opts?.failOnPipelineCall && pipeCalls === opts.failOnPipelineCall) {
              throw new Error('pipeline boom');
            }
            return {} as GPUComputePipeline;
          }),
          createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
          createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
          createTexture: vi.fn((desc: { label?: string }) => {
            texCalls++;
            if (opts?.failOnTextureCall && texCalls === opts.failOnTextureCall) {
              throw new Error('oom texture');
            }
            const rec = { label: desc.label ?? '', destroyed: false };
            textures.push(rec);
            return {
              createView: () => ({}) as GPUTextureView,
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUTexture;
          }),
          createBuffer: vi.fn((desc: { label?: string }) => {
            const rec = { label: desc.label ?? '', destroyed: false };
            buffers.push(rec);
            return {
              label: rec.label,
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUBuffer;
          }),
          queue: {
            writeBuffer: vi.fn(
              (
                buf: { label?: string },
                _off: number,
                src: ArrayBufferView | ArrayBuffer,
                byteOff = 0,
                size?: number,
              ) => {
                if (src instanceof ArrayBuffer) {
                  writtenFloats.push({
                    label: buf.label ?? '',
                    data: new Float32Array(
                      src.slice(byteOff, size !== undefined ? byteOff + size : undefined),
                    ),
                  });
                } else if (src instanceof Float32Array) {
                  writtenFloats.push({ label: buf.label ?? '', data: new Float32Array(src) });
                }
              },
            ),
          },
        } as unknown as GPUDevice;
        return { device, textures, buffers, writtenFloats };
      };

      const makeEncoder = () =>
        ({
          beginComputePass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            dispatchWorkgroupsIndirect: vi.fn(),
            end: vi.fn(),
          })),
          beginRenderPass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: vi.fn(),
          })),
        }) as unknown as GPUCommandEncoder;

      // 1. Idle bloom transition releases all 11 pyramid textures + 11 uniform buffers and reallocates on re-enable.
      const mock = makeMockDevice();
      const pass = createPostPass();
      await pass.init(mock.device, skyPresetById('tuned').spec);
      const frameUniforms = {} as GPUBuffer;
      const sourceView = {} as GPUTextureView;
      const outputView = {} as GPUTextureView;
      const outputTexture = {} as GPUTexture;

      // Rejects invalid dimensions cleanly.
      expect(
        pass.encodePost({
          encoder: makeEncoder(),
          frameUniforms,
          sourceView,
          sourceWidth: Number.NaN,
          sourceHeight: 64,
          outputView,
          outputTexture,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: 0,
        }),
      ).toBe(false);

      // Active bloom allocates 11 textures (6 down + 5 up).
      expect(
        pass.encodePost({
          encoder: makeEncoder(),
          frameUniforms,
          sourceView,
          sourceWidth: 128,
          sourceHeight: 64,
          outputView,
          outputTexture,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: Number.NaN,
          dtS: Number.NaN,
        }),
      ).toBe(true);
      expect(mock.textures.length).toBe(11);
      expect(mock.textures.every((t) => !t.destroyed)).toBe(true);
      // Every float uploaded to exposure/tonemap/bloom uniforms is finite despite NaN dtS & frameIndex.
      for (const write of mock.writtenFloats) {
        for (let i = 0; i < write.data.length; i++) {
          expect(Number.isFinite(write.data[i])).toBe(true);
        }
      }

      // Turning bloom off reclaims all 11 textures immediately.
      pass.setDials({ bloom: 0 });
      // Explicit undefined fields in setDials must not clobber existing tuple/scalar dials,
      // while explicit null whiteBalanceOverride clears the override (#970).
      pass.setDials({
        shadowTint: undefined,
        whiteBalanceOverride: [1.2, 1.0, 0.9],
      } as unknown as Parameters<typeof pass.setDials>[0]);
      expect(pass.dials.shadowTint).toHaveLength(3);
      expect(pass.dials.whiteBalanceOverride).toEqual([1.2, 1.0, 0.9]);
      pass.setDials({ whiteBalanceOverride: null });
      expect(pass.dials.whiteBalanceOverride).toBeNull();

      // Extreme log2 range must produce strictly finite f32 ExposureStage uniforms (#970).
      pass.setExposureConfig(
        { keyValue: undefined } as unknown as Parameters<typeof pass.setExposureConfig>[0],
        {
          minLog2Lum: -2000,
          maxLog2Lum: 2000,
          minExposure: Number.NaN,
          maxExposure: Number.NaN,
        },
      );
      const writesBeforeExtreme = mock.writtenFloats.length;
      pass.encodePost({
        encoder: makeEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 128,
        sourceHeight: 64,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 1,
      });
      for (const write of mock.writtenFloats.slice(writesBeforeExtreme)) {
        for (let i = 0; i < write.data.length; i++) {
          expect(Number.isFinite(write.data[i])).toBe(true);
        }
      }
      // Retired bloom textures stay alive across the toggle frame (#1265), then drain 2 frames later.
      expect(mock.textures.every((t) => !t.destroyed)).toBe(true);
      for (let f = 2; f <= 3; f++) {
        pass.encodePost({
          encoder: makeEncoder(),
          frameUniforms,
          sourceView,
          sourceWidth: 128,
          sourceHeight: 64,
          outputView,
          outputTexture,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: f,
        });
      }
      expect(mock.textures.every((t) => t.destroyed)).toBe(true);
      pass.destroy();
      expect(mock.buffers.every((b) => b.destroyed)).toBe(true);

      // 2. Partial PostPass.init() failure destroys earlier ExposureStage buffers.
      const failInit = makeMockDevice({ failOnPipelineCall: 3 });
      const pass2 = createPostPass();
      await expect(pass2.init(failInit.device, skyPresetById('tuned').spec)).rejects.toThrow(
        'pipeline boom',
      );
      expect(failInit.buffers.length).toBeGreaterThan(0);
      expect(failInit.buffers.every((b) => b.destroyed)).toBe(true);

      // 3. BloomPyramid fractional/NaN levels and partial ensure() OOM cleanup.
      const fracMock = makeMockDevice();
      const fracBloom = new BloomPyramid(fracMock.device, 3.5);
      expect(fracBloom.ensure(128, 64)).toBe(true);
      expect(fracBloom.mipSizes).toHaveLength(3);
      expect(fracBloom.ensure(128, 64)).toBe(false); // no per-frame reallocation
      fracBloom.destroy();

      const nanBloom = new BloomPyramid(fracMock.device, Number.NaN);
      expect(nanBloom.ensure(128, 64)).toBe(true);
      expect(nanBloom.mipSizes).toHaveLength(6);
      nanBloom.destroy();
      expect(nanBloom.ensure(64, 64)).toBe(false); // post-destroy no-op

      const oomMock = makeMockDevice({ failOnTextureCall: 5 });
      const oomBloom = new BloomPyramid(oomMock.device, 6);
      expect(() => oomBloom.ensure(128, 64)).toThrow('oom texture');
      expect(oomMock.textures.length).toBe(4);
      expect(oomMock.textures.every((t) => t.destroyed)).toBe(true);
      oomBloom.destroy();

      // 4. Deferred bloom retirement on resize + try/finally pass cleanup on throw (#1265).
      const lifeMock = makeMockDevice();
      const lifePass = createPostPass();
      await lifePass.init(lifeMock.device, skyPresetById('tuned').spec);
      let computeEnds = 0;
      let renderEnds = 0;
      let renderBegins = 0;
      let throwOnDispatch = false;
      let throwOnDraw = false;
      const makeGuardedEncoder = (): GPUCommandEncoder =>
        ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              if (throwOnDispatch) throw new Error('simulated compute throw');
            },
            dispatchWorkgroupsIndirect() {
              if (throwOnDispatch) throw new Error('simulated compute throw');
            },
            end() {
              computeEnds++;
            },
          }),
          beginRenderPass: () => {
            renderBegins++;
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() {
                if (throwOnDraw) throw new Error('simulated draw throw');
              },
              end() {
                renderEnds++;
              },
            };
          },
        }) as unknown as GPUCommandEncoder;

      lifePass.encodePost({
        encoder: makeGuardedEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 128,
        sourceHeight: 64,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 0,
      });
      const firstGenTexs = [...lifeMock.textures];
      expect(firstGenTexs.length).toBeGreaterThan(0);

      // Resize keeps prior bloom mips alive during the resize frame, then reclaims 2 frames later.
      lifePass.encodePost({
        encoder: makeGuardedEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 64,
        sourceHeight: 32,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 1,
      });
      expect(firstGenTexs.every((t) => !t.destroyed)).toBe(true);
      lifePass.encodePost({
        encoder: makeGuardedEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 64,
        sourceHeight: 32,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 2,
      });
      expect(firstGenTexs.every((t) => !t.destroyed)).toBe(true);
      lifePass.encodePost({
        encoder: makeGuardedEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 64,
        sourceHeight: 32,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 3,
      });
      expect(firstGenTexs.every((t) => t.destroyed)).toBe(true);

      // Compute throw still calls computePass.end() via try/finally.
      const ceBefore = computeEnds;
      throwOnDispatch = true;
      expect(() =>
        lifePass.encodePost({
          encoder: makeGuardedEncoder(),
          frameUniforms,
          sourceView,
          sourceWidth: 64,
          sourceHeight: 32,
          outputView,
          outputTexture,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: 4,
        }),
      ).toThrow('simulated compute throw');
      expect(computeEnds).toBe(ceBefore + 1);
      throwOnDispatch = false;

      // Render draw throw still calls renderPass.end() via try/finally.
      const reBefore = renderEnds;
      throwOnDraw = true;
      expect(() =>
        lifePass.encodePost({
          encoder: makeGuardedEncoder(),
          frameUniforms,
          sourceView,
          sourceWidth: 64,
          sourceHeight: 32,
          outputView,
          outputTexture,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: 5,
        }),
      ).toThrow('simulated draw throw');
      expect(renderEnds).toBe(reBefore + 1);
      throwOnDraw = false;

      // Immediate destroy drains both active and pending retired bloom mips cleanly.
      lifePass.encodePost({
        encoder: makeGuardedEncoder(),
        frameUniforms,
        sourceView,
        sourceWidth: 96,
        sourceHeight: 48,
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 6,
      });

      // Partial targets with non-finite outputWidth/Height fall back to ctx.width/height cleanly (#1671).
      const partialCtx = {
        device: lifeMock.device,
        encoder: makeGuardedEncoder(),
        colorView: sourceView,
        depthView: {} as GPUTextureView,
        frameUniforms,
        ring: skyPresetById('tuned').spec,
        quality: 'high' as const,
        width: 96,
        height: 48,
        resolvedHistory: true,
        targets: {
          historyWrite: sourceView,
          outputWidth: Number.NaN,
          outputHeight: 0,
        },
        outputView,
        outputTexture,
        outputFormat: 'rgba8unorm' as GPUTextureFormat,
      } as unknown as PostFrameContext;
      lifePass.encode(partialCtx);
      expect(partialCtx.postToneMapHooksRan).toBe(true);

      lifePass.destroy();
      expect(lifeMock.textures.every((t) => t.destroyed)).toBe(true);
      expect(lifeMock.buffers.every((b) => b.destroyed)).toBe(true);
      expect(renderBegins).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves pending ExposureStage reset flag when prepare() throws before completing (#1671)', async () => {
    vi.stubGlobal('GPUBufferUsage', {
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    try {
      let shouldThrowWrite = true;
      const writes: Float32Array[] = [];
      const device = {
        queue: {
          writeBuffer(
            _buf: GPUBuffer,
            _offset: number,
            data: ArrayBufferLike,
            byteOffset = 0,
            size = 0,
          ) {
            const view =
              data instanceof ArrayBuffer
                ? new Float32Array(data.slice(byteOffset, byteOffset + size))
                : new Float32Array(0);
            if (view.length === 20 && shouldThrowWrite) {
              shouldThrowWrite = false;
              throw new Error('simulated writeBuffer failure');
            }
            if (view.length === 20) writes.push(view);
          },
        },
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
        createShaderModule: () => ({}) as unknown as GPUShaderModule,
        createComputePipeline: () => ({}) as unknown as GPUComputePipeline,
        createRenderPipeline: () => ({}) as unknown as GPURenderPipeline,
        createSampler: () => ({}) as unknown as GPUSampler,
        createBindGroup: () => ({}) as unknown as GPUBindGroup,
        createTexture: () => ({ createView: () => ({}), destroy() {} }) as unknown as GPUTexture,
      } as unknown as GPUDevice;

      const pass = createPostPass();
      await pass.init(device, skyPresetById('tuned').spec);
      pass.setDials({ bloom: 0 });

      const enc = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder;
      const opts = {
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        sourceView: {} as GPUTextureView,
        sourceWidth: 64,
        sourceHeight: 32,
        outputView: {} as GPUTextureView,
        outputTexture: { width: 64, height: 32 } as unknown as GPUTexture,
        outputFormat: 'rgba8unorm' as GPUTextureFormat,
        quality: 'high' as const,
        frameIndex: 0,
      };

      expect(() => pass.encodePost(opts)).toThrow('simulated writeBuffer failure');
      // Retry frame must still carry resetFlag = 1 in ExposureParams slot 15.
      expect(pass.encodePost({ ...opts, frameIndex: 1 })).toBe(true);
      expect(writes[0]?.[15]).toBe(1);
      // Following frame clears resetFlag to 0.
      expect(pass.encodePost({ ...opts, frameIndex: 2 })).toBe(true);
      expect(writes[1]?.[15]).toBe(0);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('whitelists setDials/setExposureConfig keys, handles nullish ring/hooks/prototype quality, and isolates throwing destroy()', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      COPY_SRC: 4,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
    try {
      const destroyed: string[] = [];
      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc?: { label?: string }) => ({
          createView: () => ({}),
          destroy() {
            destroyed.push(desc?.label ?? 'tex');
            throw new Error('lost device tex destroy');
          },
        }),
        createBuffer: (desc?: { label?: string }) => ({
          destroy() {
            destroyed.push(desc?.label ?? 'buf');
            throw new Error('lost device buf destroy');
          },
        }),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const pass = createPostPass();
      await pass.init(device, skyPresetById('tuned').spec);

      // Unknown / prototype keys must not pollute dials or exposure config.
      pass.setDials(null as never);
      pass.setDials(JSON.parse('{"__proto__":{"polluted":1},"bogus":99,"bloom":0.5}'));
      expect((pass.dials as unknown as Record<string, unknown>).bogus).toBeUndefined();
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(pass.dials.bloom).toBe(0.5);

      pass.setExposureConfig(null as never);
      pass.setExposureConfig(JSON.parse('{"__proto__":{"polluted2":1},"bogus":99,"keyValue":0.4}'));
      expect(({} as Record<string, unknown>).polluted2).toBeUndefined();

      expect(() => pass.setRing(null as never)).not.toThrow();
      expect(() =>
        runPostToneMapHooks(
          null as never,
          [null as never],
          {} as GPUCommandEncoder,
          {} as GPUTextureView,
          {} as GPUTexture,
        ),
      ).not.toThrow();

      // Prototype quality key must not throw during encodePost.
      const enc = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          dispatchWorkgroupsIndirect() {},
          end() {},
        }),
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder;
      expect(
        pass.encodePost({
          encoder: enc,
          frameUniforms: {} as GPUBuffer,
          sourceView: {} as GPUTextureView,
          sourceWidth: 64,
          sourceHeight: 32,
          outputView: {} as GPUTextureView,
          outputTexture: { width: 64, height: 32 } as unknown as GPUTexture,
          outputFormat: 'rgba8unorm',
          quality: 'constructor' as never,
          frameIndex: 0,
        }),
      ).toBe(true);

      // Throwing buffer/texture destroy() must still tear down every stage (exposure, bloom, tonemap).
      expect(() => pass.destroy()).not.toThrow();
      expect(destroyed).toContain('post.exposure.params');
      expect(destroyed).toContain('post.exposure.state');
      expect(destroyed).toContain('post.bloom.gate.base');
      expect(destroyed).toContain('post.tonemap.params');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('orders manual-exposure tonemap behind sceneTex/bloomTex via VERTEX visibility and toggles autoExposure cleanly (#5060)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      COPY_SRC: 4,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
    try {
      const bindLayouts: Array<{ label?: string; entries: GPUBindGroupLayoutEntry[] }> = [];
      let computePasses = 0;
      let renderPasses = 0;
      let dispatchCount = 0;
      const tonemapParamWrites: Float32Array[] = [];

      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: (desc: { label?: string; entries: GPUBindGroupLayoutEntry[] }) => {
          bindLayouts.push(desc);
          return {};
        },
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: () => ({
          createView: () => ({}),
          destroy() {},
        }),
        createBuffer: (desc?: { label?: string }) => ({
          label: desc?.label ?? '',
          destroy() {},
        }),
        queue: {
          writeBuffer(
            buf: { label?: string },
            _off: number,
            src: ArrayBufferView | ArrayBuffer,
            byteOff = 0,
            size?: number,
          ) {
            if (buf.label === 'post.tonemap.params') {
              const view =
                src instanceof ArrayBuffer
                  ? new Float32Array(
                      src.slice(byteOff, size !== undefined ? byteOff + size : undefined),
                    )
                  : new Float32Array(
                      src.buffer.slice(
                        src.byteOffset + byteOff,
                        src.byteOffset + byteOff + (size ?? src.byteLength),
                      ),
                    );
              tonemapParamWrites.push(view);
            }
          },
        },
      } as unknown as GPUDevice;

      const pass = createPostPass();
      await pass.init(device, skyPresetById('tuned').spec);

      const tonemapLayout = bindLayouts.find((l) => l.label === 'post.tonemap');
      expect(tonemapLayout).toBeDefined();
      const b2 = tonemapLayout?.entries.find((e) => e.binding === 2);
      const b3 = tonemapLayout?.entries.find((e) => e.binding === 3);
      expect(b2?.visibility).toBe(1 | 2); // VERTEX | FRAGMENT for #5060 fence
      expect(b3?.visibility).toBe(1 | 2); // VERTEX | FRAGMENT for bloom fence

      const enc = {
        beginComputePass: () => {
          computePasses++;
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              dispatchCount++;
            },
            dispatchWorkgroupsIndirect() {
              dispatchCount++;
            },
            end() {},
          };
        },
        beginRenderPass: () => {
          renderPasses++;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {},
          };
        },
      } as unknown as GPUCommandEncoder;

      const frameOpts = {
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        sourceView: {} as GPUTextureView,
        sourceWidth: 1920,
        sourceHeight: 1080,
        outputView: {} as GPUTextureView,
        outputTexture: { width: 1920, height: 1080 } as unknown as GPUTexture,
        outputFormat: 'bgra8unorm' as GPUTextureFormat,
        quality: 'high' as const,
        frameIndex: 0,
        dtS: 0.016,
      };

      // 1. autoExposure: false, bloom: 0 -> skips compute pass cleanly, params[3] = 0
      pass.setDials({ autoExposure: false, bloom: 0 });
      expect(pass.encodePost(frameOpts)).toBe(true);
      expect(computePasses).toBe(0);
      expect(renderPasses).toBe(1);
      expect(tonemapParamWrites.at(-1)?.[3]).toBe(0);

      // 2. autoExposure: false, bloom: 1 -> runs bloom compute only, params[3] = 0
      pass.setDials({ autoExposure: false, bloom: 1 });
      expect(pass.encodePost({ ...frameOpts, frameIndex: 1 })).toBe(true);
      expect(computePasses).toBe(1);
      expect(renderPasses).toBe(2);
      expect(tonemapParamWrites.at(-1)?.[3]).toBe(0);
      const dispatchesBloomOnly = dispatchCount;
      expect(dispatchesBloomOnly).toBe(2); // csGateBloom + fused quarter-res csDownFused

      // 3. autoExposure: true, bloom: 1 -> restores exposure histogram + reduce + bloom cleanly
      pass.setDials({ autoExposure: true, bloom: 1 });
      expect(pass.encodePost({ ...frameOpts, frameIndex: 2 })).toBe(true);
      expect(computePasses).toBe(2);
      expect(renderPasses).toBe(3);
      expect(tonemapParamWrites.at(-1)?.[3]).toBe(1);
      expect(dispatchCount - dispatchesBloomOnly).toBe(4); // histogram + reduce + csGateBloom + fused csDownFused

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exports f16 WGSL + usingF16, freezes grainSeed under reducedMotion, applies output viewport, and tracks waitForPendingPipelines', async () => {
    expect(BLOOM_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(BLOOM_F16_WGSL).toContain('alias bf16 = f16;');
    expect(BLOOM_WGSL.startsWith('enable f16;\n')).toBe(false);
    expect(POST_TONEMAP_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(POST_TONEMAP_F16_WGSL).toContain('alias tf16 = f16;');
    expect(POST_TONEMAP_WGSL.startsWith('enable f16;\n')).toBe(false);
    for (const wgsl of [BLOOM_WGSL, BLOOM_F16_WGSL]) {
      expect(wgsl).toContain('fn sanitizeHdrF32(c: vec3<f32>) -> vec3<f32>');
      expect(wgsl).toContain('min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), MAX_FP16)');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }
    for (const wgsl of [POST_TONEMAP_WGSL, POST_TONEMAP_F16_WGSL]) {
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
      expect(wgsl).toContain('vec3<f32>(65504.0)');
      expect(wgsl).toContain(
        'let sunVis = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);',
      );
      expect(wgsl).toContain('frame.exposure.z >= -1e20 && frame.exposure.z <= 1e20');
    }

    // Runs cleanly with ZERO global WebGPU enum stubs (safe numeric bitflag fallbacks).
    vi.unstubAllGlobals();
    try {
      const tonemapParamWrites: Float32Array[] = [];
      const rpCalls: string[] = [];
      const computeGates: Array<() => void> = [];
      const renderGates: Array<() => void> = [];
      const device = {
        features: new Set<string>(['shader-f16']),
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createComputePipelineAsync: () =>
          new Promise<GPUComputePipeline>((resolve) => {
            computeGates.push(() => resolve({} as GPUComputePipeline));
          }),
        createRenderPipeline: () => ({}),
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((resolve) => {
            renderGates.push(() => resolve({} as GPURenderPipeline));
          }),
        createBindGroup: () => ({}),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createBuffer: (desc?: { label?: string }) => ({
          label: desc?.label ?? '',
          destroy() {},
        }),
        queue: {
          writeBuffer(
            buf: { label?: string },
            _off: number,
            src: ArrayBufferView | ArrayBuffer,
            byteOff = 0,
            size?: number,
          ) {
            if (buf.label === 'post.tonemap.params') {
              const view =
                src instanceof ArrayBuffer
                  ? new Float32Array(
                      src.slice(byteOff, size !== undefined ? byteOff + size : undefined),
                    )
                  : new Float32Array(
                      src.buffer.slice(
                        src.byteOffset + byteOff,
                        src.byteOffset + byteOff + (size ?? src.byteLength),
                      ),
                    );
              tonemapParamWrites.push(view);
            }
          },
        },
      } as unknown as GPUDevice;

      const pass = createPostPass({ reducedMotion: true });
      expect(pass.usingF16).toBe(false);
      expect(pass.reducedMotion).toBe(true);
      await pass.init(device, skyPresetById('tuned').spec);
      expect(pass.usingF16).toBe(true);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      const enc = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          dispatchWorkgroupsIndirect() {},
          end() {},
        }),
        beginRenderPass: () => ({
          setViewport(x: number, y: number, w: number, h: number) {
            rpCalls.push(`vp:${x},${y},${w},${h}`);
          },
          setScissorRect(x: number, y: number, w: number, h: number) {
            rpCalls.push(`sc:${x},${y},${w},${h}`);
          },
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder;

      const baseOpts = {
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        sourceView: {} as GPUTextureView,
        sourceWidth: 1280,
        sourceHeight: 720,
        outputView: {} as GPUTextureView,
        outputTexture: { width: 1280, height: 720 } as unknown as GPUTexture,
        outputFormat: 'bgra8unorm' as GPUTextureFormat,
        quality: 'high' as const,
        dtS: 0.016,
      };

      // 1. Reduced motion freezes grainSeed (params[23] === 0) across advancing frameIndex,
      //    deduplicates steady-state tonemap uniform uploads (0 bytes on frame 2), applies explicit
      //    viewport/scissor, and tracks both bloom + tonemap async compiles.
      expect(pass.usingF16).toBe(true);
      expect(pass.lastUsedF16).toBe(true);
      expect(pass.encodePost({ ...baseOpts, frameIndex: 13 })).toBe(true);
      expect(pass.lastUploadedBytes).toBe(128);
      expect(pass.encodePost({ ...baseOpts, frameIndex: 47 })).toBe(true);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(tonemapParamWrites).toHaveLength(1);
      expect(tonemapParamWrites[0]?.[23]).toBe(0);
      expect(rpCalls[0]).toBe('vp:0,0,1280,720');
      expect(rpCalls[1]).toBe('sc:0,0,1280,720');
      expect(pass.pendingSpecializedPipelineCount).toBeGreaterThanOrEqual(2);

      const waitPromise = pass.waitForPendingPipelines();
      for (const release of computeGates.splice(0)) release();
      for (const release of renderGates.splice(0)) release();
      await waitPromise;
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      // 2. Disabling reducedMotion resumes live per-frame grainSeed cycling without touching dials.
      pass.setReducedMotion(false);
      expect(pass.reducedMotion).toBe(false);
      expect(pass.encodePost({ ...baseOpts, frameIndex: 47 })).toBe(true);
      expect(pass.lastUploadedBytes).toBe(128);
      expect(tonemapParamWrites.at(-1)?.[23]).toBe(47);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards #5060 vsFull textureLoad fences in both f32/f16 WGSL and toggles FrameHookPass encode(ctx) autoExposure cleanly', async () => {
    for (const wgsl of [POST_TONEMAP_WGSL, POST_TONEMAP_F16_WGSL]) {
      expect(wgsl).toContain('if (params.exposureBloom.w <= 0.5 && vi == 0u)');
      expect(wgsl).toContain('textureLoad(sceneTex, vec2<i32>(0), 0).a * 0.0');
      expect(wgsl).toContain('textureLoad(bloomTex, vec2<i32>(0), 0).a * 0.0');
    }

    vi.unstubAllGlobals();
    let computePasses = 0;
    let renderPasses = 0;
    const device = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createRenderPipeline: () => ({}),
      createBindGroup: () => ({}),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBuffer: () => ({ destroy() {} }),
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    const hook = vi.fn();

    const enc = {
      beginComputePass: () => {
        computePasses++;
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          dispatchWorkgroupsIndirect() {},
          end() {},
        };
      },
      beginRenderPass: () => {
        renderPasses++;
        return {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    const ctx = {
      encoder: enc,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1920,
      height: 1080,
      quality: 'high',
      resolvedHistory: true,
      targets: {
        historyWrite: {} as GPUTextureView,
        outputWidth: 1920,
        outputHeight: 1080,
      },
      outputView: {} as GPUTextureView,
      outputTexture: { width: 1920, height: 1080 } as unknown as GPUTexture,
      outputFormat: 'bgra8unorm',
      postToneMapHooks: [hook],
      postToneMapHooksRan: false,
    } as unknown as PostFrameContext;

    pass.setDials({ autoExposure: false, bloom: 0 });
    pass.encode(ctx);
    expect(computePasses).toBe(0);
    expect(renderPasses).toBe(1);
    expect(ctx.postToneMapHooksRan).toBe(true);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(pass.exposureStateBuffer).not.toBeNull();

    ctx.postToneMapHooksRan = false;
    pass.setDials({ autoExposure: true, bloom: 1 });
    pass.encode(ctx);
    expect(computePasses).toBe(1);
    expect(renderPasses).toBe(2);
    expect(ctx.postToneMapHooksRan).toBe(true);
    expect(hook).toHaveBeenCalledTimes(2);

    pass.destroy();
  });

  it('schedules post.compute in 2 concurrent disjoint-buffer waves: (gate || histogram) -> (reduce || bloom) (#5297)', async () => {
    const pipelineOrder: string[] = [];
    const dev = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: (desc: { label?: string }) => ({ label: desc.label ?? '' }),
      createRenderPipeline: (desc: { label?: string }) => ({ label: desc.label ?? '' }),
      createBindGroup: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const pass = createPostPass();
    await pass.init(dev, skyPresetById('tuned').spec);

    let currentPipe = '';
    const enc = {
      beginComputePass: () => ({
        setPipeline(p: { label?: string }) {
          currentPipe = p?.label ?? '';
        },
        setBindGroup() {},
        dispatchWorkgroups() {
          pipelineOrder.push(currentPipe);
        },
        dispatchWorkgroupsIndirect() {
          pipelineOrder.push(`${currentPipe}:indirect`);
        },
        end() {},
      }),
      beginRenderPass: () => ({
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;

    pass.setDials({ autoExposure: true, bloom: 1 });
    expect(
      pass.encodePost({
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        sourceView: {} as GPUTextureView,
        sourceWidth: 2429,
        sourceHeight: 1518,
        outputView: {} as GPUTextureView,
        outputTexture: { width: 2880, height: 1800 } as unknown as GPUTexture,
        outputFormat: 'bgra8unorm',
        quality: 'high',
        frameIndex: 0,
        dtS: 0.016,
      }),
    ).toBe(true);

    expect(pipelineOrder).toEqual([
      'post.bloom.gate',
      'post.exposure.histogram',
      'post.exposure.reduce',
      'post.bloom.downFused:indirect',
    ]);
    pass.destroy();
  });

  it('disables star-disc exclusion in csHistogram for artificial-lit closed cylinders (#6261)', async () => {
    const expWrites: Float32Array[] = [];
    const dev = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createRenderPipeline: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: (desc: { label?: string }) => ({ label: desc.label ?? '', destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: {
        writeBuffer(
          buf: { label?: string },
          _offset: number,
          data: ArrayBufferLike | ArrayBufferView,
          byteOffset = 0,
          byteLength?: number,
        ) {
          if (buf?.label === 'post.exposure.params') {
            const view = ArrayBuffer.isView(data)
              ? new Float32Array(
                  data.buffer,
                  data.byteOffset + byteOffset,
                  (byteLength ?? data.byteLength) / 4,
                )
              : new Float32Array(data, byteOffset, (byteLength ?? data.byteLength) / 4);
            expWrites.push(new Float32Array(view));
          }
        },
      },
    } as unknown as GPUDevice;

    const pass = createPostPass();
    const baseSpec = skyPresetById('tuned').spec;
    const artificialCylinder = {
      ...baseSpec,
      ends: 'caps' as const,
      light: {
        kind: 'artificial' as const,
        artificial: { dayLengthS: 3600, phase: 0, condition: 1 },
      },
    };
    await pass.init(dev, artificialCylinder as never);

    const enc = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        dispatchWorkgroupsIndirect() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;

    expect(
      pass.encodePost({
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        sourceView: {} as GPUTextureView,
        sourceWidth: 1920,
        sourceHeight: 1080,
        outputView: {} as GPUTextureView,
        outputTexture: { width: 1920, height: 1080 } as unknown as GPUTexture,
        outputFormat: 'bgra8unorm',
        quality: 'low',
        frameIndex: 0,
        dtS: 0.016,
      }),
    ).toBe(true);

    // starExclusionCos > 1.5 cleanly disables wgCheckStar ray testing for artificial lighting.
    expect(expWrites.at(-1)?.[16]).toBe(2);
    pass.destroy();
  });
});
