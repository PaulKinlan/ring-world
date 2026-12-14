// Auto-discovered WebGPU pass for M4 Physical Artifacts (`?flags=physical-artifacts`,
// unused order 252 = PASS_ORDER.groundcover + 12, Refs #194).
// Coalesces directly into `ctx.sharedColorPass` when writable depth is available (`!prepassRan`),
// or falls back to a standalone depth+color load/store pass with 5-arg `applySharedColorViewport`,
// dual `shader-f16` + `f32` fallback, O'Neill Option B glass-strip exclusion, zero per-frame
// allocations, zero raw `performance.now()` in `encode()`, and exact 0-byte `reducedMotion` freeze.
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
import artifactsBodyWgsl from './artifacts.wgsl?raw';
import {
  ARTIFACT_DRAW_DISTANCE_M,
  ARTIFACT_FADE_START_M,
  ARTIFACT_INSTANCE_BYTES,
  ARTIFACT_INSTANCE_FLOATS,
  ARTIFACT_VERTEX_BYTES,
  ARTIFACTS_HDR_CAP,
  ARTIFACTS_PASS_ORDER,
  type ArtifactLodSlice,
  type ArtifactRenderItem,
  buildArtifactLodBuffers,
  createArtifactPackResult,
  createArtifactPackScratch,
  MAX_VISIBLE_ARTIFACTS,
  PHYSICAL_ARTIFACTS_FLAG,
  packVisibleArtifactsInto,
} from './types.ts';

// Numeric WebGPU bitflags so pure Node tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_VERTEX = 0x20;
const BUFFER_USAGE_INDEX = 0x10;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;
const BUFFER_USAGE_COPY_DST = 0x8;

/** Feature flag gating M4 Physical Artifacts (`?flags=physical-artifacts`). */
export const flag = PHYSICAL_ARTIFACTS_FLAG;
export { ARTIFACTS_HDR_CAP, ARTIFACTS_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias af_f = f32;\nalias af_v3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias af_f = f16;\nalias af_v3 = vec3<f16>;';

/** Builds the composed Physical Artifacts WGSL source (`useF16 = true` enables `shader-f16`). */
export function buildArtifactsShaderWgsl(useF16: boolean): string {
  return composeWgsl(
    useF16 ? F16_ALIAS_WGSL : F32_ALIAS_WGSL,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1),
    ambientSampleWgsl(2),
    artifactsBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `ArtifactsPass`. */
export const ARTIFACTS_SHADER_WGSL = buildArtifactsShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `ArtifactsPass`. */
export const ARTIFACTS_SHADER_F16_WGSL = buildArtifactsShaderWgsl(true);

const ARTIFACT_PARAMS_BYTES = 32;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

function safeRelease(resource: { release(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.release();
  } catch {
    // Ignore secondary shared-resource teardown errors.
  }
}

export interface ArtifactsPassStats {
  lastVisibleCount: number;
  lastFilteredOptionBCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
}

export interface ArtifactsPassOptions {
  readonly reducedMotion?: boolean;
  readonly drawDistanceM?: number;
}

export class ArtifactsPass implements RenderPass {
  readonly name = 'artifacts';
  readonly order = ARTIFACTS_PASS_ORDER;

  readonly stats: ArtifactsPassStats = {
    lastVisibleCount: 0,
    lastFilteredOptionBCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #usingF16 = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #lowSlice: ArtifactLodSlice = { indexOffset: 0, indexCount: 0 };
  #highSlice: ArtifactLodSlice = { indexOffset: 0, indexCount: 0 };
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #items: readonly ArtifactRenderItem[] = [];
  #reducedMotion: boolean;
  #drawDistanceM: number;

  #pendingPipelineCount = 0;
  readonly #pipelineWaiters = new Set<() => void>();

  readonly #scratch = createArtifactPackScratch(MAX_VISIBLE_ARTIFACTS);
  readonly #packResult = createArtifactPackResult();
  readonly #paramsData = new Float32Array(8);
  readonly #lastUploadedParams = new Float32Array(8);
  #hasUploadedParams = false;
  readonly #lastUploadedInstances = new Float32Array(
    MAX_VISIBLE_ARTIFACTS * ARTIFACT_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;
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
    label: 'artifacts',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts: ArtifactsPassOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#drawDistanceM =
      typeof opts.drawDistanceM === 'number' && Number.isFinite(opts.drawDistanceM)
        ? Math.max(40, Math.min(500, opts.drawDistanceM))
        : ARTIFACT_DRAW_DISTANCE_M;
  }

  /** Whether the active GPU shader module compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Whether `prefers-reduced-motion` freeze is currently enabled. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Number of async pipeline compilations currently in flight. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingPipelineCount;
  }

  /** Resolves once all in-flight async pipeline compilations finish (or pass is destroyed). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingPipelineCount === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#pipelineWaiters.add(resolve);
    });
  }

  #notifyPipelineWaiters(): void {
    if (this.#pendingPipelineCount !== 0 && !this.#destroyed) return;
    for (const resolve of this.#pipelineWaiters) resolve();
    this.#pipelineWaiters.clear();
  }

  /** Replaces the active physical artifacts list cleanly. */
  setArtifacts(items: readonly ArtifactRenderItem[] | null): void {
    this.#items = Array.isArray(items) ? items : [];
  }

  /** Returns the currently active physical artifacts list. */
  getArtifacts(): readonly ArtifactRenderItem[] {
    return this.#items;
  }

  /** Updates the active `RingSpec` (e.g. on world swap). */
  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  /** Enables or disables `prefers-reduced-motion` exact 0-byte animation freeze. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  /** Overrides maximum draw distance (metres, clamped to `[40, 500]`). */
  setDrawDistance(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(40, Math.min(500, distM));
    }
  }

  async init(device: GPUDevice, ring?: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (ring) this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    this.#pendingPipelineCount++;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
      const module = device.createShaderModule({
        label: hasF16 ? 'artifacts-f16' : 'artifacts-f32',
        code: hasF16 ? ARTIFACTS_SHADER_F16_WGSL : ARTIFACTS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'artifacts',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);

      const pipeLayout = device.createPipelineLayout({
        label: 'artifacts',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const desc: GPURenderPipelineDescriptor = {
        label: hasF16 ? 'artifacts-pipe-f16' : 'artifacts-pipe-f32',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsArtifact',
          buffers: [
            {
              arrayStride: ARTIFACT_VERTEX_BYTES,
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsArtifact',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
              },
            },
          ],
        },
        primitive: {
          topology: 'triangle-list',
          frontFace: 'cw',
          cullMode: 'back',
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      const mesh = buildArtifactLodBuffers();
      vertexBuffer = device.createBuffer({
        label: 'artifacts-vertices',
        size: mesh.vertices.byteLength,
        usage: BUFFER_USAGE_VERTEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(
        vertexBuffer,
        0,
        mesh.vertices.buffer,
        mesh.vertices.byteOffset,
        mesh.vertices.byteLength,
      );

      const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
      indexBuffer = device.createBuffer({
        label: 'artifacts-indices',
        size: idxBytes,
        usage: BUFFER_USAGE_INDEX | BUFFER_USAGE_COPY_DST,
      });
      const paddedIndices =
        idxBytes === mesh.indices.byteLength ? mesh.indices : new Uint16Array(idxBytes / 2);
      if (paddedIndices !== mesh.indices) paddedIndices.set(mesh.indices);
      device.queue.writeBuffer(
        indexBuffer,
        0,
        paddedIndices.buffer,
        paddedIndices.byteOffset,
        paddedIndices.byteLength,
      );

      instanceBuffer = device.createBuffer({
        label: 'artifacts-instances',
        size: MAX_VISIBLE_ARTIFACTS * ARTIFACT_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'artifacts-params',
        size: ARTIFACT_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#usingF16 = hasF16;
      this.lastUsedF16 = hasF16;
      this.#hasUploadedParams = false;
      this.#lastUploadedInstanceCount = -1;
      this.lastUploadedBytes = 0;
      this.stats.lastUploadedBytes = 0;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#lowSlice = mesh.low;
      this.#highSlice = mesh.high;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#shadows = shadows;
      this.#ambient = ambient;

      vertexBuffer = null;
      indexBuffer = null;
      instanceBuffer = null;
      paramsBuffer = null;
      shadows = null;
      ambient = null;
    } finally {
      this.#pendingPipelineCount = Math.max(0, this.#pendingPipelineCount - 1);
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      safeDestroy(instanceBuffer);
      safeDestroy(paramsBuffer);
      safeRelease(shadows);
      safeRelease(ambient);
      this.#notifyPipelineWaiters();
    }
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#layout || !this.#paramsBuffer || !this.#instanceBuffer) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'artifacts',
      layout: this.#layout,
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
    this.stats.lastFilteredOptionBCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.lastUploadedBytes = 0;

    const slice = ctx.quality === 'high' ? this.#highSlice : this.#lowSlice;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      slice.indexCount <= 0 ||
      this.#items.length === 0
    ) {
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring || !ctx.view || !ctx.frameUniforms) return;

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packVisibleArtifactsInto(
      this.#items,
      this.#camPos,
      ring.circumferenceM,
      this.#scratch,
      this.#drawDistanceM,
      ring,
      this.#packResult,
    );
    this.stats.lastFilteredOptionBCount = this.#packResult.filteredOptionBCount;
    if (visible <= 0) return;

    const bg = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bg) return;

    const hifi = ctx as HifiFrameContext;
    const shared =
      !hifi.prepassRan &&
      hifi.sharedColorPass?.hasDepth &&
      hifi.sharedColorPass.hasReadOnlyDepth !== true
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

    let uploadedBytes = 0;
    const instFloats = visible * ARTIFACT_INSTANCE_FLOATS;
    let instChanged = visible !== this.#lastUploadedInstanceCount;
    if (!instChanged) {
      for (let i = 0; i < instFloats; i++) {
        if (this.#scratch.instanceData[i] !== this.#lastUploadedInstances[i]) {
          instChanged = true;
          break;
        }
      }
    }
    if (instChanged) {
      const instBytes = instFloats * 4;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instanceData.buffer,
        this.#scratch.instanceData.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instFloats; i++) {
        this.#lastUploadedInstances[i] = this.#scratch.instanceData[i] as number;
      }
      this.#lastUploadedInstanceCount = visible;
      uploadedBytes += instBytes;
    }

    const fadeStart = Math.min(ARTIFACT_FADE_START_M, this.#drawDistanceM * 0.85);
    const safeTimeS = this.#reducedMotion ? 0 : Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const motionScale = this.#reducedMotion ? 0 : 1;

    this.#paramsData[0] = this.#drawDistanceM;
    this.#paramsData[1] = fadeStart;
    this.#paramsData[2] = safeTimeS;
    this.#paramsData[3] = motionScale;
    this.#paramsData[4] = visible;
    this.#paramsData[5] = 0;
    this.#paramsData[6] = 0;
    this.#paramsData[7] = 0;
    let paramsChanged = !this.#hasUploadedParams;
    if (!paramsChanged) {
      for (let i = 0; i < 8; i++) {
        if (this.#paramsData[i] !== this.#lastUploadedParams[i]) {
          paramsChanged = true;
          break;
        }
      }
    }
    if (paramsChanged) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      for (let i = 0; i < 8; i++) {
        this.#lastUploadedParams[i] = this.#paramsData[i] as number;
      }
      this.#hasUploadedParams = true;
      uploadedBytes += ARTIFACT_PARAMS_BYTES;
    }
    this.lastUploadedBytes = uploadedBytes;
    this.stats.lastUploadedBytes = uploadedBytes;

    this.#shadows.flush();

    let pass: GPURenderPassEncoder | null = null;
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

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, bg);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');
      pass.drawIndexed(slice.indexCount, visible, slice.indexOffset, 0, 0);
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
    this.stats.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    safeDestroy(this.#vertexBuffer);
    safeDestroy(this.#indexBuffer);
    safeDestroy(this.#instanceBuffer);
    safeDestroy(this.#paramsBuffer);
    safeRelease(this.#shadows);
    safeRelease(this.#ambient);

    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#lowSlice = { indexOffset: 0, indexCount: 0 };
    this.#highSlice = { indexOffset: 0, indexCount: 0 };
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
    this.stats.lastVisibleCount = 0;
    this.stats.lastFilteredOptionBCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.#notifyPipelineWaiters();
  }
}

export function createArtifactsPass(opts?: ArtifactsPassOptions): ArtifactsPass {
  return new ArtifactsPass(opts);
}

const artifactsPassFactory: RenderPassFactory = () => createArtifactsPass();
export default artifactsPassFactory;
