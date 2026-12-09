// Auto-discovered instanced modular structures render pass (`?flags=building`, order 212, #1366).
// Coalesces directly into `ctx.sharedColorPass`, receives shadows & GTAO, and allocates zero objects in encode().
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { createBuildingPackScratch, packBuildingBatchInto } from './batch.ts';
import buildingBodyWgsl from './building.wgsl?raw';
import { buildAllBuildingMeshes } from './meshes.ts';
import {
  BUILDING_DRAW_DISTANCE_M,
  BUILDING_FLAG,
  BUILDING_INSTANCE_BYTES,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  BUILDING_PASS_ORDER,
  BUILDING_VERTEX_BYTES,
  type BuildingMeshRange,
  type BuildingPassStats,
  type BuildingRenderBatch,
  type BuildingStateSnapshotLike,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

/** Feature flag gating modular building structures (`?flags=building`). */
export const flag = BUILDING_FLAG;

export const BUILDING_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  shadowAtWgsl(1),
  ambientSampleWgsl(2),
  buildingBodyWgsl,
);

const BUILDING_PARAMS_BYTES = 16;

export class BuildingPass implements RenderPass {
  readonly name = 'building';
  readonly order = BUILDING_PASS_ORDER;

  readonly stats: BuildingPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #meshRanges: readonly BuildingMeshRange[] = [];

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #batch: BuildingRenderBatch | null = null;
  #reducedMotion = false;
  #drawDistanceM = BUILDING_DRAW_DISTANCE_M;

  readonly #scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'building',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  /** Feeds a zero-copy `BuildingRenderBatch` or `sim-building` `BuildingStateSnapshot` cleanly. */
  setBuildingBatch(batch: BuildingRenderBatch | BuildingStateSnapshotLike | null): void {
    if (!batch) {
      this.#batch = null;
      return;
    }
    if ('parts' in batch) {
      this.#batch = batch.active === false ? null : batch.parts;
      return;
    }
    this.#batch = batch;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  setDrawDistance(distM: number): void {
    if (!Number.isFinite(distM)) return;
    this.#drawDistanceM = Math.max(60, Math.min(800, distM));
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    try {
      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);

      const layout = device.createBindGroupLayout({
        label: 'building',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });

      const mod = device.createShaderModule({
        label: 'building',
        code: BUILDING_SHADER_WGSL,
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'building',
        layout: device.createPipelineLayout({
          label: 'building',
          bindGroupLayouts: [layout, shadows.layout, ambient.layout],
        }),
        vertex: {
          module: mod,
          entryPoint: 'vsBuilding',
          buffers: [
            {
              arrayStride: BUILDING_VERTEX_BYTES,
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module: mod,
          entryPoint: 'fsBuilding',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: {
          topology: 'triangle-list',
          frontFace: 'cw',
          cullMode: 'back',
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#initToken !== token || this.#destroyed) {
        shadows.release();
        ambient.release();
        return;
      }

      const meshes = buildAllBuildingMeshes();
      const vBytes = Math.ceil(meshes.vertices.byteLength / 4) * 4;
      const iBytes = Math.ceil(meshes.indices.byteLength / 4) * 4;

      vertexBuffer = device.createBuffer({
        label: 'building-vertices',
        size: vBytes,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(
        vertexBuffer,
        0,
        meshes.vertices.buffer,
        meshes.vertices.byteOffset,
        meshes.vertices.byteLength,
      );

      indexBuffer = device.createBuffer({
        label: 'building-indices',
        size: iBytes,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(
        indexBuffer,
        0,
        meshes.indices.buffer,
        meshes.indices.byteOffset,
        meshes.indices.byteLength,
      );

      instanceBuffer = device.createBuffer({
        label: 'building-instances',
        size: MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'building-params',
        size: BUILDING_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      if (this.#initToken !== token || this.#destroyed) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        shadows.release();
        ambient.release();
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#meshRanges = meshes.ranges;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        vertexBuffer?.destroy();
      } catch {}
      try {
        indexBuffer?.destroy();
      } catch {}
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      try {
        shadows?.release();
      } catch {}
      try {
        ambient?.release();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  #ensureBindGroup(
    device: GPUDevice,
    layout: GPUBindGroupLayout,
    frameUniforms: GPUBuffer,
  ): GPUBindGroup | null {
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    if (!this.#paramsBuffer || !this.#instanceBuffer) return null;
    this.#bindGroup = device.createBindGroup({
      label: 'building-frame-group',
      layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: { buffer: this.#instanceBuffer } },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    this.stats.lastBindGroupRebuilds++;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !this.#ring ||
      !this.#batch ||
      this.#batch.count <= 0
    ) {
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packBuildingBatchInto(
      this.#batch,
      this.#camPos,
      this.#ring.circumferenceM,
      this.#scratch,
      this.#drawDistanceM,
    );
    if (visible <= 0) return;

    const bg = this.#ensureBindGroup(this.#device, this.#layout, ctx.frameUniforms);
    if (!bg) return;

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instanceData.buffer,
      this.#scratch.instanceData.byteOffset,
      visible * BUILDING_INSTANCE_FLOATS * 4,
    );

    // `#paramsData` is a Float32Array: compare against f32-rounded values, or a draw distance
    // like 240 m (fadeStart 211.2 m, not exact in f32) would miss the cache every frame.
    const drawDist = Math.fround(this.#drawDistanceM);
    const fadeStart = Math.fround(this.#drawDistanceM * 0.88);
    const motionScale = this.#reducedMotion ? 0 : 1;
    if (
      this.#paramsData[0] !== drawDist ||
      this.#paramsData[1] !== fadeStart ||
      this.#paramsData[2] !== motionScale
    ) {
      this.#paramsData[0] = drawDist;
      this.#paramsData[1] = fadeStart;
      this.#paramsData[2] = motionScale;
      this.#paramsData[3] = 0;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    this.#shadows.flush();

    const hifi = ctx as HifiFrameContext;
    // BuildingPass writes depth (depthWriteEnabled: true) and does not run in PrepassPass, so
    // it must not coalesce into TerrainPass's depthReadOnly sharedColorPass when prepassRan is
    // true (WebGPU validation error). Writable non-prepass depth passes still coalesce (#1463).
    const shared =
      !hifi.prepassRan && hifi.sharedColorPass?.hasDepth ? hifi.sharedColorPass : undefined;
    let pass: GPURenderPassEncoder | null = null;
    let drawCalls = 0;
    try {
      if (shared) {
        pass = shared.encoder;
        this.stats.lastCoalesced = true;
        const rawW =
          hifi.targets &&
          Number.isFinite(hifi.targets.internalWidth) &&
          hifi.targets.internalWidth >= 1
            ? hifi.targets.internalWidth
            : ctx.width;
        const rawH =
          hifi.targets &&
          Number.isFinite(hifi.targets.internalHeight) &&
          hifi.targets.internalHeight >= 1
            ? hifi.targets.internalHeight
            : ctx.height;
        const fbW = Number.isFinite(rawW) ? Math.floor(rawW) : 0;
        const fbH = Number.isFinite(rawH) ? Math.floor(rawH) : 0;
        if (fbW > 0 && fbH > 0) {
          if (typeof pass.setViewport === 'function') {
            pass.setViewport(0, 0, fbW, fbH, 0, 1);
          }
          if (typeof pass.setScissorRect === 'function') {
            pass.setScissorRect(0, 0, fbW, fbH);
          }
        }
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, bg);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');

      for (let p = 0; p < BUILDING_PART_COUNT; p++) {
        const count = this.#scratch.partCounts[p] ?? 0;
        if (count <= 0) continue;
        const offset = this.#scratch.partOffsets[p] ?? 0;
        const range = this.#meshRanges[p];
        if (!range) continue;
        pass.drawIndexed(range.indexCount, count, range.firstIndex, range.baseVertex, offset);
        drawCalls++;
      }
    } finally {
      if (!shared) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = drawCalls;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    try {
      this.#vertexBuffer?.destroy();
    } catch {}
    try {
      this.#indexBuffer?.destroy();
    } catch {}
    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    try {
      this.#shadows?.release();
    } catch {}
    try {
      this.#ambient?.release();
    } catch {}
    this.#paramsData.fill(Number.NaN);
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const createBuildingPass: RenderPassFactory = () => new BuildingPass();

export default createBuildingPass;
