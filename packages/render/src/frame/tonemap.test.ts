import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextureOutput } from './output.js';
import { SceneTargets } from './targets.js';
import { TONEMAP_WGSL, ToneMap } from './tonemap.js';

function makeMockDevice() {
  const bindGroupLayouts: unknown[] = [];
  const bindGroups: unknown[] = [];
  const pipeline = { label: 'tonemap' } as unknown as GPURenderPipeline;
  const device = {
    createBindGroupLayout: vi.fn((desc: unknown) => {
      bindGroupLayouts.push(desc);
      return { label: 'bgl' };
    }),
    createShaderModule: vi.fn(() => ({ label: 'shader' })),
    createPipelineLayout: vi.fn(() => ({ label: 'layout' })),
    createRenderPipeline: vi.fn(() => pipeline),
    createBindGroup: vi.fn((desc: unknown) => {
      bindGroups.push(desc);
      return { label: `bg-${bindGroups.length}` };
    }),
  } as unknown as GPUDevice;
  return { device, bindGroups, pipeline };
}

describe('TONEMAP_WGSL guards', () => {
  it('clamps srgb pow() base away from zero before eager select()', () => {
    expect(TONEMAP_WGSL).toContain('pow(max(c, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4))');
    expect(TONEMAP_WGSL).not.toContain('pow(c, vec3<f32>(1.0 / 2.4))');
  });

  it('guards zero-sized scene textures and NaN/+Inf HDR & exposure under Metal 3 -ffast-math before ACES', () => {
    expect(TONEMAP_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(TONEMAP_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(TONEMAP_WGSL).toContain('(hdr >= vec3<f32>(0.0)) & (hdr <= vec3<f32>(65504.0))');
    expect(TONEMAP_WGSL).toContain('rawExp > 0.0 && rawExp <= 65504.0');
    expect(TONEMAP_WGSL).toContain('aces(min(safeHdr * exposure, vec3<f32>(65504.0)))');
  });
});

describe('ToneMap.encode lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('caches bind groups per scene view and clears attachment view after normal draw', () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    const { device, bindGroups } = makeMockDevice();
    const uniforms = { label: 'uniforms' } as unknown as GPUBuffer;
    const tonemap = new ToneMap(device, 'bgra8unorm', uniforms);

    const sceneView = { label: 'scene' } as unknown as GPUTextureView;
    const canvasView = { label: 'canvas' } as unknown as GPUTextureView;
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const end = vi.fn();
    const draw = vi.fn();
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        const att = Array.from(desc.colorAttachments)[0];
        expect(att?.view).toBe(canvasView);
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw,
          end,
        } as unknown as GPURenderPassEncoder;
      }),
    } as unknown as GPUCommandEncoder;

    tonemap.encode(encoder, sceneView, canvasView);
    tonemap.encode(encoder, sceneView, canvasView);

    expect(bindGroups).toHaveLength(1);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(end).toHaveBeenCalledTimes(2);
    const attAfter = capturedDesc ? Array.from(capturedDesc.colorAttachments)[0] : undefined;
    expect(attAfter?.view).toBeUndefined();
  });

  it('clears #attachment.view even when beginRenderPass throws', () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    const { device } = makeMockDevice();
    const uniforms = { label: 'uniforms' } as unknown as GPUBuffer;
    const tonemap = new ToneMap(device, 'bgra8unorm', uniforms);

    const sceneView = { label: 'scene' } as unknown as GPUTextureView;
    const canvasView = { label: 'canvas' } as unknown as GPUTextureView;
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        const att = Array.from(desc.colorAttachments)[0];
        expect(att?.view).toBe(canvasView);
        throw new Error('injected beginRenderPass failure');
      }),
    } as unknown as GPUCommandEncoder;

    expect(() => tonemap.encode(encoder, sceneView, canvasView)).toThrow(
      'injected beginRenderPass failure',
    );
    const attAfter = capturedDesc ? Array.from(capturedDesc.colorAttachments)[0] : undefined;
    expect(attAfter?.view).toBeUndefined();
  });

  it('ends pass and clears #attachment.view when draw throws', () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    const { device } = makeMockDevice();
    const uniforms = { label: 'uniforms' } as unknown as GPUBuffer;
    const tonemap = new ToneMap(device, 'bgra8unorm', uniforms);

    const sceneView = { label: 'scene' } as unknown as GPUTextureView;
    const canvasView = { label: 'canvas' } as unknown as GPUTextureView;
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const end = vi.fn();
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(() => {
            throw new Error('injected draw failure');
          }),
          end,
        } as unknown as GPURenderPassEncoder;
      }),
    } as unknown as GPUCommandEncoder;

    expect(() => tonemap.encode(encoder, sceneView, canvasView)).toThrow('injected draw failure');
    expect(end).toHaveBeenCalledTimes(1);
    const attAfter = capturedDesc ? Array.from(capturedDesc.colorAttachments)[0] : undefined;
    expect(attAfter?.view).toBeUndefined();
  });

  it('clears #attachment.view even when pass.end() throws and initializes ToneMap/SceneTargets/TextureOutput without WebGPU globals', () => {
    vi.stubGlobal('GPUShaderStage', undefined);
    vi.stubGlobal('GPUBufferUsage', undefined);
    vi.stubGlobal('GPUTextureUsage', undefined);
    vi.stubGlobal('GPUMapMode', undefined);

    const { device } = makeMockDevice();
    (
      device as unknown as {
        createTexture: (desc: GPUTextureDescriptor) => GPUTexture;
      }
    ).createTexture = (desc) =>
      ({
        width: (desc.size as GPUExtent3DDict).width,
        height: (desc.size as GPUExtent3DDict).height,
        createView: () => ({}) as GPUTextureView,
        destroy: () => {},
      }) as unknown as GPUTexture;

    const targets = new SceneTargets();
    expect(targets.ensure(device, 640, 360)).toBe(true);
    targets.destroy();

    const output = new TextureOutput(device, 640, 360);
    expect(output.current().width).toBe(640);
    output.destroy();

    const uniforms = { label: 'uniforms' } as unknown as GPUBuffer;
    const tonemap = new ToneMap(device, 'bgra8unorm', uniforms);
    const sceneView = { label: 'scene' } as unknown as GPUTextureView;
    const canvasView = { label: 'canvas' } as unknown as GPUTextureView;
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(() => {
            throw new Error('injected pass.end failure');
          }),
        } as unknown as GPURenderPassEncoder;
      }),
    } as unknown as GPUCommandEncoder;

    expect(() => tonemap.encode(encoder, sceneView, canvasView)).toThrow(
      'injected pass.end failure',
    );
    const attAfter = capturedDesc ? Array.from(capturedDesc.colorAttachments)[0] : undefined;
    expect(attAfter?.view).toBeUndefined();
  });
});
