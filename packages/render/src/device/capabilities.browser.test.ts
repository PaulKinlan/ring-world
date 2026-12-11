// Live Chromium/WebGPU capability probe & TRANSIENT_ATTACHMENT validation test (#4798).
// Verifies feature negotiation, Immediates detection, zero-validation-error transient depth
// passes, zero backing VRAM accounting, and ImpostorAtlas transient depth creation on real GPU.
import { afterEach, describe, expect, it } from 'vitest';
import { ImpostorAtlas } from '../trees/impostors.ts';
import {
  createTransientRenderAttachment,
  GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
} from './capabilities.ts';
import { createGpu, type Gpu } from './device.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

describe('WebGPU #4798 live capabilities and TRANSIENT_ATTACHMENT', () => {
  it('negotiates supported extensions, probes immediates, and runs a zero-error transient depth pass', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const gpu: Gpu = await createGpu();
    cleanups.push(() => {
      gpu.vram.detach();
      gpu.device.destroy();
    });

    const adapterFeatures = [...gpu.adapter.features].map(String).sort();
    console.info(
      '[webgpu-4798-probe]',
      JSON.stringify({
        vendor: gpu.info.vendor,
        architecture: gpu.info.architecture,
        adapterFeatures,
        grantedFeatures: gpu.features,
        capabilities: gpu.capabilities,
      }),
    );

    // Every adapter-advertised ASTC / uniform-buffer-standard-layout feature should be negotiated when accepted.
    if (gpu.adapter.features.has('texture-compression-astc')) {
      expect(gpu.capabilities.textureCompressionAstc).toBe(true);
    }
    if (gpu.adapter.features.has('texture-compression-bc')) {
      expect(gpu.capabilities.textureCompressionBc).toBe(true);
    }
    expect(Array.isArray(gpu.capabilities.extensions)).toBe(true);
    expect(gpu.capabilities.immediates.maxImmediateSize).toBeGreaterThanOrEqual(0);

    // Verify transient render attachment creation, render pass execution, and VRAM accounting.
    const beforeVram = gpu.vram.snapshot().totalBytes;
    gpu.device.pushErrorScope('validation');
    const colorTex = gpu.device.createTexture({
      label: 'probe color',
      size: [64, 64, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = createTransientRenderAttachment(gpu.device, {
      label: 'probe transient depth',
      size: [64, 64, 1],
      format: 'depth32float',
    });
    const duringVram = gpu.vram.snapshot().totalBytes;
    const expectedColorBytes = 64 * 64 * 4;
    const expectedDepthBytes = gpu.capabilities.transientAttachment ? 0 : 64 * 64 * 4;
    expect(duringVram - beforeVram).toBe(expectedColorBytes + expectedDepthBytes);
    if (gpu.capabilities.transientAttachment) {
      expect((depthTex.usage & GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT) !== 0).toBe(true);
    }

    const enc = gpu.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: colorTex.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.end();
    gpu.device.queue.submit([enc.finish()]);
    await gpu.device.queue.onSubmittedWorkDone();
    const passErr = await gpu.device.popErrorScope();
    expect(passErr).toBeNull();
    colorTex.destroy();
    depthTex.destroy();

    // Verify ImpostorAtlas creates its 1 MiB pass-local bake depth cleanly with zero validation errors.
    gpu.device.pushErrorScope('validation');
    const speciesBuf = gpu.device.createBuffer({
      label: 'probe species palette',
      size: 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const atlas = await ImpostorAtlas.create(gpu.device, speciesBuf);
    const atlasErr = await gpu.device.popErrorScope();
    expect(atlasErr).toBeNull();
    atlas.destroy();
    speciesBuf.destroy();
  });
});
