// Additive living-artefact sky macro-signals pass (`?flags=sky-living-artefact-signals`, #180).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 266
// (`SKY_DELIGHTERS_PASS_ORDER + 1`) cleanly on both M1 (`SkyPass`) and M1.5 (`HifiSkyPass`),
// using hardware early-Z (`depthCompare: 'equal'`, `depthReadOnly: true`) so opaque terrain,
// trees, and groundcover skip shading. Fast-skips `pristine` rings (`draw(0)` / 0.00 ms) and draws
// tight frustum-culled instanced quads with clamped scissor rects when signals are in view.
import {
  type Condition,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { writeSkyCameraUniforms } from '../sky/geometry.ts';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  projectConeNdcBounds,
} from '../sky-delighters/bounds.ts';
import { SKY_DELIGHTERS_PASS_ORDER } from '../sky-delighters/pass.ts';
import { createSignalPools, evaluateSignalsInto, MAX_SIGNAL_QUADS } from './schedule.ts';
import signalsBodyWgsl from './signals.wgsl?raw';

/** Feature flag gating this pass (`?flags=sky-living-artefact-signals`). */
export const flag = 'sky-living-artefact-signals';

/** Runs immediately after `SkyDelightersPass` (265) and before `scene-copy` (270). */
export const SKY_LIVING_ARTEFACT_PASS_ORDER = SKY_DELIGHTERS_PASS_ORDER + 1;

/** Hue-preserving HDR ceiling enforced in `signals.wgsl` (`clampSignalHdr`). */
export const SKY_LIVING_ARTEFACT_HDR_CAP = 6.0;

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const SIG_F32_ALIASES = 'alias sigf16 = f32;\nalias sigvec3 = vec3<f32>;';
const SIG_F16_ALIASES = 'enable f16;\nalias sigf16 = f16;\nalias sigvec3 = vec3<f16>;';

/** Composes WGSL for `SkyLivingArtefactPass`, enabling `shader-f16` bounded color scaling when supported. */
export function composeSkyLivingArtefactWgsl(useF16: boolean): string {
  const aliases = useF16 ? SIG_F16_ALIASES : SIG_F32_ALIASES;
  return `${aliases}\n${FRAME_UNIFORMS_WGSL}\n${signalsBodyWgsl}`;
}

/** Full composed `f32` WGSL source for the living-artefact sky signals pass. */
export const SKY_LIVING_ARTEFACT_SHADER_WGSL = composeSkyLivingArtefactWgsl(false);

/** Full composed `shader-f16` WGSL source for hardware `shader-f16` devices. */
export const SKY_LIVING_ARTEFACT_SHADER_F16_WGSL = composeSkyLivingArtefactWgsl(true);

const HEADER_VEC4S = 2;
const QUAD_VEC4S = 5;
const QUAD_FLOATS = QUAD_VEC4S * 4; // 20
const UNIFORM_VEC4S = HEADER_VEC4S + MAX_SIGNAL_QUADS * QUAD_VEC4S; // 82
const UNIFORM_FLOATS = UNIFORM_VEC4S * 4; // 328
const UNIFORM_BYTES = UNIFORM_FLOATS * 4; // 1312

const QUAD_KIND_THRUSTER = 0;
const QUAD_KIND_VENT = 1;
const QUAD_KIND_BEACON = 2;
const QUAD_KIND_FAULT = 3;
const SIGNAL_FULL_KIND_MASK = 15;

const SIGNAL_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

const SIGNAL_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

const SIGNAL_PRIMITIVE: GPUPrimitiveState = { topology: 'triangle-list' };

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

export interface SkyLivingArtefactDebugOverride {
  /** Override ring condition for deterministic unit/browser tests & workbenches. */
  readonly condition?: Condition;
}

export interface SkyLivingArtefactPassOptions {
  /** Freezes all temporal signal modulation (`motionTimeS = 0`) for WCAG reduced-motion parity. */
  readonly reducedMotion?: boolean;
}

export class SkyLivingArtefactPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sky-living-artefact';
  readonly order = SKY_LIVING_ARTEFACT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #override: SkyLivingArtefactDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;
  #reducedMotion: boolean;

  // 16-slot pipeline specialization cache keyed by 4-bit active signal kind mask (bit 0..3).
  // Slot 15 holds the full unspecialized fallback pipeline compiled in `init()`.
  readonly #specPipes = new Array<GPURenderPipeline | null>(16).fill(null);
  readonly #specPending = new Array<boolean>(16).fill(false);
  readonly #specPromises = new Set<Promise<void>>();
  #destroyWaiter: { promise: Promise<void>; resolve: () => void } | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #frustum = createCameraFrustumBasis();
  readonly #pools = createSignalPools();
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sky-living-artefact',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** Last frame's encoded draw count (`0` on pristine rings, off-frustum, or invalid state). */
  lastDrawCalls = 0;

  constructor(options: SkyLivingArtefactPassOptions = {}) {
    this.#reducedMotion = Boolean(options.reducedMotion);
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when temporal signal modulation is frozen (`motionTimeS = 0`) for WCAG reduced-motion. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Sets WCAG reduced-motion freeze state. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  /** Number of in-flight async specialized `SIG_KIND_MASK` pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#specPromises.size;
  }

  /** Awaits any in-flight async specialized pipeline compilations (cancels cleanly on `destroy()`). */
  async waitForPendingPipelines(): Promise<void> {
    if (this.#destroyed || this.#specPromises.size === 0) return;
    if (!this.#destroyWaiter) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      this.#destroyWaiter = { promise, resolve };
    }
    const cancel = this.#destroyWaiter.promise;
    while (!this.#destroyed && this.#specPromises.size > 0) {
      await Promise.race([Promise.allSettled(Array.from(this.#specPromises)), cancel]);
    }
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: SkyLivingArtefactDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    const useF16 = Boolean(device.features?.has?.('shader-f16'));

    let buffer: GPUBuffer | null = null;
    try {
      const module = device.createShaderModule({
        label: 'sky-living-artefact',
        code: composeSkyLivingArtefactWgsl(useF16),
      });
      const layout = device.createBindGroupLayout({
        label: 'sky-living-artefact',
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
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const desc = this.#buildPipelineDesc(module, pipelineLayout, SIGNAL_FULL_KIND_MASK);
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      buffer = device.createBuffer({
        label: 'sky-living-artefact-uniforms',
        size: UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#shaderModule = module;
      this.#layout = layout;
      this.#pipelineLayout = pipelineLayout;
      this.#pipeline = pipeline;
      this.#specPipes[SIGNAL_FULL_KIND_MASK] = pipeline;
      this.#specPending[SIGNAL_FULL_KIND_MASK] = false;
      this.#paramsBuffer = buffer;
      this.#usingF16 = useF16;
    } catch (err) {
      safeDestroy(buffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  #buildPipelineDesc(
    module: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    kindMask: number,
  ): GPURenderPipelineDescriptor {
    return {
      label:
        kindMask === SIGNAL_FULL_KIND_MASK
          ? 'sky-living-artefact'
          : `sky-living-artefact-spec-${kindMask}`,
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment:
        kindMask === SIGNAL_FULL_KIND_MASK
          ? {
              module,
              entryPoint: 'fs',
              targets: SIGNAL_COLOR_TARGETS,
            }
          : {
              module,
              entryPoint: 'fs',
              constants: { SIG_KIND_MASK: kindMask },
              targets: SIGNAL_COLOR_TARGETS,
            },
      primitive: SIGNAL_PRIMITIVE,
      depthStencil: SIGNAL_DEPTH_STENCIL,
    };
  }

  #requestSpecPipeline(kindMask: number): void {
    if (kindMask <= 0 || kindMask >= SIGNAL_FULL_KIND_MASK) return;
    if (this.#destroyed || this.#specPipes[kindMask] || this.#specPending[kindMask]) return;
    const device = this.#device;
    const module = this.#shaderModule;
    const pipelineLayout = this.#pipelineLayout;
    if (!device || !module || !pipelineLayout) return;

    const token = this.#initToken;
    this.#specPending[kindMask] = true;
    const desc = this.#buildPipelineDesc(module, pipelineLayout, kindMask);

    if (typeof device.createRenderPipelineAsync === 'function') {
      let pending: Promise<GPURenderPipeline> | undefined;
      try {
        pending = device.createRenderPipelineAsync(desc);
      } catch {
        this.#specPending[kindMask] = false;
        return;
      }
      if (pending && typeof pending.then === 'function') {
        const tracked = pending
          .then(
            (specialized) => {
              if (this.#destroyed || this.#initToken !== token) return;
              this.#specPipes[kindMask] = specialized;
              this.#specPending[kindMask] = false;
            },
            () => {
              if (this.#destroyed || this.#initToken !== token) return;
              // Allow future retry if async specialization rejects transiently; keep using fallback.
              this.#specPending[kindMask] = false;
            },
          )
          .finally(() => {
            this.#specPromises.delete(tracked);
          });
        this.#specPromises.add(tracked);
        return;
      }
    }

    try {
      const specialized = device.createRenderPipeline(desc);
      if (!this.#destroyed && this.#initToken === token) {
        this.#specPipes[kindMask] = specialized;
      }
    } catch {
      // Keep using the unspecialized fallback pipeline if specialized compile fails.
    } finally {
      if (!this.#destroyed && this.#initToken === token) {
        this.#specPending[kindMask] = false;
      }
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  #packQuad(
    quadIndex: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    angRad: number,
    axisX: number,
    axisY: number,
    axisZ: number,
    auxB: number,
    r: number,
    g: number,
    b: number,
    auxC: number,
    kind: number,
    coneRad: number,
  ): boolean {
    if (quadIndex >= MAX_SIGNAL_QUADS) return false;
    const d = this.#uniforms;
    const qOff = 8 + quadIndex * QUAD_FLOATS;
    if (!projectConeNdcBounds(this.#frustum, dirX, dirY, dirZ, coneRad, d, qOff)) {
      return false;
    }
    d[qOff + 4] = dirX;
    d[qOff + 5] = dirY;
    d[qOff + 6] = dirZ;
    d[qOff + 7] = angRad;
    d[qOff + 8] = axisX;
    d[qOff + 9] = axisY;
    d[qOff + 10] = axisZ;
    d[qOff + 11] = auxB;
    d[qOff + 12] = r;
    d[qOff + 13] = g;
    d[qOff + 14] = b;
    d[qOff + 15] = auxC;
    d[qOff + 16] = kind;
    d[qOff + 17] = 0;
    d[qOff + 18] = 0;
    d[qOff + 19] = 0;
    return true;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    if (!ctx?.view) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    const timeS = ctx.timeS ?? ctx.view.timeS;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !Number.isFinite(timeS) ||
      !(ctx.width >= 1) ||
      !Number.isFinite(ctx.width) ||
      !(ctx.height >= 1) ||
      !Number.isFinite(ctx.height) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch) ||
      !Number.isFinite(ctx.view.fovRad)
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const rawW =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalWidth) &&
      hifiCtx.targets.internalWidth >= 1
        ? hifiCtx.targets.internalWidth
        : ctx.width;
    const rawH =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalHeight) &&
      hifiCtx.targets.internalHeight >= 1
        ? hifiCtx.targets.internalHeight
        : ctx.height;
    const fbW = Math.floor(rawW);
    const fbH = Math.floor(rawH);
    if (fbW <= 0 || fbH <= 0) return;

    const motionTimeS = this.#reducedMotion ? 0 : timeS;
    const activeTotal = evaluateSignalsInto(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      motionTimeS,
      this.#pools,
      this.#cylinderSources,
      this.#override?.condition,
    );
    if (activeTotal === 0) return;

    writeSkyCameraUniforms(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      motionTimeS,
      0,
      this.#skyCamScratch,
      0,
    );
    for (let i = 0; i < 7; i++) {
      if (!Number.isFinite(this.#skyCamScratch[i])) return;
    }
    if (
      !fillCameraFrustumBasis(
        ctx.view.yaw,
        ctx.view.pitch,
        ctx.view.fovRad,
        fbW,
        fbH,
        this.#frustum,
      )
    ) {
      return;
    }

    const pools = this.#pools;
    let quadCount = 0;
    let kindMask = 0;

    for (let i = 0; i < pools.thrusterCount && quadCount < MAX_SIGNAL_QUADS; i++) {
      const s = pools.thrusters[i];
      if (
        !s?.active ||
        !Number.isFinite(s.r) ||
        !Number.isFinite(s.g) ||
        !Number.isFinite(s.b) ||
        !(Math.max(s.r, s.g, s.b) > 0.001)
      ) {
        continue;
      }
      const maxAng = Math.min(s.angularRadiusRad * 3.2 + 0.015, 0.45);
      if (
        this.#packQuad(
          quadCount,
          s.dirX,
          s.dirY,
          s.dirZ,
          s.angularRadiusRad,
          s.axisX,
          s.axisY,
          s.axisZ,
          Math.cos(maxAng),
          s.r,
          s.g,
          s.b,
          0,
          QUAD_KIND_THRUSTER,
          maxAng + 0.01,
        )
      ) {
        quadCount++;
        kindMask |= 1 << QUAD_KIND_THRUSTER;
      }
    }

    for (let i = 0; i < pools.ventCount && quadCount < MAX_SIGNAL_QUADS; i++) {
      const v = pools.vents[i];
      if (
        !v?.active ||
        !Number.isFinite(v.r) ||
        !Number.isFinite(v.g) ||
        !Number.isFinite(v.b) ||
        !(Math.max(v.r, v.g, v.b) > 0.001)
      ) {
        continue;
      }
      const maxAng = Math.min(v.angularRadiusRad * 3.0 + 0.025, 0.55);
      if (
        this.#packQuad(
          quadCount,
          v.dirX,
          v.dirY,
          v.dirZ,
          v.angularRadiusRad,
          v.axisX,
          v.axisY,
          v.axisZ,
          v.spreadRad,
          v.r,
          v.g,
          v.b,
          Math.cos(maxAng),
          QUAD_KIND_VENT,
          maxAng + 0.015,
        )
      ) {
        quadCount++;
        kindMask |= 1 << QUAD_KIND_VENT;
      }
    }

    for (let i = 0; i < pools.beaconCount && quadCount < MAX_SIGNAL_QUADS; i++) {
      const b = pools.beacons[i];
      if (
        !b?.active ||
        !Number.isFinite(b.r) ||
        !Number.isFinite(b.g) ||
        !Number.isFinite(b.b) ||
        !(Math.max(b.r, b.g, b.b) > 0.001)
      ) {
        continue;
      }
      const maxAng = Math.min(b.angularRadiusRad * 2.8 + 0.015, 0.4);
      if (
        this.#packQuad(
          quadCount,
          b.dirX,
          b.dirY,
          b.dirZ,
          b.angularRadiusRad,
          b.axisX,
          b.axisY,
          b.axisZ,
          Math.cos(maxAng),
          b.r,
          b.g,
          b.b,
          0,
          QUAD_KIND_BEACON,
          maxAng + 0.01,
        )
      ) {
        quadCount++;
        kindMask |= 1 << QUAD_KIND_BEACON;
      }
    }

    for (let i = 0; i < pools.faultCount && quadCount < MAX_SIGNAL_QUADS; i++) {
      const f = pools.faults[i];
      if (
        !f?.active ||
        !Number.isFinite(f.r) ||
        !Number.isFinite(f.g) ||
        !Number.isFinite(f.b) ||
        !(Math.max(f.r, f.g, f.b) > 0.001)
      ) {
        continue;
      }
      const maxAng = Math.min(f.angularRadiusRad * 2.8 + 0.02, 0.45);
      if (
        this.#packQuad(
          quadCount,
          f.dirX,
          f.dirY,
          f.dirZ,
          f.angularRadiusRad,
          f.axisX,
          f.axisY,
          f.axisZ,
          Math.cos(maxAng),
          f.r,
          f.g,
          f.b,
          0,
          QUAD_KIND_FAULT,
          maxAng + 0.01,
        )
      ) {
        quadCount++;
        kindMask |= 1 << QUAD_KIND_FAULT;
      }
    }

    if (quadCount === 0) return;

    const d = this.#uniforms;
    let minNdcX = 1;
    let minNdcY = 1;
    let maxNdcX = -1;
    let maxNdcY = -1;
    for (let i = 0; i < quadCount; i++) {
      const qOff = 8 + i * QUAD_FLOATS;
      const x0 = d[qOff] ?? -1;
      const y0 = d[qOff + 1] ?? -1;
      const x1 = d[qOff + 2] ?? 1;
      const y1 = d[qOff + 3] ?? 1;
      if (x0 < minNdcX) minNdcX = x0;
      if (y0 < minNdcY) minNdcY = y0;
      if (x1 > maxNdcX) maxNdcX = x1;
      if (y1 > maxNdcY) maxNdcY = y1;
    }

    const x0 = Math.max(0, Math.floor((minNdcX * 0.5 + 0.5) * fbW));
    const x1 = Math.min(fbW, Math.ceil((maxNdcX * 0.5 + 0.5) * fbW));
    const y0 = Math.max(0, Math.floor((0.5 - maxNdcY * 0.5) * fbH));
    const y1 = Math.min(fbH, Math.ceil((0.5 - minNdcY * 0.5) * fbH));
    const scX = x0;
    const scY = y0;
    const scW = x1 - x0;
    const scH = y1 - y0;
    if (scW <= 0 || scH <= 0) return;

    // vec4 0: cam (camSNorm, eh, rc, cCyl)
    d[0] = this.#skyCamScratch[0] ?? 0;
    d[1] = this.#skyCamScratch[1] ?? 0;
    d[2] = this.#skyCamScratch[2] ?? 1;
    d[3] = this.#skyCamScratch[3] ?? 0;
    // vec4 1: band (halfWOverR, rOverHalfW, u0Norm, quadCount)
    d[4] = this.#skyCamScratch[4] ?? 0;
    d[5] = this.#skyCamScratch[5] ?? 0;
    d[6] = this.#skyCamScratch[6] ?? 0;
    d[7] = quadCount;

    const uploadBytes = (HEADER_VEC4S + quadCount * QUAD_VEC4S) * 16;
    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, uploadBytes);

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      if (!this.#layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'sky-living-artefact',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const shared = hifiCtx.sharedColorPass;
    const useShared = Boolean(shared?.hasDepth);
    let pass: GPURenderPassEncoder | undefined;
    let scissorApplied = false;
    try {
      if (useShared && shared) {
        pass = shared.encoder;
      } else {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(pass, fbW, fbH, ctx.width, ctx.height);
      const clipScissor = (scW < fbW || scH < fbH) && typeof pass.setScissorRect === 'function';
      if (clipScissor) {
        pass.setScissorRect(scX, scY, scW, scH);
        scissorApplied = true;
      }
      let activePipeline = this.#specPipes[kindMask] ?? null;
      if (!activePipeline) {
        this.#requestSpecPipeline(kindMask);
        activePipeline = this.#specPipes[kindMask] ?? pipeline;
      }
      pass.setPipeline(activePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, quadCount);
      this.lastDrawCalls = 1;
    } finally {
      if (useShared) {
        if (scissorApplied && pass) pass.setScissorRect(0, 0, fbW, fbH);
      } else {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    const paramsBuffer = this.#paramsBuffer;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#shaderModule = null;
    this.#layout = null;
    this.#pipelineLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#specPromises.clear();
    const waiter = this.#destroyWaiter;
    this.#destroyWaiter = null;
    waiter?.resolve();
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#device = null;
    safeDestroy(paramsBuffer);
  }
}

/** Named factory for `SkyLivingArtefactPass` supporting optional WCAG reduced-motion config. */
export function createSkyLivingArtefactPass(
  options?: SkyLivingArtefactPassOptions,
): SkyLivingArtefactPass {
  return new SkyLivingArtefactPass(options);
}

const create: RenderPassFactory = () => createSkyLivingArtefactPass();
export default create;
