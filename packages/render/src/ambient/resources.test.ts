import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AmbientResources } from './resources.ts';

interface MockCounts {
  buffersCreated: number;
  buffersDestroyed: number;
  texturesCreated: number;
  texturesDestroyed: number;
  writeBufferCalls: number;
}

function makeMockDevice(): { device: GPUDevice; counts: MockCounts } {
  const counts: MockCounts = {
    buffersCreated: 0,
    buffersDestroyed: 0,
    texturesCreated: 0,
    texturesDestroyed: 0,
    writeBufferCalls: 0,
  };
  const device = {
    queue: {
      writeBuffer() {
        counts.writeBufferCalls += 1;
      },
    },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      return { label: desc.label } as unknown as GPUBindGroupLayout;
    },
    createBuffer() {
      counts.buffersCreated += 1;
      let destroyed = false;
      return {
        destroy() {
          if (!destroyed) {
            destroyed = true;
            counts.buffersDestroyed += 1;
          }
        },
      } as unknown as GPUBuffer;
    },
    createTexture() {
      counts.texturesCreated += 1;
      let destroyed = false;
      return {
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {
          if (!destroyed) {
            destroyed = true;
            counts.texturesDestroyed += 1;
          }
        },
      } as unknown as GPUTexture;
    },
    createBindGroup(desc: GPUBindGroupDescriptor) {
      return { label: desc.label } as unknown as GPUBindGroup;
    },
  } as unknown as GPUDevice;
  return { device, counts };
}

describe('AmbientResources lifecycle', () => {
  beforeEach(() => {
    const g = globalThis as Record<string, unknown>;
    if (!g.GPUBufferUsage) vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x0040, COPY_DST: 0x0008 });
    if (!g.GPUTextureUsage) {
      vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });
    }
    if (!g.GPUShaderStage)
      vi.stubGlobal('GPUShaderStage', { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refcounts acquire/release, destroys GPU objects on last release, and reallocates cleanly after destroy', () => {
    const { device, counts } = makeMockDevice();

    const first = AmbientResources.acquire(device);
    const second = AmbientResources.acquire(device);
    expect(second).toBe(first);
    expect(first.destroyed).toBe(false);
    expect(counts.buffersCreated).toBe(1);
    expect(counts.texturesCreated).toBe(1);

    first.release();
    expect(first.destroyed).toBe(false);
    expect(counts.buffersDestroyed).toBe(0);
    expect(counts.texturesDestroyed).toBe(0);

    second.release();
    expect(first.destroyed).toBe(true);
    expect(counts.buffersDestroyed).toBe(1);
    expect(counts.texturesDestroyed).toBe(1);

    // Post-destroy release/setPacked/clear are safe no-ops; retain throws.
    second.release();
    first.setPacked({} as GPUTextureView, 0.75);
    first.clear();
    expect(() => first.retain()).toThrow();

    // Re-acquiring on the same device creates a fresh live instance.
    const next = AmbientResources.acquire(device);
    expect(next).not.toBe(first);
    expect(next.destroyed).toBe(false);
    expect(counts.buffersCreated).toBe(2);
    expect(counts.texturesCreated).toBe(2);

    next.release();
    expect(next.destroyed).toBe(true);
    expect(counts.buffersDestroyed).toBe(2);
    expect(counts.texturesDestroyed).toBe(2);
  });

  it('keeps fallbackBindGroup stable across setPacked/clear transitions', () => {
    const { device } = makeMockDevice();
    const res = AmbientResources.acquire(device);
    const fallback = res.fallbackBindGroup;
    expect(res.bindGroup).toBe(fallback);

    res.setPacked({} as GPUTextureView, 0.85);
    expect(res.bindGroup).not.toBe(fallback);
    expect(res.fallbackBindGroup).toBe(fallback);

    res.clear();
    expect(res.bindGroup).toBe(fallback);
    expect(res.fallbackBindGroup).toBe(fallback);

    res.release();
  });

  it('destroys #paramsBuf on constructor texture allocation failure without leaking (#802)', () => {
    const { device, counts } = makeMockDevice();
    (device as unknown as { createTexture: () => never }).createTexture = () => {
      throw new Error('simulated texture OOM');
    };
    expect(() => AmbientResources.acquire(device)).toThrow(/simulated texture OOM/);
    expect(counts.buffersCreated).toBe(1);
    expect(counts.buffersDestroyed).toBe(1);
  });
});
