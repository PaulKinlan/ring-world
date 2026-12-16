import type { FrameContext, RingSpec, WaterHouseSite } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import type { HeroLandmarksGpuResources } from './pipelines.ts';
import {
  type GroundHeightSampler,
  HERO_LANDMARK_FADE_FRAC,
  HERO_LANDMARK_SOLID_FADE_THRESHOLD,
} from './placement.ts';
import { buildWaterHouseMesh } from './water-house-mesh.ts';

/** One opt-in pad, separate from the procedural atlas and its 64-instance cap. */
export class WaterHouse {
  readonly #site: WaterHouseSite;
  readonly #data: Float32Array<ArrayBuffer>;
  #vertex?: GPUBuffer;
  #index?: GPUBuffer;
  #instances?: GPUBuffer;
  #frame?: GPUBuffer;
  #group?: GPUBindGroup;
  #surfaceStart = 0;
  #surfaceCount = 0;
  fading = false;

  constructor(site: WaterHouseSite) {
    this.#site = site;
    const film = site.completed ? [0.016, 0.25, 0.32, 0.55] : [0.2, 0.088, 0.035, 0.95];
    this.#data = new Float32Array([
      0,
      0,
      0,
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
      0,
      0,
      0,
      1,
      0,
      1,
      0,
      0.27,
      ...film,
      0,
      0,
      0,
      1,
    ]);
  }

  #upload(device: GPUDevice) {
    const { vertices, indices, surfaceStart } = buildWaterHouseMesh(this.#site.completed);
    this.#surfaceStart = surfaceStart;
    this.#surfaceCount = indices.length - surfaceStart;
    this.#vertex = device.createBuffer({
      label: 'water-house.vertices',
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.#index = device.createBuffer({
      label: 'water-house.indices',
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#vertex, 0, vertices);
    device.queue.writeBuffer(this.#index, 0, indices);
    this.#instances = device.createBuffer({
      label: 'water-house.instances',
      size: this.#data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  prepare(
    ctx: FrameContext,
    ring: RingSpec,
    gpu: HeroLandmarksGpuResources,
    ground: GroundHeightSampler,
    distance: number,
  ) {
    const { pos } = this.#site;
    const view = ctx.view;
    const ds = deltaAlong(view.ts0, view.s, pos.ts0, pos.s, ring.circumferenceM);
    const du = pos.u - view.u;
    const range = Math.min(distance, 1600);
    const d = Math.hypot(ds, du, pos.h - view.h);
    if (!(d < range)) return false;
    const h = ground(ring, pos.ts0, pos.s, pos.u);
    if (h === null || !Number.isFinite(h) || h <= 1.8) return false;
    const tower = ground(ring, pos.ts0, pos.s - 8, pos.u + 7);
    if (tower === null || !Number.isFinite(tower) || tower <= 1.8) return false;
    const t = Math.max(0, (d / range - HERO_LANDMARK_FADE_FRAC) / (1 - HERO_LANDMARK_FADE_FRAC));
    const fade = 1 - t * t * (3 - 2 * t);
    this.fading = fade < HERO_LANDMARK_SOLID_FADE_THRESHOLD;
    if (!this.#instances) this.#upload(gpu.device);
    if (!this.#instances) return false;
    if (!this.#group || this.#frame !== ctx.frameUniforms) {
      this.#frame = ctx.frameUniforms;
      this.#group = gpu.device.createBindGroup({
        label: 'water-house',
        layout: gpu.layout,
        entries: [
          { binding: 0, resource: { buffer: this.#frame } },
          { binding: 1, resource: { buffer: gpu.paramsBuffer } },
          { binding: 2, resource: { buffer: this.#instances } },
        ],
      });
    }
    const a = this.#data;
    a[0] = a[16] = ds;
    a[1] = a[17] = du;
    a[2] = a[18] = h;
    a[5] = a[21] = fade;
    gpu.device.queue.writeBuffer(this.#instances, 0, a);
    return true;
  }

  draw(pass: GPURenderPassEncoder) {
    if (!this.#group || !this.#vertex || !this.#index) return 0;
    pass.setBindGroup(0, this.#group);
    pass.setVertexBuffer(0, this.#vertex);
    pass.setIndexBuffer(this.#index, 'uint32');
    pass.drawIndexed(this.#surfaceStart, 1, 0, 0, 0);
    pass.drawIndexed(this.#surfaceCount, 1, this.#surfaceStart, 0, 1);
    return 2;
  }

  destroy() {
    this.#vertex?.destroy();
    this.#index?.destroy();
    this.#instances?.destroy();
  }
}
