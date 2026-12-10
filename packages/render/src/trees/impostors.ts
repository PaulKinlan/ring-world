// 8 azimuth x 2 elevation (128 px tile -> 1024 x 256 per layer) impostor atlas layout math,
// amortized multi-frame bake queue, and WebGPU offscreen baking pass (docs/tasks/render-trees.md).
//
// Each variant layer stores:
//   - albedoTex      (rgba8unorm-srgb): linear unlit base colour in RGB, binary coverage in A.
//   - normalDepthTex (rgba8unorm):      yaw-unrotated local outward unit normal * 0.5 + 0.5 in RGB,
//                                       normalized ortho view depth (0 back .. 1 front) in A.
import { floorMod } from '@arcward/core';
import { transientAttachmentUsage } from '../device/capabilities.ts';
import impostorBakeWgsl from './impostor-bake.wgsl?raw';
import {
  MAX_TREE_VARIANTS,
  TREE_VERTEX_STRIDE_BYTES,
  type TreeVariantAllocation,
} from './meshes.ts';

export const IMPOSTOR_AZIMUTHS = 8;
export const IMPOSTOR_ELEVATIONS = 2;
export const IMPOSTOR_VIEWS_PER_VARIANT = IMPOSTOR_AZIMUTHS * IMPOSTOR_ELEVATIONS; // 16
export const IMPOSTOR_TILE_PX = 128;
export const IMPOSTOR_ATLAS_WIDTH = IMPOSTOR_AZIMUTHS * IMPOSTOR_TILE_PX; // 1024
export const IMPOSTOR_ATLAS_HEIGHT = IMPOSTOR_ELEVATIONS * IMPOSTOR_TILE_PX; // 256
/** Bake elevations (rad): row 0 = 10 deg eye-level sweep, row 1 = 52 deg gliding/overhead sweep. */
export const IMPOSTOR_ELEVATIONS_RAD: readonly [number, number] = [
  (10 * Math.PI) / 180,
  (52 * Math.PI) / 180,
];
/** Bounding-sphere safety margin so crowns never touch the 128 px tile edge. */
export const IMPOSTOR_BOUNDS_PAD = 1.04;
/** Default views rendered per frame to spread impostor atlas bakes across frames (2 frames/variant). */
export const DEFAULT_BAKE_VIEWS_PER_FRAME = 8;
const INITIAL_ATLAS_LAYERS = 16;
const BAKE_UNIFORM_STRIDE_BYTES = 256; // satisfies WebGPU default minUniformBufferOffsetAlignment
const BAKE_UNIFORM_FLOATS = 16; // 4 x vec4<f32>

const TAU = Math.PI * 2;

export function impostorViewIndex(azimuthIdx: number, elevationIdx: number): number {
  return elevationIdx * IMPOSTOR_AZIMUTHS + azimuthIdx;
}

export function impostorViewAngles(
  azimuthIdx: number,
  elevationIdx: number,
): { azimuthRad: number; elevationRad: number } {
  const a = floorMod(azimuthIdx, IMPOSTOR_AZIMUTHS);
  const e = elevationIdx <= 0 ? 0 : 1;
  return {
    azimuthRad: (a / IMPOSTOR_AZIMUTHS) * TAU,
    elevationRad: IMPOSTOR_ELEVATIONS_RAD[e] as number,
  };
}

export function impostorTilePixelRect(
  azimuthIdx: number,
  elevationIdx: number,
): { x: number; y: number; width: number; height: number } {
  const a = floorMod(azimuthIdx, IMPOSTOR_AZIMUTHS);
  const e = elevationIdx <= 0 ? 0 : 1;
  return {
    x: a * IMPOSTOR_TILE_PX,
    y: e * IMPOSTOR_TILE_PX,
    width: IMPOSTOR_TILE_PX,
    height: IMPOSTOR_TILE_PX,
  };
}

/** Normalized atlas UV rect for `(azimuthIdx, elevationIdx)`, optionally inset by half a texel. */
export function impostorTileUvRect(
  azimuthIdx: number,
  elevationIdx: number,
  halfTexelInset = true,
): { u0: number; v0: number; u1: number; v1: number } {
  const r = impostorTilePixelRect(azimuthIdx, elevationIdx);
  const pad = halfTexelInset ? 0.5 : 0;
  return {
    u0: (r.x + pad) / IMPOSTOR_ATLAS_WIDTH,
    v0: (r.y + pad) / IMPOSTOR_ATLAS_HEIGHT,
    u1: (r.x + r.width - pad) / IMPOSTOR_ATLAS_WIDTH,
    v1: (r.y + r.height - pad) / IMPOSTOR_ATLAS_HEIGHT,
  };
}

/** Enclosing vertical-centered sphere guaranteed to stay inside [-1, 1]^2 from every angle. */
export function impostorBoundingSphere(
  heightM: number,
  radiusM: number,
): { centerZ: number; halfExtent: number } {
  const h = Number.isFinite(heightM) ? Math.max(0.1, heightM) : 0.1;
  const r = Number.isFinite(radiusM) ? Math.max(0.1, radiusM) : 0.1;
  return {
    centerZ: h * 0.5,
    halfExtent: Math.hypot(r, h * 0.5) * IMPOSTOR_BOUNDS_PAD,
  };
}

/**
 * Conservative aspect-fitted quad scale `(fitX, fitY)` in `(0, 1]` matching `impostor-draw.wgsl`.
 * Encloses the orthographic projection of the tree's bounding cylinder `(radiusM, heightM)` across
 * the active baked elevation row(s) with a 2-texel margin so crowns never clip while skipping empty
 * billboard margins.
 */
export function impostorQuadFit(
  heightM: number,
  radiusM: number,
  halfExtent: number,
  elevT: number,
): { fitX: number; fitY: number } {
  const margin = 2 / IMPOSTOR_TILE_PX;
  const invHalf = 1 / Math.max(1e-4, halfExtent);
  const fitX = Math.min(1, radiusM * invHalf + margin);
  const elevLow = IMPOSTOR_ELEVATIONS_RAD[0];
  const elevHigh = IMPOSTOR_ELEVATIONS_RAD[1];
  const projLow = 0.5 * heightM * Math.cos(elevLow) + radiusM * Math.sin(elevLow);
  const projHigh = 0.5 * heightM * Math.cos(elevHigh) + radiusM * Math.sin(elevHigh);
  let projY = Math.max(projLow, projHigh);
  if (elevT <= 0) projY = projLow;
  else if (elevT >= 1) projY = projHigh;
  const fitY = Math.min(1, projY * invHalf + margin);
  return { fitX, fitY };
}

type Vec3 = readonly [number, number, number];

/**
 * Right-handed orthonormal basis (`right x up = +viewDir`) pointing FROM tree center TO bake camera
 * in the tree's yaw-unrotated Z-up tangent frame.
 */
export function impostorOrthoBasis(
  azimuthRad: number,
  elevationRad: number,
): { viewDir: Vec3; right: Vec3; up: Vec3 } {
  const ca = Math.cos(azimuthRad);
  const sa = Math.sin(azimuthRad);
  const ce = Math.cos(elevationRad);
  const se = Math.sin(elevationRad);
  return {
    viewDir: [ce * ca, ce * sa, se],
    right: [-sa, ca, 0],
    up: [-se * ca, -se * sa, ce],
  };
}

/**
 * Maps a yaw-unrotated tree-to-camera unit direction `(x, y, z)` to its nearest azimuth column
 * `0..7`, nearest elevation row `0..1`, and smooth elevation interpolation fraction `[0, 1]`.
 */
export function selectImpostorView(
  localDirX: number,
  localDirY: number,
  localDirZ: number,
): { azimuthIdx: number; elevationIdx: number; elevationBlend: number } {
  if (!Number.isFinite(localDirX) || !Number.isFinite(localDirY) || !Number.isFinite(localDirZ)) {
    return { azimuthIdx: 0, elevationIdx: 0, elevationBlend: 0 };
  }
  const len = Math.hypot(localDirX, localDirY, localDirZ);
  const inv = len > 1e-6 ? 1 / len : 1;
  const x = localDirX * inv;
  const y = localDirY * inv;
  const z = Math.max(-1, Math.min(1, localDirZ * inv));

  const az = floorMod(Math.atan2(y, x), TAU);
  const azimuthIdx = Math.floor((az / TAU) * IMPOSTOR_AZIMUTHS + 0.5) % IMPOSTOR_AZIMUTHS;

  const elev = Math.asin(z);
  const e0 = IMPOSTOR_ELEVATIONS_RAD[0];
  const e1 = IMPOSTOR_ELEVATIONS_RAD[1];
  const elevationBlend = Math.max(0, Math.min(1, (elev - e0) / Math.max(1e-5, e1 - e0)));
  const elevationIdx = elevationBlend >= 0.5 ? 1 : 0;
  return { azimuthIdx, elevationIdx, elevationBlend };
}

export interface BakeTask {
  readonly variantSlot: number;
  readonly viewIndex: number;
  readonly azimuthIdx: number;
  readonly elevationIdx: number;
  readonly isFirstViewOfVariant: boolean;
  readonly isLastViewOfVariant: boolean;
}

/** Pure FIFO scheduler spreading 16-view variant bakes across multiple frames. */
export class ImpostorBakeQueue {
  readonly #queue: { variantSlot: number; nextView: number }[] = [];
  readonly #queued = new Set<number>();
  readonly #ready = new Set<number>();

  get pendingViews(): number {
    let sum = 0;
    for (let i = 0; i < this.#queue.length; i++) {
      const item = this.#queue[i];
      if (item) sum += IMPOSTOR_VIEWS_PER_VARIANT - item.nextView;
    }
    return sum;
  }

  get readyCount(): number {
    return this.#ready.size;
  }

  isReady(variantSlot: number): boolean {
    return this.#ready.has(variantSlot);
  }

  enqueue(variantSlot: number): void {
    if (!Number.isInteger(variantSlot) || variantSlot < 0) return;
    if (this.#ready.has(variantSlot) || this.#queued.has(variantSlot)) return;
    this.#queued.add(variantSlot);
    this.#queue.push({ variantSlot, nextView: 0 });
  }

  unmarkReady(variantSlot: number): void {
    this.#ready.delete(variantSlot);
  }

  take(maxViews: number, out: BakeTask[] = []): BakeTask[] {
    out.length = 0;
    const limit = Number.isFinite(maxViews) ? Math.max(0, Math.floor(maxViews)) : 0;
    while (out.length < limit && this.#queue.length > 0) {
      const head = this.#queue[0] as { variantSlot: number; nextView: number };
      const viewIndex = head.nextView++;
      const elevationIdx = Math.floor(viewIndex / IMPOSTOR_AZIMUTHS);
      const azimuthIdx = viewIndex % IMPOSTOR_AZIMUTHS;
      const isLast = head.nextView >= IMPOSTOR_VIEWS_PER_VARIANT;
      out.push({
        variantSlot: head.variantSlot,
        viewIndex,
        azimuthIdx,
        elevationIdx,
        isFirstViewOfVariant: viewIndex === 0,
        isLastViewOfVariant: isLast,
      });
      if (isLast) {
        this.#queue.shift();
        this.#queued.delete(head.variantSlot);
        this.#ready.add(head.variantSlot);
      }
    }
    return out;
  }

  reset(): void {
    this.#queue.length = 0;
    this.#queued.clear();
    this.#ready.clear();
  }
}

/** GPU textures and offscreen pipeline that bake each loaded tree variant into its 8x2 atlas layer. */
export class ImpostorAtlas {
  readonly queue = new ImpostorBakeQueue();
  readonly #device: GPUDevice;
  readonly #maxLayers: number;
  #capacity: number;
  #generation = 0;
  #albedoTex: GPUTexture;
  #normalDepthTex: GPUTexture;
  #albedoView: GPUTextureView;
  #normalDepthView: GPUTextureView;
  #albedoLayerViews: GPUTextureView[] = [];
  #normalDepthLayerViews: GPUTextureView[] = [];
  readonly #depthTex: GPUTexture;
  readonly #depthView: GPUTextureView;
  readonly #uniformBuffer: GPUBuffer;
  readonly #uniformData = new Float32Array(
    (IMPOSTOR_VIEWS_PER_VARIANT * BAKE_UNIFORM_STRIDE_BYTES) / 4,
  );
  readonly #bindGroup: GPUBindGroup;
  readonly #pipeline: GPURenderPipeline;
  readonly #taskScratch: BakeTask[] = [];
  readonly #retiredTextures: { encoder: GPUCommandEncoder; texture: GPUTexture }[] = [];
  readonly #dynOffset: [number] = [0];
  readonly #colorAtt0: GPURenderPassColorAttachment;
  readonly #colorAtt1: GPURenderPassColorAttachment;
  readonly #depthAtt: GPURenderPassDepthStencilAttachment;
  readonly #passDesc: GPURenderPassDescriptor;

  private constructor(
    device: GPUDevice,
    capacity: number,
    maxLayers: number,
    pipeline: GPURenderPipeline,
    bindGroup: GPUBindGroup,
    uniformBuffer: GPUBuffer,
    depthTex: GPUTexture,
  ) {
    this.#device = device;
    this.#capacity = capacity;
    this.#maxLayers = maxLayers;
    this.#pipeline = pipeline;
    this.#bindGroup = bindGroup;
    this.#uniformBuffer = uniformBuffer;
    this.#depthTex = depthTex;
    this.#depthView = depthTex.createView({ label: 'impostor bake depth' });

    const created = this.#createLayerTextures(capacity);
    this.#albedoTex = created.albedoTex;
    this.#normalDepthTex = created.normalDepthTex;
    this.#albedoView = created.albedoView;
    this.#normalDepthView = created.normalDepthView;
    this.#albedoLayerViews = created.albedoLayerViews;
    this.#normalDepthLayerViews = created.normalDepthLayerViews;

    this.#colorAtt0 = {
      view: this.#albedoLayerViews[0] as GPUTextureView,
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
      loadOp: 'clear',
      storeOp: 'store',
    };
    this.#colorAtt1 = {
      view: this.#normalDepthLayerViews[0] as GPUTextureView,
      clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
      loadOp: 'clear',
      storeOp: 'store',
    };
    this.#depthAtt = {
      view: this.#depthView,
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'discard',
    };
    this.#passDesc = {
      label: 'trees impostor bake',
      colorAttachments: [this.#colorAtt0, this.#colorAtt1],
      depthStencilAttachment: this.#depthAtt,
    };
  }

  static async create(device: GPUDevice, speciesPaletteBuffer: GPUBuffer): Promise<ImpostorAtlas> {
    const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    const maxLayers = Math.min(MAX_TREE_VARIANTS, Math.max(1, device.limits.maxTextureArrayLayers));
    const capacity = Math.min(INITIAL_ATLAS_LAYERS, maxLayers);
    const uniformBuffer = device.createBuffer({
      label: 'impostor bake uniforms',
      size: IMPOSTOR_VIEWS_PER_VARIANT * BAKE_UNIFORM_STRIDE_BYTES,
      usage: bufUniform | bufCopyDst,
    });
    const bgl = device.createBindGroupLayout({
      label: 'impostor bake',
      entries: [
        {
          binding: 0,
          visibility: stageVertex | stageFragment,
          buffer: {
            type: 'uniform',
            hasDynamicOffset: true,
            minBindingSize: BAKE_UNIFORM_FLOATS * 4,
          },
        },
        {
          binding: 1,
          visibility: stageFragment,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const bindGroup = device.createBindGroup({
      label: 'impostor bake',
      layout: bgl,
      entries: [
        {
          binding: 0,
          resource: { buffer: uniformBuffer, offset: 0, size: BAKE_UNIFORM_FLOATS * 4 },
        },
        { binding: 1, resource: { buffer: speciesPaletteBuffer } },
      ],
    });
    const module = device.createShaderModule({ label: 'impostor bake', code: impostorBakeWgsl });
    let pipeline: GPURenderPipeline;
    try {
      pipeline = await device.createRenderPipelineAsync({
        label: 'impostor bake',
        layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
        vertex: {
          module,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: TREE_VERTEX_STRIDE_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
                { shaderLocation: 2, offset: 24, format: 'float32x2' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: 'rgba8unorm-srgb' }, { format: 'rgba8unorm' }],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'back',
          frontFace: 'ccw',
        },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
    } catch (err) {
      uniformBuffer.destroy();
      throw err;
    }
    // Purely pass-local depth (`depthLoadOp: 'clear'`, `depthStoreOp: 'discard'`):
    // mark TRANSIENT_ATTACHMENT when supported (#4798) so TBDR GPUs skip the 1 MiB VRAM allocation.
    const depthTex = device.createTexture({
      label: 'impostor bake depth',
      size: [IMPOSTOR_ATLAS_WIDTH, IMPOSTOR_ATLAS_HEIGHT, 1],
      format: 'depth32float',
      usage: transientAttachmentUsage(device),
    });
    return new ImpostorAtlas(
      device,
      capacity,
      maxLayers,
      pipeline,
      bindGroup,
      uniformBuffer,
      depthTex,
    );
  }

  get generation(): number {
    return this.#generation;
  }

  get capacity(): number {
    return this.#capacity;
  }

  get maxLayers(): number {
    return this.#maxLayers;
  }

  get albedoView(): GPUTextureView {
    return this.#albedoView;
  }

  get normalDepthView(): GPUTextureView {
    return this.#normalDepthView;
  }

  get byteLength(): number {
    const perLayer = IMPOSTOR_ATLAS_WIDTH * IMPOSTOR_ATLAS_HEIGHT * 4;
    return this.#capacity * perLayer * 2 + perLayer;
  }

  /** Clears bake readiness on ring change without reallocating array layers. */
  reset(): void {
    this.queue.reset();
  }

  /**
   * Renders up to `maxViews` queued impostor tiles into their variant array layers.
   * Calls `onVariantReady(slot)` whenever a variant finishes its 16th and final view.
   */
  /** Destroys replaced atlas textures recorded as copy sources on earlier command encoders. */
  retireSubmitted(currentEncoder: GPUCommandEncoder): void {
    const retired = this.#retiredTextures;
    if (retired.length === 0) return;
    let keep = 0;
    for (let i = 0; i < retired.length; i++) {
      const entry = retired[i] as { encoder: GPUCommandEncoder; texture: GPUTexture };
      if (entry.encoder === currentEncoder) {
        retired[keep++] = entry;
      } else {
        entry.texture.destroy();
      }
    }
    retired.length = keep;
  }

  encodePending(
    encoder: GPUCommandEncoder,
    vertexBuffer: GPUBuffer,
    indexBuffer: GPUBuffer,
    getSlot: (slot: number) => TreeVariantAllocation | undefined,
    maxViews: number,
    onVariantReady: (slot: number) => void,
  ): number {
    this.retireSubmitted(encoder);
    const tasks = this.queue.take(
      Math.min(maxViews, IMPOSTOR_VIEWS_PER_VARIANT),
      this.#taskScratch,
    );
    if (tasks.length === 0) return 0;

    // Grow texture arrays if any queued variant exceeds the current layer count.
    let highestSlot = 0;
    for (let i = 0; i < tasks.length; i++) {
      const s = (tasks[i] as BakeTask).variantSlot;
      if (s > highestSlot) highestSlot = s;
    }
    if (highestSlot >= this.#capacity) {
      this.#grow(encoder, highestSlot + 1);
    }

    // Write all view uniform blocks for this frame before encoding render passes.
    const u = this.#uniformData;
    const strideF32 = BAKE_UNIFORM_STRIDE_BYTES / 4;
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i] as BakeTask;
      const alloc = getSlot(task.variantSlot);
      if (!alloc?.ready) continue;
      const { azimuthRad, elevationRad } = impostorViewAngles(task.azimuthIdx, task.elevationIdx);
      const { viewDir, right, up } = impostorOrthoBasis(azimuthRad, elevationRad);
      const { centerZ, halfExtent } = impostorBoundingSphere(alloc.heightM, alloc.radiusM);
      const o = i * strideF32;
      u[o] = right[0];
      u[o + 1] = right[1];
      u[o + 2] = right[2];
      u[o + 3] = centerZ;
      u[o + 4] = up[0];
      u[o + 5] = up[1];
      u[o + 6] = up[2];
      u[o + 7] = halfExtent;
      u[o + 8] = viewDir[0];
      u[o + 9] = viewDir[1];
      u[o + 10] = viewDir[2];
      u[o + 11] = alloc.species;
      u[o + 12] = alloc.heightM;
      u[o + 13] = alloc.radiusM;
      u[o + 14] = 0;
      u[o + 15] = 0;
    }
    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      u.buffer,
      u.byteOffset,
      tasks.length * BAKE_UNIFORM_STRIDE_BYTES,
    );

    // Batch contiguous tasks targeting the same variant layer into one render pass.
    let i = 0;
    let baked = 0;
    while (i < tasks.length) {
      const first = tasks[i] as BakeTask;
      const layer = first.variantSlot;
      let end = i + 1;
      while (end < tasks.length && (tasks[end] as BakeTask).variantSlot === layer) {
        end++;
      }
      const alloc = getSlot(layer);
      const aView = this.#albedoLayerViews[layer];
      const nView = this.#normalDepthLayerViews[layer];
      if (!alloc?.ready || !aView || !nView || layer >= this.#capacity) {
        this.queue.unmarkReady(layer);
        i = end;
        continue;
      }

      const loadOp: GPULoadOp = first.isFirstViewOfVariant ? 'clear' : 'load';
      this.#colorAtt0.view = aView;
      this.#colorAtt0.loadOp = loadOp;
      this.#colorAtt1.view = nView;
      this.#colorAtt1.loadOp = loadOp;
      const pass = encoder.beginRenderPass(this.#passDesc);
      try {
        pass.setPipeline(this.#pipeline);
        pass.setVertexBuffer(0, vertexBuffer);
        pass.setIndexBuffer(indexBuffer, 'uint32');

        // Use LOD 0 when present so impostors capture crisp full-crown silhouettes.
        const useLod0 = alloc.lod0IndexCount > 0;
        const firstIndex = useLod0 ? alloc.lod0FirstIndex : alloc.lod1FirstIndex;
        const indexCount = useLod0 ? alloc.lod0IndexCount : alloc.lod1IndexCount;

        for (let j = i; j < end; j++) {
          const task = tasks[j] as BakeTask;
          const rect = impostorTilePixelRect(task.azimuthIdx, task.elevationIdx);
          pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
          pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
          this.#dynOffset[0] = j * BAKE_UNIFORM_STRIDE_BYTES;
          pass.setBindGroup(0, this.#bindGroup, this.#dynOffset);
          if (indexCount > 0) {
            pass.drawIndexed(indexCount, 1, firstIndex, alloc.baseVertex, 0);
          }
          baked++;
          if (task.isLastViewOfVariant) onVariantReady(layer);
        }
      } finally {
        pass.end();
        const none = undefined as unknown as GPUTextureView;
        this.#colorAtt0.view = none;
        this.#colorAtt1.view = none;
      }
      i = end;
    }
    return baked;
  }

  destroy(): void {
    this.queue.reset();
    for (let i = 0; i < this.#retiredTextures.length; i++) {
      this.#retiredTextures[i]?.texture.destroy();
    }
    this.#retiredTextures.length = 0;
    this.#albedoTex.destroy();
    this.#normalDepthTex.destroy();
    this.#depthTex.destroy();
    this.#uniformBuffer.destroy();
    const none = undefined as unknown as GPUTextureView;
    this.#colorAtt0.view = none;
    this.#colorAtt1.view = none;
  }

  #grow(encoder: GPUCommandEncoder, minLayers: number): void {
    let nextCap = this.#capacity;
    while (nextCap < minLayers && nextCap < this.#maxLayers) nextCap *= 2;
    nextCap = Math.min(nextCap, this.#maxLayers);
    if (nextCap <= this.#capacity) return;

    const created = this.#createLayerTextures(nextCap);
    const size: GPUExtent3DStrict = [IMPOSTOR_ATLAS_WIDTH, IMPOSTOR_ATLAS_HEIGHT, this.#capacity];
    encoder.copyTextureToTexture(
      { texture: this.#albedoTex },
      { texture: created.albedoTex },
      size,
    );
    encoder.copyTextureToTexture(
      { texture: this.#normalDepthTex },
      { texture: created.normalDepthTex },
      size,
    );
    this.#retiredTextures.push(
      { encoder, texture: this.#albedoTex },
      { encoder, texture: this.#normalDepthTex },
    );
    this.#albedoTex = created.albedoTex;
    this.#normalDepthTex = created.normalDepthTex;
    this.#albedoView = created.albedoView;
    this.#normalDepthView = created.normalDepthView;
    this.#albedoLayerViews = created.albedoLayerViews;
    this.#normalDepthLayerViews = created.normalDepthLayerViews;
    this.#capacity = nextCap;
    this.#generation++;
  }

  #createLayerTextures(layers: number) {
    const texRenderAttachment =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;
    const texBinding =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
    const texCopySrc = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
    const texCopyDst = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
    const usage = texRenderAttachment | texBinding | texCopySrc | texCopyDst;
    const albedoTex = this.#device.createTexture({
      label: `trees impostor albedo (${layers})`,
      size: [IMPOSTOR_ATLAS_WIDTH, IMPOSTOR_ATLAS_HEIGHT, layers],
      format: 'rgba8unorm-srgb',
      usage,
    });
    const normalDepthTex = this.#device.createTexture({
      label: `trees impostor normal-depth (${layers})`,
      size: [IMPOSTOR_ATLAS_WIDTH, IMPOSTOR_ATLAS_HEIGHT, layers],
      format: 'rgba8unorm',
      usage,
    });
    const albedoLayerViews: GPUTextureView[] = new Array(layers);
    const normalDepthLayerViews: GPUTextureView[] = new Array(layers);
    for (let l = 0; l < layers; l++) {
      albedoLayerViews[l] = albedoTex.createView({
        dimension: '2d',
        baseArrayLayer: l,
        arrayLayerCount: 1,
      });
      normalDepthLayerViews[l] = normalDepthTex.createView({
        dimension: '2d',
        baseArrayLayer: l,
        arrayLayerCount: 1,
      });
    }
    return {
      albedoTex,
      normalDepthTex,
      albedoView: albedoTex.createView({ dimension: '2d-array' }),
      normalDepthView: normalDepthTex.createView({ dimension: '2d-array' }),
      albedoLayerViews,
      normalDepthLayerViews,
    };
  }
}
