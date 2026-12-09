import { emptyViewState } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { CascadeShadowPart } from './cascade-part.ts';
import { registerShadowCaster } from './casters.ts';
import { ShadowResources } from './resources.ts';

// Minimal WebGPU constants so unit tests run in Node without a browser.
const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUTextureUsage?: Record<string, number>;
  GPUShaderStage?: Record<string, number>;
};
if (!g.GPUBufferUsage) {
  g.GPUBufferUsage = {
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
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

function createMockDevice() {
  let writeBufferCalls = 0;
  const device = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
    },
    queue: {
      writeBuffer() {
        writeBufferCalls++;
      },
      writeTexture() {},
      submit() {},
    },
    createTexture() {
      return {
        width: 2048,
        height: 2048,
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {},
      } as unknown as GPUTexture;
    },
    createBuffer() {
      return { destroy() {} } as unknown as GPUBuffer;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createSampler() {
      return {} as GPUSampler;
    },
    createBindGroup() {
      return {} as GPUBindGroup;
    },
  } as unknown as GPUDevice;
  return {
    device,
    get writeBufferCalls() {
      return writeBufferCalls;
    },
  };
}

function createMockEncoder(): GPUCommandEncoder {
  return {
    beginRenderPass() {
      return {
        setBindGroup() {},
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;
}

const smallRing = ringSpecFromName('amber-reach', presets.small).spec;

describe('CascadeShadowPart per-layer clear tracking and activeCascadeMask', () => {
  it('skips redundant depth clears for empty cascades and re-clears only vacated dirty layers', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const caster = {
      name: 'masked-trees',
      activeCascadeMask: 0,
      prepareShadow() {},
      drawShadow(_pass: GPURenderPassEncoder, cascade: number) {
        drawn.push(cascade);
      },
    };
    const unregister = registerShadowCaster(mock.device, caster);
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view: emptyViewState(),
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    // Frame 1 with mask=0 clears all 4 dirty layers once (no draws, skips caster uniform upload).
    const writesBefore = mock.writeBufferCalls;
    part.encode(ctx, resources);
    expect(part.stats.cascades).toBe(4);
    expect(part.stats.passes).toBe(4);
    expect(drawn).toEqual([]);
    expect(mock.writeBufferCalls).toBe(writesBefore);

    // Frame 2 with mask=0 opens 0 render passes (all 4 layers already clear).
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(0);
    expect(drawn).toEqual([]);

    // Frame 3 with only cascades 1 and 3 active opens exactly 2 passes and draws those cascades.
    caster.activeCascadeMask = (1 << 1) | (1 << 3);
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(2);
    expect(drawn).toEqual([1, 3]);
    expect(mock.writeBufferCalls).toBe(writesBefore + 1);

    // Frame 4 back to mask=0 clears only the 2 dirty layers (1 and 3), leaving 0 and 2 untouched.
    drawn.length = 0;
    caster.activeCascadeMask = 0;
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(2);
    expect(drawn).toEqual([]);

    // Frame 5 back to steady-state mask=0 opens 0 passes again.
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(0);

    unregister();
    part.destroy();
    resources.release();
  });

  it('treats casters that omit activeCascadeMask as active on every cascade', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const unregister = registerShadowCaster(mock.device, {
      name: 'legacy-caster',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view: emptyViewState(),
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(4);
    expect(drawn).toEqual([0, 1, 2, 3]);

    unregister();
    part.destroy();
    resources.release();
  });
});
