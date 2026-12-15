import type { RenderPass, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../src/frame/hifi-hooks.ts';
import { deltaAlong } from '../src/frame/view.ts';
import {
  destroyHeroLandmarksGpu,
  type HeroLandmarksGpuResources,
  initHeroLandmarksGpu,
} from '../src/hero-landmarks/pipelines.ts';
import {
  HERO_LANDMARK_FADE_FRAC,
  HERO_LANDMARKS_PASS_ORDER,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M as range,
} from '../src/hero-landmarks/placement.ts';
import { buildCondenser, type RidgeSite } from '../src/hero-landmarks/ridge.ts';

// Private workbench buffers. Reuse the landmark shader, lighting and depth
// conventions without adding a fourth archetype to the live placer.
export function ridgePass(ring: RingSpec, site: RidgeSite): RenderPass {
  const mesh = buildCondenser(site);
  let gpu: HeroLandmarksGpuResources | null = null;
  let frame: GPUBuffer | undefined;
  let group: GPUBindGroup | undefined;
  let destroyed = false;
  const data = new Float32Array([
    0,
    0,
    site.base,
    1,
    0,
    1,
    0,
    0.27,
    0.32,
    0.24,
    0.16,
    0.84,
    0,
    0,
    0,
    1,
  ]);
  const color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const descriptor: GPURenderPassDescriptor = {
    colorAttachments: [color],
    depthStencilAttachment: depth,
  };
  return {
    name: 'ridge',
    order: HERO_LANDMARKS_PASS_ORDER,
    async init(device) {
      gpu = await initHeroLandmarksGpu(device, () => destroyed);
      if (!gpu) return;
      // This instance of the atlas belongs only to the single-site workbench.
      if (
        mesh.vertices.byteLength > gpu.vertexBuffer.size ||
        mesh.indices.byteLength > gpu.indexBuffer.size
      ) {
        destroyHeroLandmarksGpu(gpu);
        gpu = null;
        throw new Error('Condenser exceeds landmark atlas capacity');
      }
      device.queue.writeBuffer(gpu.vertexBuffer, 0, mesh.vertices);
      device.queue.writeBuffer(gpu.indexBuffer, 0, mesh.indices);
      device.queue.writeBuffer(gpu.paramsBuffer, 0, new Float32Array([0, 0, range, 0]));
    },
    setRing() {},
    encode(ctx) {
      if (!gpu) return;
      const view = ctx.view;
      data[0] = deltaAlong(view.ts0, view.s, 0, site.s, ring.circumferenceM);
      data[1] = site.u - view.u;
      const distance = Math.hypot(data[0], data[1], site.base - view.h);
      if (distance >= range) return;
      const fade = Math.max(
        0,
        (distance / range - HERO_LANDMARK_FADE_FRAC) / (1 - HERO_LANDMARK_FADE_FRAC),
      );
      data[5] = 1 - fade * fade * (3 - 2 * fade);
      gpu.device.queue.writeBuffer(gpu.instanceBuffer, 0, data);
      if (!group || frame !== ctx.frameUniforms) {
        frame = ctx.frameUniforms;
        group = gpu.device.createBindGroup({
          layout: gpu.layout,
          entries: [
            { binding: 0, resource: { buffer: frame } },
            { binding: 1, resource: { buffer: gpu.paramsBuffer } },
            { binding: 2, resource: { buffer: gpu.instanceBuffer } },
          ],
        });
      }
      gpu.shadows.flush();
      const { sharedColorPass, targets } = ctx as HifiFrameContext;
      const shared =
        sharedColorPass?.hasDepth && !sharedColorPass.hasReadOnlyDepth
          ? sharedColorPass.encoder
          : null;
      color.view = ctx.colorView;
      depth.view = ctx.depthView;
      const pass = shared ?? ctx.encoder.beginRenderPass(descriptor);
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(fade > 0 ? gpu.litFade : gpu.litSolid);
      pass.setBindGroup(0, group);
      pass.setBindGroup(1, gpu.shadows.bindGroup);
      pass.setBindGroup(2, gpu.ambient.bindGroup);
      pass.setVertexBuffer(0, gpu.vertexBuffer);
      pass.setIndexBuffer(gpu.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indices.length);
      if (!shared) pass.end();
    },
    destroy() {
      destroyed = true;
      destroyHeroLandmarksGpu(gpu);
      gpu = null;
      frame = undefined;
      group = undefined;
    },
  };
}
