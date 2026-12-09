// Node unit tests for FaunaPass M1.5 prepass read-only depth safety, TAA dynamic-resolution
// coalesced viewport/scissor, finally attachment view cleanup, and WGSL normalize guards (#1459).
import { emptyViewState } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { generateProceduralFaunaBatch } from './batch.ts';
import { FAUNA_SHADER_WGSL, FaunaPass } from './pass.ts';

const g = globalThis as Record<string, unknown>;
const savedBufferUsage = g.GPUBufferUsage;
const savedTextureUsage = g.GPUTextureUsage;
const savedShaderStage = g.GPUShaderStage;

function installGpuGlobals(): void {
  g.GPUBufferUsage = {
    MAP_READ: 0x0001,
    MAP_WRITE: 0x0002,
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    INDEX: 0x0010,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    INDIRECT: 0x0100,
    QUERY_RESOLVE: 0x0200,
  };
  g.GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  };
  g.GPUShaderStage = {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

afterEach(() => {
  if (savedBufferUsage === undefined) delete g.GPUBufferUsage;
  else g.GPUBufferUsage = savedBufferUsage;
  if (savedTextureUsage === undefined) delete g.GPUTextureUsage;
  else g.GPUTextureUsage = savedTextureUsage;
  if (savedShaderStage === undefined) delete g.GPUShaderStage;
  else g.GPUShaderStage = savedShaderStage;
});

function makeMockDevice(): GPUDevice {
  return {
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
    createShaderModule: (d: GPUShaderModuleDescriptor) => ({ label: d.label ?? '' }),
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => ({ label: d.label ?? '' }),
    createPipelineLayout: (d: GPUPipelineLayoutDescriptor) => ({ label: d.label ?? '' }),
    createBindGroup: (d: GPUBindGroupDescriptor) => ({ label: d.label ?? '' }),
    createSampler: (d?: GPUSamplerDescriptor) => ({ label: d?.label ?? '' }),
    createTexture: (d: GPUTextureDescriptor) => ({
      label: d.label ?? '',
      createView: () => ({ label: `${d.label ?? ''}.view` }),
      destroy: () => {},
    }),
    createBuffer: (d: GPUBufferDescriptor) => ({
      label: d.label ?? '',
      size: d.size,
      destroy: () => {},
    }),
    createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
      Promise.resolve({ label: d.label ?? '' } as unknown as GPURenderPipeline),
  } as unknown as GPUDevice;
}

describe('FaunaPass M1.5 prepass safety, TAA dynres viewport, and cleanup (#1459)', () => {
  it('avoids coalescing into read-only-depth sharedColorPass when prepassRan is true and clears attachment views in finally', async () => {
    installGpuGlobals();
    const device = makeMockDevice();
    const ring = debugRing(2 * Math.PI * 1e6);
    const pass = new FaunaPass();
    await pass.init(device, ring);

    const view = { ...emptyViewState(), ts0: 2, s: 10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.1 };
    pass.setFaunaBatch(generateProceduralFaunaBatch(ring, 'fauna-test', view, 32, 120));

    let sharedDraws = 0;
    let standaloneEnds = 0;
    let shouldThrow = false;
    const capturedDescs: GPURenderPassDescriptor[] = [];

    const sharedEnc = {
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      setIndexBuffer: () => {},
      drawIndexed: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const makeCtx = () =>
      ({
        device,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDescs.push(desc);
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              setVertexBuffer: () => {},
              setIndexBuffer: () => {},
              drawIndexed: () => {
                if (shouldThrow) throw new Error('simulated draw failure');
              },
              end: () => {
                standaloneEnds++;
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        view,
        origin: { absS: 138, u: 0, h: 10 },
        ring,
        timeS: 1,
        quality: 'high',
        width: 1920,
        height: 1080,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEnc, hasDepth: true },
        targets: { internalWidth: 960, internalHeight: 540 },
      }) as unknown as HifiFrameContext;

    // Under M1.5 prepass (`prepassRan === true`), must NOT bind depth-write pipeline to read-only sharedColorPass.
    pass.encode(makeCtx());
    expect(sharedDraws).toBe(0);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
    expect(standaloneEnds).toBe(1);
    const desc1 = capturedDescs[0] as GPURenderPassDescriptor;
    expect(Array.from(desc1.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc1.depthStencilAttachment?.view).toBeUndefined();

    // Draw throw still closes render pass and clears attachment views.
    shouldThrow = true;
    expect(() => pass.encode(makeCtx())).toThrow('simulated draw failure');
    expect(standaloneEnds).toBe(2);
    const desc2 = capturedDescs[1] as GPURenderPassDescriptor;
    expect(Array.from(desc2.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc2.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('coalesces into writable sharedColorPass when prepassRan is false with internal TAA dynres viewport/scissor', async () => {
    installGpuGlobals();
    const device = makeMockDevice();
    const ring = debugRing(2 * Math.PI * 1e6);
    const pass = new FaunaPass();
    await pass.init(device, ring);

    const view = { ...emptyViewState(), ts0: 2, s: 10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.1 };
    pass.setFaunaBatch(generateProceduralFaunaBatch(ring, 'fauna-coalesce', view, 32, 120));

    const viewports: number[][] = [];
    const scissors: number[][] = [];
    let sharedDraws = 0;
    const sharedEnc = {
      setViewport: (...args: number[]) => viewports.push(args),
      setScissorRect: (...args: number[]) => scissors.push(args),
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      setIndexBuffer: () => {},
      drawIndexed: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const ctx = {
      device,
      encoder: {
        beginRenderPass: () => {
          throw new Error('must not open standalone pass when coalescing');
        },
      } as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      view,
      origin: { absS: 138, u: 0, h: 10 },
      ring,
      timeS: 1,
      quality: 'high',
      width: 1920,
      height: 1080,
      prepassRan: false,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(sharedDraws).toBeGreaterThan(0);
    expect(viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 960, 540]]);
    pass.destroy();

    // WGSL zero-length normalize guards prevent NaN normals / zero sun vectors.
    expect(FAUNA_SHADER_WGSL).toContain('nCylLen2 > 1e-8');
    expect(FAUNA_SHADER_WGSL).toContain('nLen2 > 1e-8');
    expect(FAUNA_SHADER_WGSL).toContain('sunLen2 > 1e-8');
  });
});
