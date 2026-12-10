import type { FrameContext, Quality } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { AMBIENT_BLIT_WGSL, AMBIENT_PACK_R8_WGSL, AmbientPass, GTAO_SHADER_WGSL } from './pass.ts';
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

  it('isolates throwing destroy() in AmbientResources and hardens AmbientPass WGSL, sync pipelines, config whitelist, quality key & blit teardown', async () => {
    expect(GTAO_SHADER_WGSL).toContain('visSum / max(weightSum, 1e-4)');
    expect(GTAO_SHADER_WGSL).toContain('let fadeEndSafe = max(fadeEnd, fadeStart + 1.0);');
    expect(GTAO_SHADER_WGSL).toContain('let gamma = max(cfg.temporalParams.w, 0.0);');
    expect(AMBIENT_BLIT_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(AMBIENT_PACK_R8_WGSL).toContain('dims.x <= 0 || dims.y <= 0');

    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 0x04,
      COPY_DST: 0x02,
      COPY_SRC: 0x01,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
      STORAGE: 0x80,
      COPY_SRC: 0x04,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 });

    let texDestroyed = 0;
    let bufDestroyed = 0;
    const syncDevice = {
      queue: { writeBuffer() {} },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createRenderPipeline: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: () => ({
        destroy() {
          bufDestroyed++;
          throw new Error('simulated lost-device buffer destroy');
        },
      }),
      createTexture: () => ({
        createView: () => ({}),
        destroy() {
          texDestroyed++;
          throw new Error('simulated lost-device texture destroy');
        },
      }),
    } as unknown as GPUDevice;

    // AmbientResources.destroy() still destroys fallbackTex even if paramsBuf.destroy() throws.
    const res = AmbientResources.acquire(syncDevice);
    expect(() => res.release()).not.toThrow();
    expect(bufDestroyed).toBe(1);
    expect(texDestroyed).toBe(1);

    // AmbientPass supports sync pipeline fallback, ignores prototype/unknown keys in setConfig & quality,
    // falls back from 0/NaN ext/targets dims to ctx.width/height, and clears #blitAttachment.view on end() throw.
    const pass = new AmbientPass();
    await pass.init(syncDevice, debugRing());
    pass.setConfig({
      radiusM: 2.5,
      pollutedKey: 123,
    } as unknown as Parameters<AmbientPass['setConfig']>[0]);
    expect(pass.config.radiusM).toBe(2.5);
    expect('pollutedKey' in pass.config).toBe(false);

    // Invalid runtime quality key safely falls back to laptop without throwing.
    pass.encode({
      quality: 'toString' as unknown as Quality,
      width: 1280,
      height: 720,
      view: { yaw: 0, pitch: 0, fovRad: 1.0 },
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.stats.tier).toBe('laptop');
    expect(pass.stats.enabled).toBe(false);

    // 0/NaN ext/targets dims fall back to ctx.width/ctx.height, and throwing rpass.end() clears blit view.
    pass.setExternalInputs({
      normalRoughnessView: {} as GPUTextureView,
      motionView: {} as GPUTextureView,
      internalWidth: 0,
      internalHeight: Number.NaN,
      ambientView: { tag: 'ext-ambient' } as unknown as GPUTextureView,
    });
    let blitDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        quality: 'high',
        width: 1280,
        height: 720,
        frameUniforms: {} as GPUBuffer,
        depthView: {} as GPUTextureView,
        view: { yaw: 0, pitch: 0, fovRad: 1.0 },
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass(desc: GPURenderPassDescriptor) {
            blitDesc = desc;
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() {},
              end() {
                throw new Error('simulated blit end throw');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext),
    ).toThrow(/simulated blit end throw/);
    expect(Array.from(blitDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.destroy()).not.toThrow();
  });
});
