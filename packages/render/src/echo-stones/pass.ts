// Auto-discovered WebGPU pass for Resonance Echo-Stones (`?flags=echo-stones`, Refs #193).
// Coalesces directly into `sharedColorPass` when writable depth is available (`!prepassRan`),
// or falls back to a single depth+color load/store pass with zero per-frame heap allocations
// and zero-draw fast skip when inactive or no stones are in range.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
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
import echoStonesBodyWgsl from './echo-stones.wgsl?raw';
import {
  buildEchoStoneMesh,
  createEchoStonePackScratch,
  ECHO_STONE_DRAW_DISTANCE_M,
  ECHO_STONE_FADE_START_M,
  ECHO_STONE_INSTANCE_BYTES,
  ECHO_STONE_INSTANCE_FLOATS,
  ECHO_STONE_VERTEX_BYTES,
  ECHO_STONES_FLAG,
  ECHO_STONES_HDR_CAP,
  ECHO_STONES_PASS_ORDER,
  type EchoStoneRenderItem,
  MAX_VISIBLE_ECHO_STONES,
  packVisibleEchoStonesInto,
} from './types.ts';

/** Feature flag gating Resonance Echo-Stones (`?flags=echo-stones`). */
export const flag = ECHO_STONES_FLAG;
export { ECHO_STONES_HDR_CAP };

const ES_F32_ALIASES =
  'alias es_f = f32;\nalias es_v2 = vec2<f32>;\nalias es_v3 = vec3<f32>;\nalias es_v4 = vec4<f32>;';
const ES_F16_ALIASES =
  'enable f16;\nalias es_f = f16;\nalias es_v2 = vec2<f16>;\nalias es_v3 = vec3<f16>;\nalias es_v4 = vec4<f16>;';

/** Composes `EchoStonesPass` WGSL with optional hardware `shader-f16` fragment ALU. */
export function buildEchoStonesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? ES_F16_ALIASES : ES_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1),
    ambientSampleWgsl(2),
    echoStonesBodyWgsl,
  );
}

/** Composed `f32` WGSL source verified by static WGSL lint & tests. */
export const ECHO_STONES_SHADER_WGSL = buildEchoStonesShaderWgsl(false);

/** Composed `shader-f16` WGSL source exported for hardware inspection & testing. */
export const ECHO_STONES_SHADER_F16_WGSL = buildEchoStonesShaderWgsl(true);

const ECHO_PARAMS_BYTES = 32;
const ECHO_TIME_WRAP_S = 3600;

// Numeric WebGPU spec bitflags so headless / Node callers without WebGPU globals run cleanly.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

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

export interface EchoStonesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
}

export class EchoStonesPass implements RenderPass {
  readonly name = 'echo-stones';
  readonly order = ECHO_STONES_PASS_ORDER;

  readonly stats: EchoStonesPassStats = {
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
  #module: GPUShaderModule | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  // Specialized pipeline slots: monolith index = (ambientSample ? 0 : 2) | (reducedMotion ? 1 : 0).
  readonly #monolithPipelines: [
    GPURenderPipeline | null,
    GPURenderPipeline | null,
    GPURenderPipeline | null,
    GPURenderPipeline | null,
  ] = [null, null, null, null];
  readonly #monolithPending: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  readonly #ringPipelines: [GPURenderPipeline | null, GPURenderPipeline | null] = [null, null];
  readonly #ringPending: [boolean, boolean] = [false, false];
  #pendingSpecCount = 0;
  #pendingWaiters: Array<() => void> = [];
  #usingF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #items: readonly EchoStoneRenderItem[] = [];
  #reducedMotion = false;
  #drawDistanceM = ECHO_STONE_DRAW_DISTANCE_M;

  readonly #scratch = createEchoStonePackScratch(MAX_VISIBLE_ECHO_STONES);
  readonly #instanceWords = new Uint32Array(
    this.#scratch.instanceData.buffer,
    this.#scratch.instanceData.byteOffset,
    this.#scratch.instanceData.length,
  );
  readonly #uploadedInstanceWords = new Uint32Array(
    MAX_VISIBLE_ECHO_STONES * ECHO_STONE_INSTANCE_FLOATS,
  );
  #uploadedInstanceWordCount = -1;
  readonly #paramsData = new Float32Array(8);
  readonly #paramsWords = new Uint32Array(
    this.#paramsData.buffer,
    this.#paramsData.byteOffset,
    this.#paramsData.length,
  );
  readonly #uploadedParamsWords = new Uint32Array(8);
  #uploadedParamsValid = false;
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
    label: 'echo-stones',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecCount;
  }

  /** Resolves once all in-flight specialized pipelines finish (or on destroy/re-init). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingSpecCount <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.#pendingWaiters.push(resolve);
    });
  }

  /** Replaces the active Echo-Stone list for the current ring cleanly. */
  setEchoStones(items: readonly EchoStoneRenderItem[] | null): void {
    this.#items = Array.isArray(items) ? items : [];
  }

  /** Returns the currently active Echo-Stone list. */
  getEchoStones(): readonly EchoStoneRenderItem[] {
    return this.#items;
  }

  /** Enables or disables `prefers-reduced-motion` static pulse freezing. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides maximum draw distance (metres, clamped >= 40 m). */
  setDrawDistance(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(40, Math.min(400, distM));
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;

      const layout = device.createBindGroupLayout({
        label: 'echo-stones',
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
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipeLayout = device.createPipelineLayout({
        label: 'echo-stones',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const makePipe = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));

      const compileMain = async (useF16: boolean) => {
        const nextMod = device.createShaderModule({
          label: useF16 ? 'echo-stones-f16' : 'echo-stones',
          code: useF16 ? ECHO_STONES_SHADER_F16_WGSL : ECHO_STONES_SHADER_WGSL,
        });
        const [nextMono, nextRing] = await Promise.all([
          makePipe(this.#monolithDesc(nextMod, pipeLayout, true, false)),
          makePipe(this.#ringDesc(nextMod, pipeLayout, false)),
        ]);
        return { mod: nextMod, monolithPipeline: nextMono, ringPipeline: nextRing };
      };

      let usingF16 = wantsF16;
      let compiled: Awaited<ReturnType<typeof compileMain>>;
      try {
        compiled = await compileMain(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) {
          throw err;
        }
        usingF16 = false;
        compiled = await compileMain(false);
      }
      const { mod, monolithPipeline, ringPipeline } = compiled;

      if (this.#initToken !== token || this.#destroyed) {
        safeRelease(shadows);
        safeRelease(ambient);
        return;
      }

      const mesh = buildEchoStoneMesh();
      const vBytes = Math.ceil(mesh.vertices.byteLength / 4) * 4;
      const iBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;

      vertexBuffer = device.createBuffer({
        label: 'echo-stones-vertices',
        size: vBytes,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(
        vertexBuffer,
        0,
        mesh.vertices.buffer,
        mesh.vertices.byteOffset,
        mesh.vertices.byteLength,
      );

      indexBuffer = device.createBuffer({
        label: 'echo-stones-indices',
        size: iBytes,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(
        indexBuffer,
        0,
        mesh.indices.buffer,
        mesh.indices.byteOffset,
        mesh.indices.byteLength,
      );

      instanceBuffer = device.createBuffer({
        label: 'echo-stones-instances',
        size: MAX_VISIBLE_ECHO_STONES * ECHO_STONE_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'echo-stones-params',
        size: ECHO_PARAMS_BYTES,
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
      this.#module = mod;
      this.#pipeLayout = pipeLayout;
      this.#monolithPipelines[0] = monolithPipeline;
      this.#ringPipelines[0] = ringPipeline;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#indexCount = mesh.indexCount;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#usingF16 = usingF16;
      this.#uploadedInstanceWordCount = -1;
      this.#uploadedParamsValid = false;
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

  #monolithDesc(
    module: GPUShaderModule,
    layout: GPUPipelineLayout,
    ambientSample: boolean,
    reducedMotion: boolean,
  ): GPURenderPipelineDescriptor {
    const rmConst = reducedMotion ? 1 : 0;
    const ambConst = ambientSample ? 1 : 0;
    return {
      label: `echo-stones-monolith-${ambConst}-${rmConst}`,
      layout,
      vertex: {
        module,
        entryPoint: 'vsMonolith',
        constants: { ECHO_REDUCED_MOTION: rmConst },
        buffers: [
          {
            arrayStride: ECHO_STONE_VERTEX_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsMonolith',
        constants: { ECHO_AMBIENT_SAMPLE: ambConst },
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
  }

  #ringDesc(
    module: GPUShaderModule,
    layout: GPUPipelineLayout,
    reducedMotion: boolean,
  ): GPURenderPipelineDescriptor {
    const rmConst = reducedMotion ? 1 : 0;
    return {
      label: `echo-stones-pulse-ring-${rmConst}`,
      layout,
      vertex: {
        module,
        entryPoint: 'vsPulseRing',
        constants: { ECHO_REDUCED_MOTION: rmConst },
      },
      fragment: {
        module,
        entryPoint: 'fsPulseRing',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: {
        topology: 'triangle-strip',
        cullMode: 'none',
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater',
      },
    };
  }

  #resolveSpecializedPipeline(
    slot: number,
    cache: Array<GPURenderPipeline | null>,
    pending: boolean[],
    makeDesc: (mod: GPUShaderModule, layout: GPUPipelineLayout) => GPURenderPipelineDescriptor,
  ): GPURenderPipeline | null {
    const cached = cache[slot];
    if (cached) return cached;
    const device = this.#device;
    const mod = this.#module;
    const layout = this.#pipeLayout;
    if (device && mod && layout && !pending[slot]) {
      pending[slot] = true;
      const token = this.#initToken;
      const desc = makeDesc(mod, layout);
      if (typeof device.createRenderPipelineAsync === 'function') {
        this.#pendingSpecCount++;
        void device
          .createRenderPipelineAsync(desc)
          .then((pipe) => {
            if (this.#initToken === token && !this.#destroyed) {
              cache[slot] = pipe;
            }
          })
          .catch(() => {
            // Retain base fallback pipeline safely if async specialization fails.
          })
          .finally(() => {
            if (this.#initToken === token) {
              pending[slot] = false;
              this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
              if (this.#pendingSpecCount === 0) {
                this.#flushPendingWaiters();
              }
            }
          });
      } else {
        cache[slot] = device.createRenderPipeline(desc);
        pending[slot] = false;
        return cache[slot];
      }
    }
    return cache[0] ?? null;
  }

  #selectMonolithPipeline(
    ambientSample: boolean,
    reducedMotion: boolean,
  ): GPURenderPipeline | null {
    const slot = (ambientSample ? 0 : 2) | (reducedMotion ? 1 : 0);
    return this.#resolveSpecializedPipeline(
      slot,
      this.#monolithPipelines,
      this.#monolithPending,
      (m, l) => this.#monolithDesc(m, l, ambientSample, reducedMotion),
    );
  }

  #selectRingPipeline(reducedMotion: boolean): GPURenderPipeline | null {
    const slot = reducedMotion ? 1 : 0;
    return this.#resolveSpecializedPipeline(slot, this.#ringPipelines, this.#ringPending, (m, l) =>
      this.#ringDesc(m, l, reducedMotion),
    );
  }

  #ensureBindGroup(
    device: GPUDevice,
    layout: GPUBindGroupLayout,
    frameUniforms: GPUBuffer,
  ): GPUBindGroup | null {
    if (!this.#paramsBuffer || !this.#instanceBuffer) return null;
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = device.createBindGroup({
      label: 'echo-stones',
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

    const baseMonoPipe = this.#monolithPipelines[0];
    const baseRingPipe = this.#ringPipelines[0];
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !baseMonoPipe ||
      !baseRingPipe ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      this.#items.length === 0 ||
      this.#indexCount <= 0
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

    const hifi = ctx as HifiFrameContext;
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

    const visible = packVisibleEchoStonesInto(
      this.#items,
      this.#camPos,
      ring.circumferenceM,
      this.#scratch.instanceData,
      this.#scratch.selIdx,
      this.#scratch.selDistSq,
      this.#drawDistanceM,
      MAX_VISIBLE_ECHO_STONES,
      ring,
    );
    if (visible <= 0) return;

    const bg = this.#ensureBindGroup(this.#device, this.#layout, ctx.frameUniforms);
    if (!bg) return;

    const monoPipe =
      this.#selectMonolithPipeline(ctx.quality !== 'low', this.#reducedMotion) ?? baseMonoPipe;
    const ringPipe = this.#selectRingPipeline(this.#reducedMotion) ?? baseRingPipe;

    const wordCount = visible * ECHO_STONE_INSTANCE_FLOATS;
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

    const fadeStart = Math.min(ECHO_STONE_FADE_START_M, this.#drawDistanceM * 0.85);
    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const safeTimeS = this.#reducedMotion ? 0 : floorMod(rawTimeS, ECHO_TIME_WRAP_S);
    const motionScale = this.#reducedMotion ? 0 : 1;

    this.#paramsData[0] = this.#drawDistanceM;
    this.#paramsData[1] = fadeStart;
    this.#paramsData[2] = safeTimeS;
    this.#paramsData[3] = motionScale;
    this.#paramsData[4] = visible;
    this.#paramsData[5] = 0;
    this.#paramsData[6] = 0;
    this.#paramsData[7] = 0;

    let paramsDirty = !this.#uploadedParamsValid;
    if (!paramsDirty) {
      for (let i = 0; i < 8; i++) {
        if (this.#paramsWords[i] !== this.#uploadedParamsWords[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      this.#uploadedParamsWords.set(this.#paramsWords);
      this.#uploadedParamsValid = true;
      uploadedBytes += ECHO_PARAMS_BYTES;
    }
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

      pass.setBindGroup(0, bg);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);

      pass.setPipeline(monoPipe);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');
      pass.drawIndexed(this.#indexCount, visible, 0, 0, 0);

      pass.setPipeline(ringPipe);
      pass.draw(4, visible, 0, 0);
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
    this.stats.lastDrawCalls = 2;
  }

  #flushPendingWaiters(): void {
    const waiters = this.#pendingWaiters;
    if (waiters.length === 0) return;
    this.#pendingWaiters = [];
    for (let i = 0; i < waiters.length; i++) {
      waiters[i]?.();
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#pendingSpecCount = 0;
    this.#flushPendingWaiters();
    this.#usingF16 = false;
    this.#uploadedInstanceWordCount = -1;
    this.#uploadedParamsValid = false;
    this.stats.lastUploadedBytes = 0;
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
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#indexCount = 0;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#module = null;
    this.#pipeLayout = null;
    this.#monolithPipelines.fill(null);
    this.#monolithPending.fill(false);
    this.#ringPipelines.fill(null);
    this.#ringPending.fill(false);
    this.#layout = null;
    this.#device = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createEchoStonesPass(): EchoStonesPass {
  return new EchoStonesPass();
}

const factory: RenderPassFactory = () => new EchoStonesPass();
export default factory;
