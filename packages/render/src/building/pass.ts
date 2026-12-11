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
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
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
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  BUILDING_VERTEX_BYTES,
  type BuildingMeshRange,
  type BuildingPassStats,
  type BuildingPreviewMode,
  type BuildingRenderBatch,
  type BuildingStateSnapshotLike,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

export {
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  type BuildingPreviewMode,
};

/** Feature flag gating modular building structures (`?flags=building`). */
export const flag = BUILDING_FLAG;

const BLDG_F32_ALIASES = [
  'alias b_f = f32;',
  'alias b_v2 = vec2<f32>;',
  'alias b_v3 = vec3<f32>;',
  'alias b_v4 = vec4<f32>;',
].join('\n');
const BLDG_F16_ALIASES = [
  'enable f16;',
  'alias b_f = f16;',
  'alias b_v2 = vec2<f16>;',
  'alias b_v3 = vec3<f16>;',
  'alias b_v4 = vec4<f16>;',
].join('\n');

/** Builds `BuildingPass` WGSL source with optional `shader-f16` color-ALU precision. */
export function buildBuildingShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? BLDG_F16_ALIASES : BLDG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1, useF16),
    ambientSampleWgsl(2),
    buildingBodyWgsl,
  );
}

export const BUILDING_SHADER_WGSL = buildBuildingShaderWgsl(false);
export const BUILDING_SHADER_F16_WGSL = buildBuildingShaderWgsl(true);

/** Hue-preserving linear HDR radiance ceiling for sunlit masonry/alloy specular & hearth beacons. */
export const BUILDING_HDR_CAP = 3.2;

export interface BuildingPassOptions {
  /** Freezes hearth beacon warmth breathing for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Optional initial draw distance override (metres, clamped to `[60, 800]`). */
  readonly drawDistanceM?: number;
}

const BUILDING_PARAMS_BYTES = 16;
const SPEC_SLOT_COUNT = 64;
// WGSL defaults: hasAmbient=1, hasWeathering=2, hasBeacon=4, hasPitch=8, uniformScale=0, largeRing=0.
const DEFAULT_SPEC_KEY = 15;

// Numeric WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function safeRelease(resource: { release(): void } | null | undefined): void {
  try {
    resource?.release();
  } catch {
    // Ignore teardown errors on already-released shared GPU resources.
  }
}

const VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
  {
    arrayStride: BUILDING_VERTEX_BYTES,
    stepMode: 'vertex',
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x4' },
      { shaderLocation: 1, offset: 16, format: 'float32x4' },
    ],
  },
];

const COLOR_TARGETS: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];

const GHOST_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'cw',
  cullMode: 'back',
};

const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: true,
  depthCompare: 'greater',
};

// `greater-equal` keeps ghosts visible when aimed directly at an already-placed identical part.
const GHOST_DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'greater-equal',
};

export class BuildingPass implements RenderPass {
  readonly name = 'building';
  readonly order = BUILDING_PASS_ORDER;

  readonly stats: BuildingPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  #specPipes: Array<GPURenderPipeline | null> = new Array<GPURenderPipeline | null>(
    SPEC_SLOT_COUNT,
  ).fill(null);
  #specPending = new Uint8Array(SPEC_SLOT_COUNT);
  #ghostPipeline: GPURenderPipeline | null = null;
  #ghostLargeRing = false;
  #ghostPending = false;
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #supportsAsyncPipeline = false;
  #usingF16 = false;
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

  constructor(opts: BuildingPassOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    if (opts.drawDistanceM !== undefined) {
      this.setDrawDistance(opts.drawDistanceM);
    }
  }

  readonly #scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);
  readonly #instanceWords = new Uint32Array(
    this.#scratch.instanceData.buffer,
    this.#scratch.instanceData.byteOffset,
    this.#scratch.instanceData.length,
  );
  readonly #uploadedInstanceWords = new Uint32Array(
    MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_FLOATS,
  );
  #uploadedInstanceWordCount = -1;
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

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDrawDistance(distM: number): void {
    if (!Number.isFinite(distM)) return;
    this.#drawDistanceM = Math.max(60, Math.min(800, distM));
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight asynchronous specialized building pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Waits for any in-flight specialized building pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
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
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });

      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const pipeLayout = device.createPipelineLayout({
        label: 'building',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });
      const compileMainPipeline = async (
        useF16: boolean,
      ): Promise<{ mod: GPUShaderModule; pipeline: GPURenderPipeline }> => {
        const nextMod = device.createShaderModule({
          label: useF16 ? 'building.f16' : 'building',
          code: useF16 ? BUILDING_SHADER_F16_WGSL : BUILDING_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'building',
          layout: pipeLayout,
          vertex: {
            module: nextMod,
            entryPoint: 'vsBuilding',
            buffers: VERTEX_BUFFERS,
          },
          fragment: {
            module: nextMod,
            entryPoint: 'fsBuilding',
            targets: COLOR_TARGETS,
          },
          primitive: PRIMITIVE_STATE,
          depthStencil: DEPTH_STENCIL_STATE,
        };
        const nextPipeline =
          typeof device.createRenderPipelineAsync === 'function'
            ? await device.createRenderPipelineAsync(pipelineDesc)
            : device.createRenderPipeline(pipelineDesc);
        return { mod: nextMod, pipeline: nextPipeline };
      };
      let usingF16 = wantsF16;
      let compiled: { mod: GPUShaderModule; pipeline: GPURenderPipeline };
      try {
        compiled = await compileMainPipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) {
          throw err;
        }
        usingF16 = false;
        compiled = await compileMainPipeline(false);
      }
      const { mod, pipeline } = compiled;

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
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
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
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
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
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'building-params',
        size: BUILDING_PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(vertexBuffer);
        safeDestroy(indexBuffer);
        safeDestroy(instanceBuffer);
        safeDestroy(paramsBuffer);
        safeRelease(shadows);
        safeRelease(ambient);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#shaderModule = mod;
      this.#pipeLayout = pipeLayout;
      this.#pipeline = pipeline;
      this.#specPipes.fill(null);
      this.#specPending.fill(0);
      this.#ghostPipeline = null;
      this.#ghostLargeRing = false;
      this.#ghostPending = false;
      this.#specPipes[DEFAULT_SPEC_KEY] = pipeline;
      this.#supportsAsyncPipeline = typeof device.createRenderPipelineAsync === 'function';
      this.#usingF16 = usingF16;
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
      this.#uploadedInstanceWordCount = -1;
      this.stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      safeDestroy(instanceBuffer);
      safeDestroy(paramsBuffer);
      safeRelease(shadows);
      safeRelease(ambient);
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
    this.stats.lastUploadedBytes = 0;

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
      !ctx?.view ||
      !ctx.frameUniforms ||
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    const hifi = ctx as HifiFrameContext;
    // BuildingPass writes depth (depthWriteEnabled: true) and does not run in PrepassPass, so
    // it must not coalesce into TerrainPass's depthReadOnly sharedColorPass when prepassRan is
    // true (WebGPU validation error). Writable non-prepass depth passes still coalesce (#1463).
    const shared =
      !hifi.prepassRan && hifi.sharedColorPass?.hasDepth && hifi.sharedColorPass.encoder
        ? hifi.sharedColorPass
        : undefined;
    if (
      !shared &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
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
      this.#ring,
    );
    if (visible <= 0) return;

    const bg = this.#ensureBindGroup(this.#device, this.#layout, ctx.frameUniforms);
    if (!bg) return;

    const wordCount = visible * BUILDING_INSTANCE_FLOATS;
    let instanceDirty = this.#uploadedInstanceWordCount !== wordCount;
    if (!instanceDirty) {
      for (let i = 0; i < wordCount; i++) {
        if (this.#instanceWords[i] !== this.#uploadedInstanceWords[i]) {
          instanceDirty = true;
          break;
        }
      }
    }
    let uploadedBytes = 0;
    if (instanceDirty) {
      const byteLength = wordCount * 4;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instanceData.buffer,
        this.#scratch.instanceData.byteOffset,
        byteLength,
      );
      this.#uploadedInstanceWords.set(this.#instanceWords.subarray(0, wordCount));
      this.#uploadedInstanceWordCount = wordCount;
      uploadedBytes += byteLength;
    }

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
      uploadedBytes += BUILDING_PARAMS_BYTES;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    this.#shadows.flush();
    let solidVisible = 0;
    let ghostVisible = 0;
    for (let p = 0; p < BUILDING_PART_COUNT; p++) {
      solidVisible += this.#scratch.partCounts[p] ?? 0;
      ghostVisible += this.#scratch.ghostCounts[p] ?? 0;
    }
    const activePipeline =
      solidVisible > 0 ? this.#resolvePipeline(solidVisible, this.#pipeline) : this.#pipeline;
    const ghostPipeline = ghostVisible > 0 ? this.#ensureGhostPipeline() : null;

    let pass: GPURenderPassEncoder | null = null;
    let drawCalls = 0;
    try {
      if (shared) {
        pass = shared.encoder;
        this.stats.lastCoalesced = true;
        applySharedColorViewport(
          pass,
          hifi.targets?.internalWidth,
          hifi.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          hifi.targets?.internalWidth,
          hifi.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      pass.setBindGroup(0, bg);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');

      if (solidVisible > 0) {
        pass.setPipeline(activePipeline);
        for (let p = 0; p < BUILDING_PART_COUNT; p++) {
          const count = this.#scratch.partCounts[p] ?? 0;
          if (count <= 0) continue;
          const offset = this.#scratch.partOffsets[p] ?? 0;
          const range = this.#meshRanges[p];
          if (!range) continue;
          pass.drawIndexed(range.indexCount, count, range.firstIndex, range.baseVertex, offset);
          drawCalls++;
        }
      }

      if (ghostVisible > 0) {
        pass.setPipeline(ghostPipeline ?? this.#pipeline);
        for (let p = 0; p < BUILDING_PART_COUNT; p++) {
          const count = this.#scratch.ghostCounts[p] ?? 0;
          if (count <= 0) continue;
          const offset = this.#scratch.ghostOffsets[p] ?? 0;
          const range = this.#meshRanges[p];
          if (!range) continue;
          pass.drawIndexed(range.indexCount, count, range.firstIndex, range.baseVertex, offset);
          drawCalls++;
        }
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

  #resolvePipeline(visible: number, fallback: GPURenderPipeline): GPURenderPipeline {
    const batch = this.#batch;
    const ambient = this.#ambient;
    const ring = this.#ring;
    if (!batch || !ambient || !ring) return fallback;

    const hasAmbient = ambient.gtaoStrength > 0;
    const hasBeacon = (this.#scratch.partCounts[4] ?? 0) > 0;
    const largeRing = ring.radiusM >= 1e6 && this.#drawDistanceM <= 1000;

    const needsPitchCheck = batch.pitchRad !== undefined;
    const needsScaleCheck =
      batch.scaleX !== undefined || batch.scaleY !== undefined || batch.scaleZ !== undefined;
    const needsWeatherCheck = batch.patina !== undefined || batch.weathering !== undefined;

    let hasPitch = false;
    let uniformScale = true;
    let hasWeathering = !needsWeatherCheck;

    if (needsPitchCheck || needsScaleCheck || needsWeatherCheck) {
      const data = this.#scratch.instanceData;
      for (let i = 0; i < visible; i++) {
        const base = i * BUILDING_INSTANCE_FLOATS;
        if (!hasWeathering && (data[base + 13] ?? 0) > 1e-4) {
          hasWeathering = true;
        }
        if (needsPitchCheck && !hasPitch && Math.abs(data[base + 7] ?? 0) > 1e-6) {
          hasPitch = true;
        }
        if (needsScaleCheck && uniformScale) {
          const sx = data[base + 4] ?? 1;
          const sy = data[base + 5] ?? 1;
          const sz = data[base + 6] ?? 1;
          if (Math.abs(sx - sy) > 1e-5 || Math.abs(sx - sz) > 1e-5) {
            uniformScale = false;
          }
        }
        if (
          hasWeathering &&
          (!needsPitchCheck || hasPitch) &&
          (!needsScaleCheck || !uniformScale)
        ) {
          break;
        }
      }
    }

    const specKey =
      (hasAmbient ? 1 : 0) |
      (hasWeathering ? 2 : 0) |
      (hasBeacon ? 4 : 0) |
      (hasPitch ? 8 : 0) |
      (uniformScale ? 16 : 0) |
      (largeRing ? 32 : 0);

    const cached = this.#specPipes[specKey];
    if (cached) return cached;
    if (this.#supportsAsyncPipeline && this.#specPending[specKey] === 0) {
      this.#warmSpecPipeline(
        specKey,
        hasAmbient,
        hasWeathering,
        hasBeacon,
        hasPitch,
        uniformScale,
        largeRing,
      );
    }
    return fallback;
  }

  #warmSpecPipeline(
    specKey: number,
    hasAmbient: boolean,
    hasWeathering: boolean,
    hasBeacon: boolean,
    hasPitch: boolean,
    uniformScale: boolean,
    largeRing: boolean,
  ): void {
    const device = this.#device;
    const mod = this.#shaderModule;
    const pipeLayout = this.#pipeLayout;
    if (!device || !mod || !pipeLayout || typeof device.createRenderPipelineAsync !== 'function') {
      return;
    }

    this.#specPending[specKey] = 1;
    const token = this.#initToken;
    const desc: GPURenderPipelineDescriptor = {
      label: `building-s${specKey}`,
      layout: pipeLayout,
      vertex: {
        module: mod,
        entryPoint: 'vsBuilding',
        constants: {
          BLDG_HAS_BEACON: hasBeacon ? 1 : 0,
          BLDG_HAS_PITCH: hasPitch ? 1 : 0,
          BLDG_UNIFORM_SCALE: uniformScale ? 1 : 0,
          BLDG_LARGE_RING: largeRing ? 1 : 0,
        },
        buffers: VERTEX_BUFFERS,
      },
      fragment: {
        module: mod,
        entryPoint: 'fsBuilding',
        constants: {
          BLDG_HAS_AMBIENT: hasAmbient ? 1 : 0,
          BLDG_HAS_WEATHERING: hasWeathering ? 1 : 0,
          BLDG_HAS_BEACON: hasBeacon ? 1 : 0,
        },
        targets: COLOR_TARGETS,
      },
      primitive: PRIMITIVE_STATE,
      depthStencil: DEPTH_STENCIL_STATE,
    };

    const specPromise: Promise<void> = device.createRenderPipelineAsync(desc).then(
      (pipe) => {
        this.#pendingSpecPromises.delete(specPromise);
        if (this.#destroyed || this.#initToken !== token) return;
        this.#specPipes[specKey] = pipe;
      },
      () => {
        this.#pendingSpecPromises.delete(specPromise);
        // Ignore background specialization failure; base pipeline remains active.
      },
    );
    this.#pendingSpecPromises.add(specPromise);
  }

  #ensureGhostPipeline(): GPURenderPipeline | null {
    const device = this.#device;
    const mod = this.#shaderModule;
    const pipeLayout = this.#pipeLayout;
    const ring = this.#ring;
    if (!device || !mod || !pipeLayout || !ring || this.#destroyed) return null;
    const largeRing = ring.radiusM >= 1e6 && this.#drawDistanceM <= 1000;
    if (this.#ghostPipeline && this.#ghostLargeRing === largeRing) {
      return this.#ghostPipeline;
    }

    const desc: GPURenderPipelineDescriptor = {
      label: largeRing ? 'building-ghost-lr' : 'building-ghost',
      layout: pipeLayout,
      vertex: {
        module: mod,
        entryPoint: 'vsBuilding',
        constants: {
          BLDG_HAS_BEACON: 0,
          BLDG_HAS_PITCH: 1,
          BLDG_UNIFORM_SCALE: 0,
          BLDG_LARGE_RING: largeRing ? 1 : 0,
        },
        buffers: VERTEX_BUFFERS,
      },
      fragment: {
        module: mod,
        entryPoint: 'fsBuilding',
        constants: {
          BLDG_HAS_AMBIENT: 0,
          BLDG_HAS_WEATHERING: 0,
          BLDG_HAS_BEACON: 0,
        },
        targets: GHOST_COLOR_TARGETS,
      },
      primitive: PRIMITIVE_STATE,
      depthStencil: GHOST_DEPTH_STENCIL_STATE,
    };

    if (typeof device.createRenderPipeline === 'function') {
      try {
        const pipe = device.createRenderPipeline(desc);
        this.#ghostPipeline = pipe;
        this.#ghostLargeRing = largeRing;
        return pipe;
      } catch {
        return null;
      }
    }

    if (!this.#ghostPending && typeof device.createRenderPipelineAsync === 'function') {
      this.#ghostPending = true;
      const token = this.#initToken;
      const p: Promise<void> = device.createRenderPipelineAsync(desc).then(
        (pipe) => {
          this.#pendingSpecPromises.delete(p);
          this.#ghostPending = false;
          if (this.#destroyed || this.#initToken !== token) return;
          this.#ghostPipeline = pipe;
          this.#ghostLargeRing = largeRing;
        },
        () => {
          this.#pendingSpecPromises.delete(p);
          this.#ghostPending = false;
        },
      );
      this.#pendingSpecPromises.add(p);
    }
    return this.#ghostPipeline;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#ghostPipeline = null;
    this.#ghostLargeRing = false;
    this.#ghostPending = false;
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    safeDestroy(this.#vertexBuffer);
    safeDestroy(this.#indexBuffer);
    safeDestroy(this.#instanceBuffer);
    safeDestroy(this.#paramsBuffer);
    safeRelease(this.#shadows);
    safeRelease(this.#ambient);
    this.#paramsData.fill(Number.NaN);
    this.#uploadedInstanceWordCount = -1;
    this.stats.lastUploadedBytes = 0;
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#shaderModule = null;
    this.#pipeLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#supportsAsyncPipeline = false;
    this.#usingF16 = false;
    this.#layout = null;
    this.#device = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createBuildingPass(opts?: BuildingPassOptions): BuildingPass {
  return new BuildingPass(opts);
}

const factory: RenderPassFactory = () => new BuildingPass();

export default factory;
