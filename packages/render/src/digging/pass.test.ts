import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildDiggingShaderWgsl,
  createDiggingPass,
  DIGGING_HDR_CAP,
  DIGGING_SHADER_F16_WGSL,
  DIGGING_SHADER_WGSL,
  type DiggingActiveCutout,
  DiggingPass,
  diggingOneillBandPairCount,
  isDiggingPosInOneillWindow,
  safeDiggingDeltaS,
  wrapDiggingAbsS,
} from './pass.ts';
import type { DigChunkMesh } from './types.ts';
import { DIG_FOUNDATION_FLAG } from './types.ts';

function fakeMesh(minS = 0, maxS = 16, minU = 0, maxU = 16, minH = 0, maxH = 8): DigChunkMesh {
  return {
    positions: new Float32Array(9),
    normals: new Int8Array(12),
    materials: new Uint8Array(3),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    indexCount: 3,
    bounds: { minS, minU, minH, maxS, maxU, maxH },
  };
}

describe('DiggingPass lifecycle and option guards', () => {
  it('sanitizes non-finite constructor options, ignores non-finite origins, and destroys previous GPU buffers on re-init', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    };
    try {
      const pass = new DiggingPass({
        maxChunks: Number.NaN,
        maxVertexBytes: -20,
        maxIndexBytes: 3,
        maxUploadsPerFrame: Number.NaN,
        uploadSliceMs: Number.NaN,
      });

      pass.enqueueChunk('bad-origin', { ts0: Number.NaN, s: 0, u: 0, h: 0 }, fakeMesh());
      expect(pass.stats.pendingUploads).toBe(0);
      pass.enqueueChunk('good-origin', { ts0: 0, s: 1, u: 2, h: 3 }, fakeMesh());
      expect(pass.stats.pendingUploads).toBe(1);

      const created: Array<{ label: string; destroyed: boolean }> = [];
      const mockDevice = {
        createBuffer: (desc: { label?: string }) => {
          const rec = { label: desc.label ?? 'buf', destroyed: false };
          created.push(rec);
          return {
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      await pass.init(mockDevice, {} as RingSpec);
      const firstBatch = created.slice();
      expect(firstBatch).toHaveLength(4);
      expect(firstBatch.every((b) => !b.destroyed)).toBe(true);

      // Re-init must destroy all 4 prior GPU buffers (vertex atlas, index atlas, palette, instance).
      await pass.init(mockDevice, {} as RingSpec);
      expect(firstBatch.every((b) => b.destroyed)).toBe(true);
      const secondBatch = created.slice(4);
      expect(secondBatch).toHaveLength(4);
      expect(secondBatch.every((b) => !b.destroyed)).toBe(true);

      pass.destroy();
      expect(secondBatch.every((b) => b.destroyed)).toBe(true);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('frustum-culls chunks strictly behind or beside the camera while drawing visible chunks', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevVertex = globalThis.GPUBufferUsage?.VERTEX;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: prevVertex ?? 0x20,
      INDEX: 0x10,
    };
    try {
      const draws: number[] = [];
      const mockDevice = {
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const makeCtx = (yaw: number, s = 0) =>
        ({
          device: mockDevice,
          encoder: {
            beginRenderPass: () => ({
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              setVertexBuffer: vi.fn(),
              setIndexBuffer: vi.fn(),
              drawIndexed: vi.fn(() => draws.push(1)),
              end: vi.fn(),
            }),
          },
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: 1,
          frameSeq: undefined,
          origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
          view: { ts0: 0, s, u: 8, h: 6, yaw, pitch: 0, fovRad: 1.0, timeS: 0 },
          ring: debugRing(),
        }) as unknown as HifiFrameContext;

      const pass = new DiggingPass({ maxChunks: 16, maxUploadsPerFrame: 16, uploadSliceMs: 0 });
      await pass.init(mockDevice, debugRing());
      pass.enqueueChunk('in-front', { ts0: 0, s: 40, u: 0, h: 0 }, fakeMesh());
      pass.enqueueChunk('behind', { ts0: 0, s: -80, u: 0, h: 0 }, fakeMesh());

      // Facing +s (yaw = 0): only 'in-front' draws.
      pass.encode(makeCtx(0));
      expect(pass.stats.residentChunks).toBe(2);
      expect(pass.stats.drawnChunks).toBe(1);
      expect(draws).toHaveLength(1);

      // Turning around to face -s (yaw = Math.PI): only 'behind' draws.
      draws.length = 0;
      pass.encode(makeCtx(Math.PI));
      expect(pass.stats.drawnChunks).toBe(1);
      expect(draws).toHaveLength(1);

      // Looking +u away from both: 0 draws and 0 render pass begins.
      draws.length = 0;
      pass.encode(makeCtx(Math.PI * 0.5));
      expect(pass.stats.drawnChunks).toBe(0);
      expect(draws).toHaveLength(0);

      pass.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('guards extreme ts0 modS overflow, malformed chunk uploads, NaN radiusM/bounds, and try/finally pass.end() (#981)', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: 0x20,
      INDEX: 0x10,
    };
    try {
      const instanceWrites: Float32Array[] = [];
      let throwDraw = false;
      let passEnded = 0;
      const mockDevice = {
        createBuffer: (desc: { label?: string }) => ({ label: desc.label, destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer(
            buf: { label?: string },
            _off: number,
            data: ArrayBufferView,
            dataOff = 0,
            size?: number,
          ) {
            if (buf.label === 'digging-chunk-instances' && data instanceof Float32Array) {
              const count = size ?? data.length - dataOff;
              instanceWrites.push(new Float32Array(data.subarray(dataOff, dataOff + count)));
            }
          },
        },
      } as unknown as GPUDevice;

      const makeCtx = (radiusM: number, ts0 = 0) =>
        ({
          device: mockDevice,
          encoder: {
            beginRenderPass: () => ({
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              setVertexBuffer: vi.fn(),
              setIndexBuffer: vi.fn(),
              drawIndexed: vi.fn(() => {
                if (throwDraw) throw new Error('drawIndexed error');
              }),
              end: vi.fn(() => {
                passEnded += 1;
              }),
            }),
          },
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: 1,
          frameSeq: undefined,
          origin: { absS: 0, ts0, s: 0, u: 0, h: 0 },
          view: { ts0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 0 },
          ring: { ...debugRing(), radiusM },
        }) as unknown as HifiFrameContext;

      const pass = new DiggingPass({ maxChunks: 16, maxUploadsPerFrame: 16, uploadSliceMs: 0 });
      await pass.init(mockDevice, debugRing());

      // Malformed chunk must not abort valid chunk upload or throw out of encode().
      pass.enqueueChunk(
        'bad-mesh',
        { ts0: 1e305, s: 10, u: 0, h: 0 },
        { ...fakeMesh(), indexCount: -1 },
      );
      // Huge finite ts0 must not overflow ts0 * TILE_BASE_M into NaN modS.
      pass.enqueueChunk('huge-ts0', { ts0: 1e305, s: 40, u: 0, h: 0 }, fakeMesh());
      // Non-finite bounds with NaN radiusM must not leak NaN into frustum culling.
      pass.enqueueChunk(
        'inf-bounds',
        { ts0: 1e305, s: 40, u: 0, h: 0 },
        fakeMesh(Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY),
      );

      expect(() => pass.encode(makeCtx(Number.NaN, 1e305))).not.toThrow();
      expect(pass.stats.residentChunks).toBe(2);
      expect(pass.stats.drawnChunks).toBe(2);
      expect(instanceWrites.length).toBeGreaterThan(0);
      for (const v of instanceWrites[0] as Float32Array) {
        expect(Number.isFinite(v)).toBe(true);
      }

      // Even if drawIndexed throws, encode() must close the render pass cleanly via try/finally.
      throwDraw = true;
      passEnded = 0;
      expect(() => pass.encode(makeCtx(1e6, 1e305))).toThrow('drawIndexed error');
      expect(passEnded).toBe(1);

      const wgsl = buildDiggingShaderWgsl();
      expect(wgsl).toContain('inverseSqrt(max(localLen2, 1e-12))');
      // #1121: triplanar analytic-gradient rock/strata relief, machined foundation bevels,
      // and vertex-hoisted @invariant vsPrepass prevClip (no periodic fastSin plaid).
      expect(wgsl).toContain('fn vsPrepass(');
      expect(wgsl).toContain('@invariant @builtin(position) pos: vec4<f32>');
      expect(wgsl).toContain('fn digNoise2Grad(');
      expect(wgsl).toContain('fn digFoundationDetail(');
      expect(wgsl).not.toContain('fn fastSin(');
      pass.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('coalesces into M1.5 sharedColorPass when prepassRan && shared.hasDepth and falls back cleanly otherwise (#1217)', async () => {
    const prevStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
    const prevUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: 0x20,
      INDEX: 0x10,
    };
    try {
      const pipelines = new Map<string, { label: string }>();
      const mockDevice = {
        createBuffer: (desc: { label?: string }) => ({ label: desc.label, destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: (desc: { label?: string }) => {
          const p = { label: desc.label ?? '' };
          pipelines.set(p.label, p);
          return p;
        },
        createBindGroup: () => ({}),
        queue: { writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass = new DiggingPass({ maxChunks: 8, maxUploadsPerFrame: 8, uploadSliceMs: 0 });
      await pass.init(mockDevice, debugRing());
      pass.enqueueChunk('c0', { ts0: 0, s: 20, u: 0, h: 0 }, fakeMesh());

      let beginRenderPassCalls = 0;
      let fallbackEnds = 0;
      let lastDesc: GPURenderPassDescriptor | null = null;
      const makePassStub = (onDraw?: () => void) => ({
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(() => {
          onDraw?.();
        }),
        end: vi.fn(() => {
          fallbackEnds += 1;
        }),
      });

      const makeCtx = (overrides: Partial<HifiFrameContext> = {}): HifiFrameContext =>
        ({
          device: mockDevice,
          encoder: {
            beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
              beginRenderPassCalls += 1;
              lastDesc = desc;
              return makePassStub();
            }),
          },
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color' } as unknown as GPUTextureView,
          depthView: { tag: 'depth' } as unknown as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: 1,
          frameSeq: undefined,
          origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
          view: { ts0: 0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 0 },
          ring: debugRing(),
          ...overrides,
        }) as unknown as HifiFrameContext;

      // 1. Coalesced path: prepassRan === true and sharedColorPass.hasDepth === true.
      const sharedEnc = makePassStub();
      pass.encode(
        makeCtx({
          prepassRan: true,
          sharedColorPass: {
            encoder: sharedEnc as unknown as GPURenderPassEncoder,
            hasDepth: true,
          },
        }),
      );
      expect(beginRenderPassCalls).toBe(0);
      expect(sharedEnc.setViewport).toHaveBeenCalledWith(0, 0, 1920, 1080, 0, 1);
      expect(sharedEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
      expect(sharedEnc.setPipeline).toHaveBeenCalledWith(pipelines.get('digging-lit-equal'));
      expect(sharedEnc.drawIndexed).toHaveBeenCalledTimes(1);
      expect(sharedEnc.end).not.toHaveBeenCalled();

      // 1b. Under M1.5 TAA dynamic resolution, viewport/scissor use targets.internalWidth/Height.
      const dynEnc = makePassStub();
      pass.encode(
        makeCtx({
          prepassRan: true,
          width: 1920,
          height: 1080,
          targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
          sharedColorPass: {
            encoder: dynEnc as unknown as GPURenderPassEncoder,
            hasDepth: true,
          },
        }),
      );
      expect(beginRenderPassCalls).toBe(0);
      expect(dynEnc.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(dynEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
      expect(dynEnc.drawIndexed).toHaveBeenCalledTimes(1);
      expect(dynEnc.end).not.toHaveBeenCalled();

      // 2. Fallback when sharedColorPass is depthless (!hasDepth).
      pass.encode(
        makeCtx({
          prepassRan: true,
          sharedColorPass: {
            encoder: makePassStub() as unknown as GPURenderPassEncoder,
            hasDepth: false,
          },
        }),
      );
      expect(beginRenderPassCalls).toBe(1);
      expect(fallbackEnds).toBe(1);
      // Attachment views must be cleared in finally so stale textures are never retained.
      const colorAtt = Array.from(
        (lastDesc as unknown as GPURenderPassDescriptor).colorAttachments,
      )[0];
      expect(colorAtt?.view).toBeUndefined();
      expect(
        (lastDesc as unknown as GPURenderPassDescriptor).depthStencilAttachment?.view,
      ).toBeUndefined();

      // 3. Fallback when prepassRan is false (needs depth-writing greater pipeline).
      pass.encode(
        makeCtx({
          prepassRan: false,
          sharedColorPass: {
            encoder: makePassStub() as unknown as GPURenderPassEncoder,
            hasDepth: true,
          },
        }),
      );
      expect(beginRenderPassCalls).toBe(2);
      expect(fallbackEnds).toBe(2);

      pass.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('compiles pipelines asynchronously with #initToken before allocating VRAM, handles throws/partial targets, and deduplicates prepass->encode when frameSeq is undefined (#1487)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: 0x20,
      INDEX: 0x10,
    });
    try {
      // 1. Mid-init destroy() cancels before allocating DigAtlasPool / palette / instance buffers.
      const gates: Array<() => void> = [];
      const buffers1: Array<{ label: string; destroyed: boolean }> = [];
      const deferredDevice = {
        createBuffer: vi.fn((desc: { label?: string }) => {
          const rec = { label: desc.label ?? 'buf', destroyed: false };
          buffers1.push(rec);
          return {
            destroy: vi.fn(() => {
              rec.destroyed = true;
            }),
          };
        }),
        createBindGroupLayout: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})),
        createRenderPipelineAsync: vi.fn(
          () =>
            new Promise<GPURenderPipeline>((resolve) => {
              gates.push(() => resolve({} as GPURenderPipeline));
            }),
        ),
        queue: { writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass1 = new DiggingPass({ maxChunks: 8 });
      const initP = pass1.init(deferredDevice, debugRing());
      expect(gates).toHaveLength(5); // all 5 pipelines compiled in parallel
      expect(buffers1).toHaveLength(0); // 12 MiB atlas pool not allocated yet
      pass1.destroy();
      for (const g of gates) g();
      await initP;
      expect(buffers1).toHaveLength(0);

      // 2. Partial targets fallback, throw-safe beginRenderPass view clearing, and frameSeq===undefined dedup.
      const writeBufferSpy = vi.fn();
      const okDevice = {
        createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
        createBindGroupLayout: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({})),
        queue: { writeBuffer: writeBufferSpy },
      } as unknown as GPUDevice;

      const pass2 = new DiggingPass({ maxChunks: 8, maxUploadsPerFrame: 1, uploadSliceMs: 0 });
      await pass2.init(okDevice, debugRing());
      pass2.enqueueChunk('c1', { ts0: 0, s: 20, u: 0, h: 0 }, fakeMesh());
      pass2.enqueueChunk('c2', { ts0: 0, s: 25, u: 0, h: 0 }, fakeMesh());

      const sharedEnc = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      };
      const prepassEnc = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
      };
      let capturedDesc: GPURenderPassDescriptor | undefined;
      const sameFrameEncoder = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          capturedDesc = desc;
          throw new Error('beginRenderPass boom');
        }),
      } as unknown as GPUCommandEncoder;

      const frameCtx = {
        device: okDevice,
        encoder: sameFrameEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: { label: 'c' } as unknown as GPUTextureView,
        depthView: { label: 'd' } as unknown as GPUTextureView,
        width: 1920,
        height: 1080,
        quality: 'high',
        timeS: 0,
        dtS: 1 / 60,
        frameIndex: 1,
        frameSeq: undefined,
        prepassRan: true,
        targets: { internalWidth: 0, internalHeight: Number.NaN },
        sharedColorPass: {
          encoder: sharedEnc as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
        origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
        view: { ts0: 0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 0 },
        ring: debugRing(),
      } as unknown as HifiFrameContext;

      // prepass() drains maxUploadsPerFrame=1 chunk ('c1'); encode() on the SAME encoder with frameSeq=undefined
      // must NOT drain a 2nd chunk ('c2') in the same frame, and must fall back from invalid internalWidth=0 to 1920x1080.
      pass2.prepass(frameCtx, prepassEnc as unknown as GPURenderPassEncoder);
      expect(pass2.stats.totalUploads).toBe(1);
      pass2.encode(frameCtx);
      expect(pass2.stats.totalUploads).toBe(1);
      expect(sharedEnc.setViewport).toHaveBeenCalledWith(0, 0, 1920, 1080, 0, 1);
      expect(sharedEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 1920, 1080);

      // Standalone beginRenderPass throw must clear attachment views in finally.
      expect(() =>
        pass2.encode({ ...frameCtx, sharedColorPass: undefined } as HifiFrameContext),
      ).toThrow('beginRenderPass boom');
      expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
      expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

      pass2.destroy();

      // 3. WGSL guards zero-length normalizations and falls back from internalSize to viewport.
      const wgsl = buildDiggingShaderWgsl();
      expect(wgsl).toContain('rotNLen2 > 1e-8');
      expect(wgsl).toContain('baseWorldNLen2 > 1e-8');
      expect(wgsl).toContain('sunLen2 > 1e-8');
      expect(wgsl).toContain('pertRawLen2 > 1e-8');
      expect(wgsl).toContain('frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('isolates throwing destroy() calls, avoids stale bindGroup cache on createBindGroup throw, clears views if pass.end() throws, and uses conditional foundation noise (#1893)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: 0x20,
      INDEX: 0x10,
    });
    try {
      const destroyedLabels: string[] = [];
      let failBindGroup = false;
      let bindGroupCalls = 0;
      const mockDevice = {
        createBuffer: vi.fn((desc: { label?: string }) => {
          const label = desc.label ?? 'buf';
          return {
            label,
            destroy: vi.fn(() => {
              destroyedLabels.push(label);
              if (label === 'digging-material-palette') {
                throw new Error('palette destroy device lost');
              }
            }),
          };
        }),
        createBindGroupLayout: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => {
          bindGroupCalls += 1;
          if (failBindGroup) throw new Error('bindGroup creation failed');
          return { id: bindGroupCalls } as unknown as GPUBindGroup;
        }),
        queue: { writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass = new DiggingPass({ maxChunks: 8, maxUploadsPerFrame: 8, uploadSliceMs: 0 });
      await pass.init(mockDevice, debugRing());
      pass.enqueueChunk('c0', { ts0: 0, s: 20, u: 0, h: 0 }, fakeMesh());

      const uniformsA = { id: 'A' } as unknown as GPUBuffer;
      const uniformsB = { id: 'B' } as unknown as GPUBuffer;
      let capturedDesc: GPURenderPassDescriptor | undefined;
      let throwOnEnd = false;
      const makeCtx = (frameUniforms: GPUBuffer) =>
        ({
          device: mockDevice,
          encoder: {
            beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
              capturedDesc = desc;
              return {
                setPipeline: vi.fn(),
                setBindGroup: vi.fn(),
                setVertexBuffer: vi.fn(),
                setIndexBuffer: vi.fn(),
                drawIndexed: vi.fn(),
                end: vi.fn(() => {
                  if (throwOnEnd) throw new Error('pass.end() failed');
                }),
              };
            }),
          },
          frameUniforms,
          colorView: { tag: 'c' } as unknown as GPUTextureView,
          depthView: { tag: 'd' } as unknown as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: 1,
          frameSeq: undefined,
          origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
          view: { ts0: 0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 0 },
          ring: debugRing(),
        }) as unknown as HifiFrameContext;

      // Seed bindGroup for uniformsA.
      pass.encode(makeCtx(uniformsA));
      expect(bindGroupCalls).toBe(1);

      // Failure creating bindGroup for uniformsB must NOT poison #cachedFrameUniforms with uniformsB.
      failBindGroup = true;
      expect(() => pass.encode(makeCtx(uniformsB))).toThrow('bindGroup creation failed');
      failBindGroup = false;
      pass.encode(makeCtx(uniformsB));
      expect(bindGroupCalls).toBe(3);

      // Throwing pass.end() must still clear color & depth attachment views in nested finally.
      throwOnEnd = true;
      expect(() => pass.encode(makeCtx(uniformsB))).toThrow('pass.end() failed');
      expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
      expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

      // destroy() must still release instanceBuffer even when paletteBuffer.destroy() throws.
      expect(() => pass.destroy()).not.toThrow();
      expect(destroyedLabels).toContain('digging-atlas-vertices');
      expect(destroyedLabels).toContain('digging-atlas-indices');
      expect(destroyedLabels).toContain('digging-material-palette');
      expect(destroyedLabels).toContain('digging-chunk-instances');

      // Conditional foundation micro-grain branch replaces eager select(digNoise2Grad).
      const wgsl = buildDiggingShaderWgsl();
      expect(wgsl).toContain('var brush = 0.5;');
      expect(wgsl).not.toContain('let brush = select(0.5, digNoise2Grad(');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('DiggingPass Phase 2 WGSL f16 and lazy specialization', () => {
  it('buildDiggingShaderWgsl emits conservative overrides and gates enable f16 on useF16', () => {
    const f32Wgsl = buildDiggingShaderWgsl();
    expect(buildDiggingShaderWgsl(false)).toBe(f32Wgsl);
    expect(f32Wgsl).toContain('alias hf = f32;');
    expect(f32Wgsl).toContain('override DIG_HAS_FOUNDATION: bool = true;');
    expect(f32Wgsl).toContain('override DIG_HAS_ROCK: bool = true;');
    expect(f32Wgsl).toContain('override DIG_DETAIL_TIER: u32 = 2u;');
    expect(f32Wgsl).toContain('override DIG_LARGE_RING: bool = false;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).not.toContain('alias hf = f16;');

    const f16Wgsl = buildDiggingShaderWgsl(true);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias hf = f16;');
    expect(f16Wgsl).not.toContain('alias hf = f32;');
    expect(f16Wgsl).toContain('fn digHash24(');
    expect(f16Wgsl).toContain(') -> vec4<f32>');
    expect(f16Wgsl).toContain('var brush = 0.5;');
    expect(f16Wgsl).toContain('sunLen2 > 1e-8');
    expect(f16Wgsl).toContain('pertRawLen2 > 1e-8');
  });

  it('detects shader-f16, compiles lazy async specializations once, falls back cleanly, and cancels stale async compiles on destroy', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      VERTEX: 0x20,
      INDEX: 0x10,
      COPY_DST: 0x08,
    });
    try {
      const shaderCodes: string[] = [];
      const syncLabels: string[] = [];
      const asyncCalls: Array<{
        label: string;
        vertexConstants?: Record<string, number>;
        fragmentConstants?: Record<string, number>;
        resolve: (pipeline: GPURenderPipeline) => void;
      }> = [];
      const setPipelineLog: string[] = [];
      let deferAsync = false;

      const makeMockDevice = (withF16: boolean) =>
        ({
          features: new Set(withF16 ? ['shader-f16'] : []),
          createBuffer: () => ({ destroy: vi.fn() }),
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createBindGroup: () => ({}),
          createShaderModule: (desc: { code: string }) => {
            shaderCodes.push(desc.code);
            return {};
          },
          createRenderPipeline: (desc: { label?: string }) => {
            const label = desc.label ?? 'sync';
            syncLabels.push(label);
            return { label } as unknown as GPURenderPipeline;
          },
          createRenderPipelineAsync: (desc: {
            label?: string;
            vertex?: { constants?: Record<string, number> };
            fragment?: { constants?: Record<string, number> };
          }) => {
            const label = desc.label ?? 'async';
            if (!deferAsync) {
              // Initial 5 default pipelines resolve immediately.
              return Promise.resolve({ label } as unknown as GPURenderPipeline);
            }
            return new Promise<GPURenderPipeline>((resolve) => {
              asyncCalls.push({
                label,
                vertexConstants: desc.vertex?.constants,
                fragmentConstants: desc.fragment?.constants,
                resolve,
              });
            });
          },
          queue: { writeBuffer: vi.fn() },
        }) as unknown as GPUDevice;

      const pass = new DiggingPass();
      const ring: RingSpec = {
        ...debugRing(),
        radiusM: 1_000_000,
        circumferenceM: 2 * Math.PI * 1_000_000,
      };
      // First verify non-f16 fallback omits enable f16;.
      await pass.init(makeMockDevice(false), ring);
      expect(shaderCodes[0]).not.toContain('enable f16;');

      // Re-init with shader-f16 enabled; init compiles default pipelines, then defer lazy specs.
      await pass.init(makeMockDevice(true), ring);
      expect(shaderCodes[1]?.startsWith('enable f16;\n')).toBe(true);
      deferAsync = true;

      const rockMesh = fakeMesh(0, 16, 0, 16, 0, 8);
      rockMesh.materials.fill(2);
      pass.enqueueChunk('rock-0', { ts0: 0, s: 20, u: 0, h: 0 }, rockMesh);

      const makeEncoder = () => {
        const passEnc = {
          setPipeline: (p: { label?: string }) => {
            setPipelineLog.push(p.label ?? 'unknown');
          },
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          end: vi.fn(),
        };
        return {
          encoder: {
            beginRenderPass: vi.fn(() => passEnc),
          } as unknown as GPUCommandEncoder,
          passEnc: passEnc as unknown as GPURenderPassEncoder,
        };
      };

      const makeCtx = (camS: number, seq: number, prepassRan = false): HifiFrameContext => {
        const { encoder } = makeEncoder();
        return {
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: seq,
          frameSeq: seq,
          prepassRan,
          origin: { absS: camS, ts0: 0, s: camS, u: 0, h: 0 },
          view: { ts0: 0, s: camS, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.15, timeS: 0 },
          ring,
        } as unknown as HifiFrameContext;
      };

      // Frame 1 close rock-only large ring: uses fallback digging-lit-greater while queuing async spec.
      pass.encode(makeCtx(0, 1, false));
      expect(setPipelineLog.at(-1)).toBe('digging-lit-greater');
      expect(asyncCalls).toHaveLength(1);
      expect(asyncCalls[0]?.label).toBe('digging-lit-greater-s26');
      expect(asyncCalls[0]?.vertexConstants).toEqual({ DIG_LARGE_RING: 1 });
      expect(asyncCalls[0]?.fragmentConstants).toEqual({
        DIG_HAS_FOUNDATION: 0,
        DIG_HAS_ROCK: 1,
        DIG_DETAIL_TIER: 2,
      });

      // Frame 2 while still pending must not duplicate async compile.
      pass.encode(makeCtx(0, 2, false));
      expect(asyncCalls).toHaveLength(1);
      expect(setPipelineLog.at(-1)).toBe('digging-lit-greater');

      // Resolve async pipeline and verify Frame 3 switches to specialized pipeline.
      asyncCalls[0]?.resolve({ label: asyncCalls[0].label } as unknown as GPURenderPipeline);
      await Promise.resolve();
      pass.encode(makeCtx(0, 3, false));
      expect(setPipelineLog.at(-1)).toBe('digging-lit-greater-s26');

      // Far camera >= 68 m selects DIG_DETAIL_TIER: 0 -> key = 0 | 2 | (0 << 2) | 16 = 18.
      pass.encode(makeCtx(-120, 4, false));
      expect(asyncCalls).toHaveLength(2);
      expect(asyncCalls[1]?.label).toBe('digging-lit-greater-s18');
      expect(asyncCalls[1]?.fragmentConstants).toEqual({
        DIG_HAS_FOUNDATION: 0,
        DIG_HAS_ROCK: 1,
        DIG_DETAIL_TIER: 0,
      });

      // Shared prepass (frameSeq 5) compiles digging-prepass-s6 (no DIG_DETAIL_TIER) and lit-equal-s26.
      const preCtx = makeCtx(0, 5, true);
      const { passEnc } = makeEncoder();
      pass.prepass(preCtx, passEnc);
      pass.encode(preCtx);
      expect(asyncCalls).toHaveLength(4);
      expect(asyncCalls[2]?.label).toBe('digging-prepass-s6');
      expect(asyncCalls[2]?.fragmentConstants).toEqual({
        DIG_HAS_FOUNDATION: 0,
        DIG_HAS_ROCK: 1,
      });
      expect(asyncCalls[3]?.label).toBe('digging-lit-equal-s26');

      // Upload a foundation-only chunk (after clearing rock chunk) -> DIG_HAS_FOUNDATION=1, DIG_HAS_ROCK=0.
      pass.clearChunks();
      const foundMesh = fakeMesh(0, 16, 0, 16, 0, 8);
      foundMesh.materials.fill(DIG_FOUNDATION_FLAG | 5);
      pass.enqueueChunk('found-0', { ts0: 0, s: 20, u: 0, h: 0 }, foundMesh);
      pass.encode(makeCtx(0, 6, false));
      expect(asyncCalls).toHaveLength(5);
      expect(asyncCalls[4]?.fragmentConstants).toEqual({
        DIG_HAS_FOUNDATION: 1,
        DIG_HAS_ROCK: 0,
        DIG_DETAIL_TIER: 2,
      });

      // Resolving pending async pipeline after destroy() must be ignored cleanly.
      const pendingAfterDestroy = asyncCalls[4];
      expect(pendingAfterDestroy).toBeDefined();
      pass.destroy();
      await pass.waitForPendingPipelines();
      expect(() => {
        pendingAfterDestroy?.resolve({
          label: pendingAfterDestroy.label,
        } as unknown as GPURenderPipeline);
      }).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies standalone HiFi-TAA viewport, settles waitForPendingPipelines, and tints excavation fill with star color', async () => {
    const wgsl = buildDiggingShaderWgsl(true);
    expect(wgsl).toContain('starTintH');
    expect(wgsl).toContain('warmCreviceH');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    try {
      const ring = debugRing();
      const resolvers: Array<() => void> = [];
      let deferSpec = false;
      const device = {
        features: new Set<string>(['shader-f16']),
        createShaderModule: vi.fn(() => ({})),
        createBindGroupLayout: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createBindGroup: vi.fn(() => ({})),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
        queue: { writeBuffer: vi.fn() },
        createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
          const pipe = { label: desc.label } as unknown as GPURenderPipeline;
          if (deferSpec && (desc.vertex.constants || desc.fragment?.constants)) {
            return new Promise<GPURenderPipeline>((resolve) => {
              resolvers.push(() => resolve(pipe));
            });
          }
          return Promise.resolve(pipe);
        }),
      } as unknown as GPUDevice;

      const pass = new DiggingPass();
      await pass.init(device, ring);
      pass.enqueueChunk('c-0', { ts0: 0, s: 12, u: 0, h: 0 }, fakeMesh(0, 16, 0, 16, 0, 8));

      const setViewport = vi.fn();
      const setScissorRect = vi.fn();
      const rp = {
        setViewport,
        setScissorRect,
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      };
      const ctx = {
        encoder: { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1920,
        height: 1080,
        targets: { internalWidth: 960, internalHeight: 540 },
        quality: 'high',
        timeS: 0,
        dtS: 1 / 60,
        frameIndex: 1,
        frameSeq: 1,
        prepassRan: false,
        origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
        view: { ts0: 0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.15, timeS: 0 },
        ring,
      } as unknown as HifiFrameContext;

      deferSpec = true;
      pass.encode(ctx);
      expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
      expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);

      let settled = false;
      const waitP = pass.waitForPendingPipelines().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      for (const r of resolvers.splice(0)) r();
      await waitP;
      expect(settled).toBe(true);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('pins DIGGING_HDR_CAP, zero pow(), usingF16 lifecycle, reducedMotion, and multi-tile O’Neill Option B glass-bay exclusion', async () => {
    expect(DIGGING_HDR_CAP).toBe(8.0);
    expect(DIGGING_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(DIGGING_SHADER_F16_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(DIGGING_SHADER_WGSL).toContain('clampDigHdr');
    expect(DIGGING_SHADER_F16_WGSL).toContain('enable f16;');

    // Verify strictly ordered numeric smoothstep(lo < hi) bounds in both WGSL variants.
    for (const src of [DIGGING_SHADER_WGSL, DIGGING_SHADER_F16_WGSL]) {
      for (const m of src.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option B normalization (even 6, odd 3, defaulted oneill-banded-v1 -> 3 pairs; 0 on Open Ring / Option A).
    const openRing = debugRing();
    const optA = { ...openRing, ends: 'caps' as const, bands: 1, circumferenceM: 12_288 };
    const optB6 = { ...openRing, ends: 'caps' as const, bands: 6, circumferenceM: 12_288 };
    const optB3 = { ...openRing, ends: 'caps' as const, bands: 3, circumferenceM: 12_288 };
    const optBDefault = {
      ...openRing,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_288,
    };
    expect(diggingOneillBandPairCount(openRing)).toBe(0);
    expect(diggingOneillBandPairCount(optA)).toBe(0);
    expect(diggingOneillBandPairCount(optB6)).toBe(3);
    expect(diggingOneillBandPairCount(optB3)).toBe(3);
    expect(diggingOneillBandPairCount(optBDefault)).toBe(3);

    // Strip width = 12288 / 6 = 2048 m: [0..2048) is Land Strip 0, [2048..4096) is Glass Bay 0.
    expect(isDiggingPosInOneillWindow(optB6, { ts0: 0, s: 1024, u: 0, h: 0 })).toBe(false);
    expect(isDiggingPosInOneillWindow(optB6, { ts0: 0, s: 3072, u: 0, h: 0 })).toBe(true);
    // Multi-tile ts0 wrapping (ts0 = 48 * 64 = 3072 m -> Glass Bay 0).
    expect(isDiggingPosInOneillWindow(optBDefault, { ts0: 48, s: 0, u: 0, h: 0 })).toBe(true);
    expect(isDiggingPosInOneillWindow(optB3, { ts0: 16, s: 0, u: 0, h: 0 })).toBe(false);
    expect(isDiggingPosInOneillWindow(optA, { ts0: 48, s: 0, u: 0, h: 0 })).toBe(false);

    // Verify pass-level usingF16, reducedMotion, pendingSpecializedPipelineCount & Option B exclusion.
    const pass = createDiggingPass({ reducedMotion: true, uploadSliceMs: 0 });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);

    const drawIndexed = vi.fn();
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label })),
    } as unknown as GPUDevice;

    await pass.init(device, optB6);
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.usingF16).toBe(true);

    // Place 1 chunk on Land Strip 0 (s=1024) and 1 chunk on Glass Bay 0 (s=3072).
    pass.enqueueChunk('land', { ts0: 0, s: 1024, u: 0, h: 0 }, fakeMesh(0, 16, 0, 16, 0, 8));
    pass.enqueueChunk('glass', { ts0: 0, s: 3072, u: 0, h: 0 }, fakeMesh(0, 16, 0, 16, 0, 8));

    const rp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed,
      end: vi.fn(),
    };
    const ctx = {
      encoder: { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1280,
      height: 720,
      quality: 'high',
      timeS: 0,
      dtS: 1 / 60,
      frameIndex: 1,
      frameSeq: 1,
      prepassRan: false,
      origin: { absS: 1000, ts0: 0, s: 1000, u: 0, h: 0 },
      view: { ts0: 0, s: 1000, u: 8, h: 12, yaw: 0, pitch: -0.2, fovRad: 1.2, timeS: 0 },
      ring: optB6,
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.stats.residentChunks).toBe(2);
    expect(pass.stats.excludedOptionB).toBe(1);
    expect(pass.stats.drawnChunks).toBe(1);
    expect(drawIndexed).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.usingF16).toBe(false);
    expect(pass.stats.excludedOptionB).toBe(0);
  });

  it('guards missing frameUniforms, targets, encoders, and invalid viewports before draining uploads or writing GPU buffers', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: 0x20,
      INDEX: 0x10,
    });
    try {
      const writeBuffer = vi.fn();
      const createBindGroup = vi.fn(() => ({}));
      const mockDevice = {
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup,
        queue: { writeBuffer },
      } as unknown as GPUDevice;

      const ring = debugRing();
      const pass = new DiggingPass();
      await pass.init(mockDevice, ring);
      const initWrites = writeBuffer.mock.calls.length;
      expect(initWrites).toBe(1);

      pass.enqueueChunk('guarded-chunk', { ts0: 0, s: 12, u: 0, h: 0 }, fakeMesh());
      expect(pass.stats.pendingUploads).toBe(1);

      const rp = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      };
      const baseCtx = {
        encoder: { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 0,
        dtS: 1 / 60,
        frameIndex: 1,
        frameSeq: 1,
        prepassRan: false,
        origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
        view: { ts0: 0, s: 0, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.15, timeS: 0 },
        ring,
      } as unknown as HifiFrameContext;

      // prepass() skips missing pass or missing frameUniforms without draining uploads.
      pass.prepass(baseCtx, undefined as unknown as GPURenderPassEncoder);
      pass.prepass(
        { ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer },
        rp as unknown as GPURenderPassEncoder,
      );

      // encode() skips missing colorView/depthView, non-coalesced sharedColorPass, zero viewport, or invalid encoder.
      pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
      pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
      pass.encode({
        ...baseCtx,
        prepassRan: true,
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: { encoder: undefined as unknown as GPURenderPassEncoder, hasDepth: true },
      } as HifiFrameContext);
      pass.encode({
        ...baseCtx,
        encoder: {} as unknown as GPUCommandEncoder,
      });
      pass.encode({ ...baseCtx, width: 0, height: 720 });
      pass.encode({
        ...baseCtx,
        frameUniforms: undefined as unknown as GPUBuffer,
      });

      expect(pass.stats.pendingUploads).toBe(1);
      expect(pass.stats.totalUploads).toBe(0);
      expect(writeBuffer).toHaveBeenCalledTimes(initWrites);
      expect(createBindGroup).not.toHaveBeenCalled();

      // Valid standalone frame drains the pending chunk, writes instances, and applies dynres viewport.
      pass.encode({
        ...baseCtx,
        targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
      });
      expect(pass.stats.totalUploads).toBe(1);
      expect(pass.stats.pendingUploads).toBe(0);
      expect(rp.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
      expect(rp.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
      expect(rp.drawIndexed).toHaveBeenCalledTimes(1);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back from shader-f16 to f32 on compile failure, deduplicates steady-state instance uploads, and stays finite at extreme ts0', async () => {
    // 1. Metal-3 ordered finite WGSL guards (no x == x / != NaN idioms) + ordered 1e20 ceiling in clampDigHdr.
    for (const [label, code] of [
      ['f32', DIGGING_SHADER_WGSL],
      ['f16', DIGGING_SHADER_F16_WGSL],
    ] as const) {
      expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
        /\b(\w+(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
      );
      expect(code, `${label} clampDigHdr must use ordered 1e20 ceiling`).toContain('<= 1e20');
    }

    // 2. Overflow-safe wrapDiggingAbsS / safeDiggingDeltaS & trimmed lowercase oneill-banded-v1 at extreme ts0.
    const circ = 320 * TILE_BASE_M; // 20,480 m, exact multiple of TILE_BASE_M = 64
    const hugeTs0 = 5 * 2 ** 1018; // hugeTs0 * 64 overflows to Infinity
    const optBTrimmed: RingSpec = {
      ...debugRing(),
      ends: 'caps',
      bands: undefined,
      generator: '  ONEILL-BANDED-V1  ',
      circumferenceM: circ,
    };
    const optBExplicitZero: RingSpec = {
      ...debugRing(),
      ends: 'caps',
      bands: 0,
      generator: '  ONEILL-BANDED-V1  ',
      circumferenceM: circ,
    };
    expect(diggingOneillBandPairCount(optBTrimmed)).toBe(3);
    expect(diggingOneillBandPairCount(optBExplicitZero)).toBe(0);

    const hugeLand = { ts0: hugeTs0, s: 1200, u: 0, h: 0 };
    const hugeWindow = { ts0: hugeTs0, s: 5000, u: 0, h: 0 };
    expect(wrapDiggingAbsS(hugeLand, circ)).toBeCloseTo(1200, 6);
    expect(wrapDiggingAbsS(hugeWindow, circ)).toBeCloseTo(5000, 6);
    expect(safeDiggingDeltaS(hugeLand, { ts0: hugeTs0, s: 1220, u: 0, h: 0 }, circ)).toBeCloseTo(
      20,
      6,
    );
    expect(isDiggingPosInOneillWindow(optBTrimmed, hugeLand)).toBe(false);
    expect(isDiggingPosInOneillWindow(optBTrimmed, hugeWindow)).toBe(true);
    expect(isDiggingPosInOneillWindow(optBExplicitZero, hugeWindow)).toBe(false);

    // 3. shader-f16 -> f32 compile fallback when createRenderPipelineAsync rejects on f16 module.
    const shaderLabels: string[] = [];
    const writeBuffer = vi.fn();
    const mockDevice = {
      features: new Set(['shader-f16']),
      createBuffer: (desc: { label?: string }) => ({ label: desc.label, destroy() {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      },
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        const modLabel = (desc.vertex.module as unknown as { label?: string }).label;
        if (modLabel === 'digging-shader-f16') {
          throw new Error('simulated f16 compile failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new DiggingPass({ uploadSliceMs: 0 });
    await pass.init(mockDevice, optBTrimmed);
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.usingF16).toBe(false);
    expect(shaderLabels).toEqual(['digging-shader-f16', 'digging-shader']);

    // 4. Extreme ts0 Option B filtering + bit-exact Uint32Array instance upload dedup.
    pass.enqueueChunk('land-extreme', { ts0: hugeTs0, s: 1210, u: 0, h: 0 }, fakeMesh());
    pass.enqueueChunk('win-extreme', { ts0: hugeTs0, s: 5010, u: 0, h: 0 }, fakeMesh());
    const rp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      end: vi.fn(),
    };
    const makeCtx = (frameSeq: number, camS: number) =>
      ({
        encoder: { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 0,
        dtS: 1 / 60,
        frameIndex: frameSeq,
        frameSeq,
        prepassRan: false,
        origin: { absS: 0, ts0: hugeTs0, s: camS, u: 0, h: 0 },
        view: { ts0: hugeTs0, s: camS, u: 8, h: 6, yaw: 0, pitch: 0, fovRad: 1.15, timeS: 0 },
        ring: optBTrimmed,
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx(1, 1200));
    expect(pass.stats.residentChunks).toBe(2);
    expect(pass.stats.excludedOptionB).toBe(1);
    expect(pass.stats.drawnChunks).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(32);
    const writesAfterFrame1 = writeBuffer.mock.calls.length;

    // Steady-state frame with identical view/instances skips instance buffer writeBuffer completely.
    pass.encode(makeCtx(2, 1200));
    expect(pass.stats.drawnChunks).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFrame1);

    // Moving camera re-uploads the 32-byte instance record.
    pass.encode(makeCtx(3, 1201));
    expect(pass.stats.lastUploadedBytes).toBe(32);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFrame1 + 1);

    pass.destroy();
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });

  it('packs bounded digging varyings and foundation detail into hf with clamped ndhH and IEEE binary16+FTZ parity', () => {
    for (const code of [DIGGING_SHADER_WGSL, DIGGING_SHADER_F16_WGSL]) {
      expect(code).toContain('@location(1) worldNormalAndFound: vec4<hf>');
      expect(code).toContain('@location(2) localNormalAndCos: vec4<hf>');
      expect(code).toContain('@location(3) triCoordAndSin: vec4<f32>');
      expect(code).toContain('@location(4) albedoRough: vec4<hf>');
      expect(code).toContain('@location(0) worldNormalAndRough: vec4<hf>');
      expect(code).toContain('@location(1) localNormalAndFound: vec4<hf>');
      expect(code).toContain('albedo: vec3<hf>');
      expect(code).toContain('let ndhH = clamp(dot(Nh, vec3<hf>(H)), hf(0.0), hf(1.0));');
    }

    // IEEE binary16 + FTZ parity check for foundation blend, roughness, and clamped specular denominator.
    const f16 = (val: number): number => {
      if (!Number.isFinite(val)) return Number.isNaN(val) ? Number.NaN : Math.sign(val) * 65504;
      if (val === 0) return 0;
      const sign = val < 0 ? -1 : 1;
      const abs = Math.abs(val);
      if (abs >= 65520) return sign * Number.POSITIVE_INFINITY;
      if (abs < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(abs));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(abs * scale) / scale);
    };

    let maxSpecDiff = 0;
    for (const rough of [0.22, 0.34, 0.65, 0.95]) {
      for (let i = 0; i <= 20; i++) {
        // Test slight f16 dot overshoot (> 1.0) gets clamped cleanly to 1.0.
        const rawNdh = i === 20 ? 1.0009765625 : i / 20;
        const ndh32 = Math.max(0, Math.min(1, rawNdh));
        const shin32 = 64 + (4 - 64) * (rough * rough);
        const den32 = shin32 - shin32 * ndh32 + 1;
        const lobe32 = ndh32 / Math.max(den32 * den32, 1e-4);

        const ndh16 = Math.max(0, Math.min(1, f16(rawNdh)));
        const r16 = f16(rough);
        const shin16 = f16(64 + f16(f16(-60) * f16(r16 * r16)));
        const den16 = f16(f16(shin16 - f16(shin16 * ndh16)) + 1);
        const lobe16 = f16(ndh16 / Math.max(f16(den16 * den16), f16(1e-4)));

        expect(Number.isFinite(lobe16)).toBe(true);
        expect(den16).toBeGreaterThanOrEqual(1);
        maxSpecDiff = Math.max(maxSpecDiff, Math.abs(lobe32 - lobe16));
      }
    }
    expect(maxSpecDiff).toBeLessThanOrEqual(4e-3);
  });

  it('collectActiveCutouts emits only drawn non-empty chunks plus excavated all-air lids above drawn floors (#5785)', async () => {
    const ring = debugRing();
    const mockDevice = {
      features: new Set<string>(),
      createBuffer: (desc: { size: number }) => ({ size: desc.size, destroy: vi.fn() }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBindGroup: () => ({}),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;
    const pass = new DiggingPass({ maxUploadsPerFrame: 2, uploadSliceMs: 0 });
    await pass.init(mockDevice, ring);

    const makeDensity = (fill: (ls: number, lu: number, lh: number) => number) => {
      const size = 18;
      const sdf = new Float32Array(size * size * size);
      const material = new Uint8Array(size * size * size);
      material.fill(2);
      for (let lh = 0; lh < size; lh++) {
        for (let lu = 0; lu < size; lu++) {
          for (let ls = 0; ls < size; ls++) {
            sdf[(lh * size + lu) * size + ls] = fill(ls - 1, lu - 1, lh - 1);
          }
        }
      }
      return { size, pad: 1, voxelSizeM: 1, positiveIsSolid: true, sdf, material };
    };

    const makeCtx = (
      frameSeq: number,
      view: { s: number; u: number; h: number; yaw: number; pitch: number },
    ) =>
      ({
        encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 0,
        dtS: 1 / 60,
        frameIndex: frameSeq,
        frameSeq,
        prepassRan: false,
        origin: { absS: view.s, ts0: 0, s: view.s, u: view.u, h: view.h },
        view: {
          ts0: 0,
          s: view.s,
          u: view.u,
          h: view.h,
          yaw: view.yaw,
          pitch: view.pitch,
          fovRad: 1.15,
          timeS: 0,
        },
        ring,
      }) as unknown as HifiFrameContext;

    // 1. All-solid 0-tri ghost chunk + untouched all-air sky chunk (no floor below) -> 0 cutouts.
    pass.enqueueDensityChunk(
      'solid-ghost',
      { ts0: 0, s: 16, u: 0, h: 176 },
      makeDensity(() => 4),
    );
    pass.enqueueDensityChunk(
      'sky-air',
      { ts0: 0, s: 32, u: 0, h: 256 },
      makeDensity(() => -4),
    );
    const out: DiggingActiveCutout[] = [];
    expect(
      pass.collectActiveCutouts(makeCtx(1, { s: 0, u: 0, h: 196, yaw: 0, pitch: -0.2 }), out),
    ).toBe(0);

    // 2. Floor chunk at h=176 + excavated all-air lid above it at h=192 + a 3rd far pending chunk.
    pass.enqueueDensityChunk(
      'floor-176',
      { ts0: 0, s: 16, u: 0, h: 176 },
      makeDensity((_ls, _lu, lh) => 8 - lh),
    );
    pass.enqueueDensityChunk(
      'air-lid-192',
      { ts0: 0, s: 16, u: 0, h: 192 },
      makeDensity(() => -4),
    );
    pass.enqueueDensityChunk(
      'pending-far',
      { ts0: 0, s: 80, u: 0, h: 176 },
      makeDensity((_ls, _lu, lh) => 8 - lh),
    );

    const count2 = pass.collectActiveCutouts(
      makeCtx(2, { s: 8, u: 8, h: 196, yaw: 0, pitch: -0.35 }),
      out,
    );
    // Floor chunk (hasBounds=true) + excavated all-air lid above it (hasBounds=false),
    // while pending-far (not uploaded yet) and sky-air (no floor below) stay excluded.
    expect(count2).toBe(2);
    expect(out[0]?.h).toBe(176);
    expect(out[0]?.hasBounds).toBe(true);
    expect(out[1]?.h).toBe(192);
    expect(out[1]?.hasBounds).toBe(false);

    // 3. Turning 180 deg away culls the floor chunk -> 0 cutouts (never cuts what isn't drawn).
    expect(
      pass.collectActiveCutouts(makeCtx(3, { s: -8, u: 8, h: 196, yaw: Math.PI, pitch: 0 }), out),
    ).toBe(0);

    pass.destroy();
  });
});
