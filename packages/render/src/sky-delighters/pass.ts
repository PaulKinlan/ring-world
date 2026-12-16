// Additive night-sky & eclipse spectacles pass (`?flags=sky-delighters`, #192 PR 1).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 265
// right after `SkyPass` (260) and before `scene-copy` (270) / `atmosphere` (300), using hardware
// early-Z (`depthCompare: 'equal'`, `depthReadOnly: true`) so opaque terrain/trees/groundcover
// skip fragment shading completely. Draws tight frustum-projected instanced quads (`draw(6, n)`)
// only for visible delighters (`0` draw calls when none overlap the viewport or in bright day).
import {
  absS,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, dayFractionAt } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { writeSkyCameraUniforms } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { createCameraFrustumBasis, fillCameraFrustumBasis } from './bounds.ts';
import { packDelighterHeaderAndScissor, packDelighterQuads } from './pass-pack.ts';
import {
  BUFFER_USAGE_COPY_DST,
  BUFFER_USAGE_UNIFORM,
  buildSkyDelightersShaderWgsl,
  COLOR_TARGETS,
  createDelighterBindGroupLayout,
  DEPTH_STENCIL_STATE,
  flag,
  HEADER_VEC4S,
  hasValidDelighterEncodeInputs,
  QUAD_KIND_SISTER,
  QUAD_KIND_STORM,
  QUAD_VEC4S,
  resolveDelighterSpecSlot,
  SKY_DELIGHTERS_HDR_CAP,
  SKY_DELIGHTERS_PASS_ORDER,
  SKY_DELIGHTERS_SHADER_F16_WGSL,
  SKY_DELIGHTERS_SHADER_WGSL,
  type SkyDelightersDebugOverride,
  type SkyDelightersPassOptions,
  SPEC_SLOT_COUNT,
  UNIFORM_BYTES,
  UNIFORM_FLOATS,
} from './pass-shared.ts';
import {
  computeNightGain,
  computeSisterRings,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  eclipseEdgeSignFromDayFraction,
  evaluateArchStormsInto,
  evaluateCoronaInto,
  evaluateMeteorsInto,
  type SisterRingSpec,
} from './schedule.ts';

export {
  buildSkyDelightersShaderWgsl,
  flag,
  SKY_DELIGHTERS_HDR_CAP,
  SKY_DELIGHTERS_PASS_ORDER,
  SKY_DELIGHTERS_SHADER_F16_WGSL,
  SKY_DELIGHTERS_SHADER_WGSL,
  type SkyDelightersDebugOverride,
  type SkyDelightersPassOptions,
};

export class SkyDelightersPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sky-delighters';
  readonly order = SKY_DELIGHTERS_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #sisters: readonly SisterRingSpec[] = [];
  #override: SkyDelightersDebugOverride | null = null;
  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #reducedMotion = false;

  // Pre-allocated lazy pipeline specialization cache and per-kind segment slices (zero per-frame allocations).
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array(SPEC_SLOT_COUNT).fill(null);
  readonly #specPending: boolean[] = new Array(SPEC_SLOT_COUNT).fill(false);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  readonly #segFirst = new Int32Array(4);
  readonly #segCount = new Int32Array(4);
  readonly #scissor = new Int32Array(4);

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #meteorRectTmp = new Float32Array(4);
  readonly #frustum = createCameraFrustumBasis();
  readonly #lightSample = createLightSample();
  readonly #meteors = createMeteorPool();
  readonly #storms = createArchStormPool();
  readonly #corona = createCoronaParams();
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
    label: 'sky-delighters',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** Last frame's encoded draw count (`0` when fast-path skipped in bright daylight). */
  lastDrawCalls = 0;

  constructor(options: SkyDelightersPassOptions = {}) {
    this.#reducedMotion = options.reducedMotion === true;
  }

  /** Whether the active GPU shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight async specialized pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Whether animated meteors, arch storms, and sky precession are frozen (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables exact 0-byte `prefers-reduced-motion` freeze. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = enabled === true;
  }

  /** Waits for any in-flight specialized pipeline compilations to settle cleanly. */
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

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: SkyDelightersDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const useF16 = Boolean(device.features?.has?.('shader-f16'));
      const module = device.createShaderModule({
        label: useF16 ? 'sky-delighters-f16' : 'sky-delighters',
        code: useF16 ? SKY_DELIGHTERS_SHADER_F16_WGSL : SKY_DELIGHTERS_SHADER_WGSL,
      });
      const layout = createDelighterBindGroupLayout(device);
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const desc: GPURenderPipelineDescriptor = {
        label: 'sky-delighters',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: COLOR_TARGETS,
        },
        primitive: { topology: 'triangle-list' },
        depthStencil: DEPTH_STENCIL_STATE,
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'sky-delighters-uniforms',
        size: UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#usingF16 = useF16;
      this.#module = module;
      this.#pipelineLayout = pipelineLayout;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device cleanup error.
      }
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') {
      this.#ring = null;
      this.#sisters = [];
      return;
    }
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);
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
      !hasValidDelighterEncodeInputs(ring, timeS, ctx)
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

    const camAbsS = absS(ctx.view);
    const halfW = 0.5 * ring.widthM;
    const camUClamped = Math.min(halfW, Math.max(-halfW, ctx.view.u));
    const motionTimeS = this.#reducedMotion ? 0 : timeS;
    const sample = this.#lightSample;
    frameLightAtInto(ring, camAbsS, camUClamped, motionTimeS, sample, this.#cylinderSources);
    const ov = this.#override;
    if (typeof ov?.sunVisible === 'number' && Number.isFinite(ov.sunVisible)) {
      sample.sunVisible = ov.sunVisible;
    }

    const rawNightGain =
      ov?.nightGain !== undefined ? ov.nightGain : computeNightGain(sample.skyLight);
    const nightGain = Number.isFinite(rawNightGain) ? Math.min(1, Math.max(0, rawNightGain)) : 0;
    const eclipseEdgeSign =
      typeof ov?.eclipseEdgeSign === 'number' &&
      Number.isFinite(ov.eclipseEdgeSign) &&
      ov.eclipseEdgeSign !== 0
        ? ov.eclipseEdgeSign < 0
          ? -1
          : 1
        : eclipseEdgeSignFromDayFraction(dayFractionAt(ring, camAbsS, motionTimeS));
    const coronaStrength = evaluateCoronaInto(ring, sample, this.#corona, eclipseEdgeSign);
    if (nightGain <= 0.001 && coronaStrength <= 0.001) return;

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
    const inertialAngle = this.#skyCamScratch[15] ?? 0;
    if (!Number.isFinite(inertialAngle)) return;
    const activeMeteors = this.#reducedMotion
      ? 0
      : evaluateMeteorsInto(ring.seed, motionTimeS, nightGain, this.#meteors);
    const activeStorms = this.#reducedMotion
      ? 0
      : evaluateArchStormsInto(
          ring,
          ctx.view.ts0,
          ctx.view.s,
          motionTimeS,
          nightGain,
          this.#storms,
        );

    if (
      (nightGain <= 0.001 || this.#sisters.length === 0) &&
      coronaStrength <= 0.001 &&
      activeMeteors === 0 &&
      activeStorms === 0
    ) {
      return;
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

    const d = this.#uniforms;
    const quadCount = packDelighterQuads(
      d,
      this.#frustum,
      this.#sisters,
      this.#meteors,
      this.#storms,
      this.#corona,
      this.#meteorRectTmp,
      inertialAngle,
      nightGain,
      activeMeteors,
      activeStorms,
      coronaStrength,
      this.#segFirst,
      this.#segCount,
    );
    if (quadCount === 0) return;

    if (
      !packDelighterHeaderAndScissor(d, this.#skyCamScratch, quadCount, fbW, fbH, this.#scissor)
    ) {
      return;
    }
    const scX = this.#scissor[0] ?? 0;
    const scY = this.#scissor[1] ?? 0;
    const scW = this.#scissor[2] ?? 0;
    const scH = this.#scissor[3] ?? 0;

    const shared = hifiCtx.sharedColorPass;
    const sharedEncoder = shared?.encoder ?? null;
    const ownPass = !shared?.hasDepth;
    if (!this.#layout || !ctx.frameUniforms) return;
    if (ownPass) {
      if (
        !ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function'
      ) {
        return;
      }
    } else if (!sharedEncoder) {
      return;
    }

    const uploadBytes = (HEADER_VEC4S + quadCount * QUAD_VEC4S) * 16;
    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, uploadBytes);

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      this.#bindGroup = device.createBindGroup({
        label: 'sky-delighters',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let pass: GPURenderPassEncoder | null = null;
    let scissorApplied = false;
    try {
      if (ownPass) {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      } else {
        pass = sharedEncoder;
      }
      if (!pass) return;
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      const clipScissor = (scW < fbW || scH < fbH) && typeof pass.setScissorRect === 'function';
      if (clipScissor) {
        pass.setScissorRect(scX, scY, scW, scH);
        scissorApplied = true;
      }
      const archInside = (this.#skyCamScratch[3] ?? 0) >= 0;
      pass.setBindGroup(0, this.#bindGroup);
      let boundPipe: GPURenderPipeline | null = null;
      let runPipe: GPURenderPipeline | null = null;
      let runFirst = 0;
      let runCount = 0;
      let draws = 0;
      for (let i = 0; i < 4; i++) {
        const c = this.#segCount[i] ?? 0;
        if (c <= 0) continue;
        const f = this.#segFirst[i] ?? 0;
        const p = this.#resolveSpecPipeline(device, pipeline, i, archInside);
        if (p === runPipe && runFirst + runCount === f) {
          runCount += c;
        } else {
          if (runPipe !== null && runCount > 0) {
            if (runPipe !== boundPipe) {
              pass.setPipeline(runPipe);
              boundPipe = runPipe;
            }
            pass.draw(6, runCount, 0, runFirst);
            draws++;
          }
          runPipe = p;
          runFirst = f;
          runCount = c;
        }
      }
      if (runPipe !== null && runCount > 0) {
        if (runPipe !== boundPipe) {
          pass.setPipeline(runPipe);
        }
        pass.draw(6, runCount, 0, runFirst);
        draws++;
      }
      this.lastDrawCalls = draws;
    } finally {
      if (ownPass) {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      } else if (scissorApplied && pass) {
        pass.setScissorRect(0, 0, fbW, fbH);
      }
    }
  }

  #resolveSpecPipeline(
    device: GPUDevice,
    fallback: GPURenderPipeline,
    kind: number,
    archInside: boolean,
  ): GPURenderPipeline {
    const slot = resolveDelighterSpecSlot(kind, archInside);
    const cached = this.#specPipes[slot];
    if (cached) return cached;

    const module = this.#module;
    const layout = this.#pipelineLayout;
    if (
      !this.#specPending[slot] &&
      module &&
      layout &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      this.#specPending[slot] = true;
      const token = this.#initToken;
      const useArchInside = kind === QUAD_KIND_SISTER || kind === QUAD_KIND_STORM;
      const fragConstants: Record<string, number> = useArchInside
        ? { SD_KIND: kind, SD_ARCH_INSIDE: archInside ? 1 : 0 }
        : { SD_KIND: kind };
      const specPromise: Promise<void> = device
        .createRenderPipelineAsync({
          label: `sky-delighters-kind-${kind}`,
          layout,
          vertex: { module, entryPoint: 'vs', constants: { SD_KIND: kind } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: fragConstants,
            targets: COLOR_TARGETS,
          },
          primitive: { topology: 'triangle-list' },
          depthStencil: DEPTH_STENCIL_STATE,
        })
        .then(
          (compiled) => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initToken !== token || this.#destroyed || this.#device !== device) {
              return;
            }
            this.#specPipes[slot] = compiled;
            this.#specPending[slot] = false;
          },
          () => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initToken === token) {
              this.#specPending[slot] = false;
            }
          },
        );
      this.#pendingSpecPromises.add(specPromise);
    }
    return fallback;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#usingF16 = false;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#sisters = [];
    this.#device = null;
  }
}

export function createSkyDelightersPass(options?: SkyDelightersPassOptions): SkyDelightersPass {
  return new SkyDelightersPass(options);
}

const create: RenderPassFactory = () => createSkyDelightersPass();
export default create;
