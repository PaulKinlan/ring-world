import { emptyViewState, type FrameContext } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  buildGroundCoverPrepassShaderWgsl,
  buildGroundCoverRockPrepassShaderWgsl,
  buildGroundCoverRockShaderWgsl,
  buildGroundCoverShaderWgsl,
  GroundCoverPass,
} from './pass.ts';
import rockWgsl from './rock.wgsl?raw';
import scatterWgsl from './scatter.wgsl?raw';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

describe('GroundCoverPass non-finite timeS, view, and viewport guards (#977)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite timeS against poisoning wind uniforms and skips non-finite cam.h cleanly', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    });

    const writtenParams: Float32Array[] = [];
    let computeDispatches = 0;
    let renderDraws = 0;
    const paramsBufTag = { destroy() {}, tag: 'params' };

    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer(desc: GPUBufferDescriptor) {
        if (desc.label === 'groundcover params') return paramsBufTag;
        return { destroy() {} };
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: {
        writeBuffer(buf: unknown, _offset: number, data: ArrayBufferLike | ArrayBufferView) {
          if (buf === paramsBufTag) {
            const bytes = ArrayBuffer.isView(data)
              ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
              : new Float32Array(data);
            writtenParams.push(new Float32Array(bytes));
          }
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    await pass.init(device, ring);

    const makeCtx = (overrides: Partial<FrameContext> = {}): FrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              computeDispatches++;
            },
            end() {},
          }),
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexedIndirect() {
              renderDraws++;
            },
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'low',
        width: 640,
        height: 360,
        ...overrides,
      }) as FrameContext;

    // 1. Frame with non-finite cam.h skips compute and render passes cleanly.
    pass.encode(makeCtx({ view: { ...emptyViewState(), h: Number.NaN } }));
    expect(computeDispatches).toBe(0);
    expect(renderDraws).toBe(0);

    // 2. Valid frame followed by non-finite timeS + non-finite yaw/width/height uploads strictly finite uniforms.
    pass.encode(makeCtx({ timeS: 12.5 }));
    pass.encode(
      makeCtx({
        timeS: Number.NaN,
        width: Number.NaN,
        height: Number.POSITIVE_INFINITY,
        view: { ...emptyViewState(), h: 2, yaw: Number.NaN },
      }),
    );
    pass.encode(makeCtx({ timeS: 13.0 }));
    expect(computeDispatches).toBe(3);
    expect(renderDraws).toBe(6); // 3 frames x (grass clumps + procedural rocks)
    expect(writtenParams).toHaveLength(3);
    for (const buf of writtenParams) {
      // Check worldParams (12..15), camFwd (16..19), wind (316..319), prevWind (320..323), windOrigin (324..327).
      for (const idx of [
        12, 13, 14, 15, 16, 17, 18, 19, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325,
      ]) {
        expect(Number.isFinite(buf[idx]), `params[${idx}] must be finite`).toBe(true);
      }
    }

    pass.destroy();
  });

  it('coalesces into sharedColorPass when prepassRan reused and falls back cleanly otherwise (#1202)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    });

    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: { writeBuffer() {}, writeTexture() {} },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    await pass.init(device, ring);

    const sharedCalls: string[] = [];
    const sharedEncoder = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`vp:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`sc:${x},${y},${w},${h}`);
      },
      setPipeline() {
        sharedCalls.push('pipe');
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexedIndirect() {
        sharedCalls.push('draw');
      },
      end() {
        sharedCalls.push('end');
      },
    } as unknown as GPURenderPassEncoder;

    const openedDescs: GPURenderPassDescriptor[] = [];
    let standaloneEnds = 0;
    let throwOnDraw = false;

    const makeCtx = (overrides: Partial<HifiFrameContext> = {}): HifiFrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            openedDescs.push(desc);
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexedIndirect() {
                if (throwOnDraw) throw new Error('simulated groundcover draw throw');
              },
              end() {
                standaloneEnds++;
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'high',
        width: 1440,
        height: 900,
        ...overrides,
      }) as HifiFrameContext;

    // 1. Reused prepass + depth-attached sharedColorPass coalesces grass & rocks with 0 beginRenderPass calls.
    const hifiCtx = makeCtx({
      frameSeq: 7,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    });
    pass.preparePrepass(hifiCtx);
    expect(pass.hasPrepassWork).toBe(true);
    pass.encode(hifiCtx);
    expect(openedDescs).toHaveLength(0);
    expect(sharedCalls[0]).toBe('vp:0,0,1440,900');
    expect(sharedCalls[1]).toBe('sc:0,0,1440,900');
    expect(sharedCalls.filter((c) => c === 'draw')).toHaveLength(2);
    expect(sharedCalls).not.toContain('end');

    // 1b. Under 2x TAA dynres (1440x900 output / 720x450 internal) -> viewport/scissor use internal targets (#1354).
    sharedCalls.length = 0;
    const dynresCtx = makeCtx({
      frameSeq: 17,
      prepassRan: true,
      targets: {
        internalWidth: 720,
        internalHeight: 450,
        outputWidth: 1440,
        outputHeight: 900,
        views: {},
      } as unknown as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    });
    pass.preparePrepass(dynresCtx);
    pass.encode(dynresCtx);
    expect(openedDescs).toHaveLength(0);
    expect(sharedCalls[0]).toBe('vp:0,0,720,450');
    expect(sharedCalls[1]).toBe('sc:0,0,720,450');

    // 2. Without preparePrepass (`reused === false`), compute scatter ran on `ctx.encoder`,
    //    so encode must open a standalone depthReadOnly pass even if sharedColorPass was set.
    pass.encode(
      makeCtx({
        frameSeq: 8,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      }),
    );
    expect(openedDescs).toHaveLength(1);
    expect(openedDescs[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(standaloneEnds).toBe(1);

    // 3. Reused prepass with depthless sharedColorPass falls back to standalone depthReadOnly pass
    //    and closes it via try/finally even if drawing throws.
    const depthlessCtx = makeCtx({
      frameSeq: 9,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    });
    pass.preparePrepass(depthlessCtx);
    throwOnDraw = true;
    expect(() => pass.encode(depthlessCtx)).toThrow(/simulated groundcover draw throw/);
    expect(openedDescs).toHaveLength(2);
    expect(standaloneEnds).toBe(2);
    const desc2 = openedDescs[1] as GPURenderPassDescriptor;
    expect(Array.from(desc2.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc2.depthStencilAttachment?.view).toBeUndefined();

    // 4. beginRenderPass throwing must still clear transient attachment views in finally (#1488).
    throwOnDraw = false;
    let capturedThrowDesc: GPURenderPassDescriptor | undefined;
    const throwBeginCtx = makeCtx({
      frameSeq: 10,
      prepassRan: false,
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          capturedThrowDesc = desc;
          throw new Error('simulated beginRenderPass throw');
        },
      } as unknown as GPUCommandEncoder,
    });
    expect(() => pass.encode(throwBeginCtx)).toThrow(/simulated beginRenderPass throw/);
    expect(Array.from(capturedThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedThrowDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('guards solar-opposition normalize NaNs and internalSize fallback in grass & rock WGSL (#1488)', () => {
    expect(groundcoverWgsl).toContain('vLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('nLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('sunLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('hvLen2 > 1e-8');
    expect(rockWgsl).toContain('vLen2 > 1e-8');
    expect(rockWgsl).toContain('nLen2 > 1e-8');
    expect(rockWgsl).toContain('sunLen2 > 1e-8');
    expect(rockWgsl).toContain('hvLen2 > 1e-8');
    expect(rockWgsl).toContain('frame.viewport.zw');
    expect(rockWgsl).toContain('frame.internalSize.zw');
  });

  it('builds slim prepass WGSL without lighting deps and uses workgroup-batched scatter atomics (#736)', () => {
    const prepassWgsl = buildGroundCoverPrepassShaderWgsl();
    expect(prepassWgsl).toContain('fn vsPrepass');
    expect(prepassWgsl).toContain('fn fsPrepass');
    expect(prepassWgsl).not.toContain('fn ambientAt(');
    expect(prepassWgsl).not.toContain('fn shadowAt(');
    expect(prepassWgsl).not.toContain('fn shadeFoliage(');

    const rockPrepassWgsl = buildGroundCoverRockPrepassShaderWgsl();
    expect(rockPrepassWgsl).toContain('fn vsRockPrepass');
    expect(rockPrepassWgsl).toContain('fn fsRockPrepass');
    expect(rockPrepassWgsl).not.toContain('fn ambientAt(');
    expect(rockPrepassWgsl).not.toContain('fn shadowAt(');

    const litWgsl = buildGroundCoverShaderWgsl();
    expect(litWgsl).toContain('shadeFoliage');
    expect(litWgsl).not.toContain('fn vsPrepass');

    const rockLitWgsl = buildGroundCoverRockShaderWgsl();
    expect(rockLitWgsl).toContain('fn fsRock');
    expect(rockLitWgsl).not.toContain('fn vsRockPrepass');

    // Workgroup-batched clump scatter atomics keep barriers outside evalScatterCell early returns.
    expect(scatterWgsl).toContain('var<workgroup> wgClumpCount: atomic<u32>;');
    expect(scatterWgsl).toContain('fn evalScatterCell(');
    expect(scatterWgsl).toContain('@builtin(workgroup_id) wgid: vec3<u32>');
  });
});
