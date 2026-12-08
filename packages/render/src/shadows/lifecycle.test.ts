import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { HifiTargets } from '../frame/hifi-targets.ts';
import { TextureOutput } from '../frame/output.ts';
import { SceneTargets } from '../frame/targets.ts';
import { CascadeShadowPart } from './cascade-part.ts';
import { ContactShadowPass } from './contact.ts';
import { HeightfieldPart } from './heightfield.ts';
import { ShadowResources } from './resources.ts';

// Minimal WebGPU constants so lifecycle tests run in Node without a browser.
const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUTextureUsage?: Record<string, number>;
  GPUShaderStage?: Record<string, number>;
};
if (!g.GPUBufferUsage) {
  g.GPUBufferUsage = {
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    COPY_DST: 0x0008,
  };
}
if (!g.GPUTextureUsage) {
  g.GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  };
}
if (!g.GPUShaderStage) {
  g.GPUShaderStage = {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

interface TrackedTex {
  label?: string;
  width: number;
  height: number;
  destroyed: boolean;
  createView(): GPUTextureView;
  destroy(): void;
}

interface TrackedBuf {
  label?: string;
  size: number;
  destroyed: boolean;
  destroy(): void;
}

function createFakeDevice() {
  const textures: TrackedTex[] = [];
  const buffers: TrackedBuf[] = [];
  const device = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
    },
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
    },
    createTexture(desc: GPUTextureDescriptor) {
      const sz = desc.size as GPUExtent3DDict;
      const tex: TrackedTex = {
        label: desc.label,
        width: sz.width,
        height: sz.height ?? 1,
        destroyed: false,
        createView() {
          return { label: desc.label } as unknown as GPUTextureView;
        },
        destroy() {
          tex.destroyed = true;
        },
      };
      textures.push(tex);
      return tex as unknown as GPUTexture;
    },
    createBuffer(desc: GPUBufferDescriptor) {
      const buf: TrackedBuf = {
        label: desc.label,
        size: desc.size,
        destroyed: false,
        destroy() {
          buf.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      return { label: desc.label } as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createShaderModule() {
      return {} as unknown as GPUShaderModule;
    },
    createRenderPipeline() {
      return {} as unknown as GPURenderPipeline;
    },
    createComputePipeline() {
      return {} as unknown as GPUComputePipeline;
    },
    createSampler() {
      return {} as unknown as GPUSampler;
    },
    createBindGroup() {
      return {} as unknown as GPUBindGroup;
    },
  } as unknown as GPUDevice;
  return { device, textures, buffers };
}

function createFakeEncoder(): GPUCommandEncoder {
  return {
    beginComputePass() {
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;
}

const smallRing = ringSpecFromName('amber-reach', presets.small).spec;

describe('render core GPU lifecycle and target dimension guards', () => {
  it('destroys previous HeightfieldPart GPU resources on re-init', () => {
    const { device, textures, buffers } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const part = new HeightfieldPart();
    const texBefore = textures.length;
    const bufBefore = buffers.length;

    part.init(device, smallRing, resources);
    const firstTex = textures.slice(texBefore);
    const firstBuf = buffers.slice(bufBefore);
    expect(firstTex).toHaveLength(6);
    expect(firstBuf).toHaveLength(2);
    expect(firstTex.every((t) => !t.destroyed)).toBe(true);
    expect(firstBuf.every((b) => !b.destroyed)).toBe(true);

    part.init(device, smallRing, resources);
    expect(firstTex.every((t) => t.destroyed)).toBe(true);
    expect(firstBuf.every((b) => b.destroyed)).toBe(true);

    part.destroy();
    expect(textures.slice(texBefore).every((t) => t.destroyed)).toBe(true);
    expect(buffers.slice(bufBefore).every((b) => b.destroyed)).toBe(true);
    resources.release();
  });

  it('destroys previous CascadeShadowPart buffer on re-init', () => {
    const { device, buffers } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const part = new CascadeShadowPart();
    const bufBefore = buffers.length;

    part.init(device, smallRing, resources);
    const firstBuf = buffers[bufBefore] as TrackedBuf;
    expect(firstBuf.destroyed).toBe(false);

    part.init(device, smallRing, resources);
    expect(firstBuf.destroyed).toBe(true);

    part.destroy();
    expect(buffers.slice(bufBefore).every((b) => b.destroyed)).toBe(true);
    resources.release();
  });

  it('destroys ContactShadowPass screen texture on hero -> laptop downgrade and guards 0/NaN size', () => {
    const { device, textures } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const pass = new ContactShadowPass(device);
    const encoder = createFakeEncoder();
    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;

    // Clamps 0 / NaN viewport sizes to 1x1 rather than throwing a validation error.
    pass.encode(encoder, resources, frameBuf, depthView, 0, Number.NaN, 'high');
    const clampedTex = textures[textures.length - 1] as TrackedTex;
    expect(clampedTex.width).toBe(1);
    expect(clampedTex.height).toBe(1);
    expect(pass.texture).not.toBeNull();

    // Downgrading to a laptop tier destroys the screen-sized contact texture immediately.
    pass.encode(encoder, resources, frameBuf, depthView, 1920, 1080, 'low');
    expect(clampedTex.destroyed).toBe(true);
    expect(pass.texture).toBeNull();
    expect(pass.view).toBeNull();

    pass.destroy();
    resources.release();
  });

  it('clamps non-finite and non-positive extents in SceneTargets, TextureOutput, and HifiTargets depthCopy', () => {
    const { device, textures } = createFakeDevice();

    const scene = new SceneTargets();
    expect(scene.ensure(device, 0, -10)).toBe(true);
    expect([scene.width, scene.height]).toEqual([1, 1]);
    expect(scene.ensure(device, Number.NaN, Number.POSITIVE_INFINITY)).toBe(false);
    scene.destroy();
    expect([scene.width, scene.height]).toEqual([0, 0]);

    const out = new TextureOutput(device, 0, Number.NaN);
    expect([out.width, out.height]).toEqual([1, 1]);
    const outTex = out.current();
    expect([outTex.width, outTex.height]).toEqual([1, 1]);
    out.resize(-5, 0);
    expect([out.width, out.height]).toEqual([1, 1]);
    out.destroy();

    const hifi = new HifiTargets();
    hifi.frame.requestDepthCopy();
    hifi.ensure(device, 'laptop', 0, Number.NaN, 0, -2);
    expect(hifi.frame.depthCopyTexture?.width).toBe(1);
    expect(hifi.frame.depthCopyTexture?.height).toBe(1);
    expect(hifi.frame.internalWidth).toBe(1);
    expect(hifi.frame.internalHeight).toBe(1);
    hifi.destroy();

    expect(textures.every((t) => t.destroyed)).toBe(true);
  });
});
