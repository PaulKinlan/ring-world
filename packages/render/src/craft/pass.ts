// First-person craft framing, boost plumes, Mach shimmer, and skim trails render pass
// (`PASS_ORDER.clouds + 20 = 330`, gated behind `?flags=craft`, docs/tasks/render-craft.md, #331).
// Coalesces directly into `ctx.sharedColorPass` when open without a depth attachment and emits
// 0 draws / 0 GPU work when unmounted (`tier === 'none'`) or unboosted in `'suit'`.
import {
  absS,
  CRAFT_FLAG,
  type CraftTelemetry,
  type CraftTier,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  isCraftTier,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { composeWgsl } from '../wgsl/index.ts';
import craftBodyWgsl from './craft.wgsl?raw';
import {
  CRAFT_PASS_ORDER,
  CRAFT_UNIFORM_BYTES,
  CRAFT_UNIFORM_FLOATS,
  type CraftVisualStepResult,
  computeCraftVisualUniformsInto,
  createCraftVisualState,
  MAX_TRAIL_INSTANCES,
  resetCraftVisualState,
  TRAIL_INSTANCE_BYTES,
  TRAIL_INSTANCE_FLOATS,
} from './particles.ts';

/** Feature flag gating this pass behind `?flags=craft`. */
export const flag = CRAFT_FLAG;

export { CRAFT_PASS_ORDER };

/** Hue-preserving HDR radiance cap enforced on craft metal, canopy rim, and boost trails. */
export const CRAFT_HDR_CAP = 2.6;

/** O'Neill Option B glass-bay seam clearance (fraction of cylinder circumference). */
export const CRAFT_ONEILL_SEAM_MARGIN = 0.015;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;

/**
 * Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted
 * `oneill-banded-v1` closed cylinders (omitted/non-finite `bands`) to `3` pairs (`3L + 3W`),
 * while keeping open rings and Option A (`bands <= 1`) at `0`.
 */
export function craftOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  if (
    ring.ends === 'caps' &&
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B transparent glass bay (handling
 * explicit even `6`, odd `3`, and defaulted `oneill-banded-v1` omitted/non-finite `bands`,
 * multi-tile `absS(pos)` + `floorMod`, and `CRAFT_ONEILL_SEAM_MARGIN` clearance) so low-flight
 * ground-wash dust and water skim spray are suppressed cleanly over structural glass.
 */
export function isCraftPosInOneillWindow(ring: RingSpec | null | undefined, pos: RingPos): boolean {
  if (!ring || typeof ring !== 'object') return false;
  const explicitPairs = windowBandPairCount(ring);
  const pairs = craftOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = absS(pos);
  if (!Number.isFinite(rawS)) return false;
  const effectiveRing = explicitPairs > 0 ? ring : DEFAULT_BANDED_STRIP;
  const uNorm = floorMod(rawS, circ) / circ;
  return (
    isOneillWindowStrip(effectiveRing, uNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm - CRAFT_ONEILL_SEAM_MARGIN, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm + CRAFT_ONEILL_SEAM_MARGIN, 1))
  );
}

const CRAFT_F32_ALIASES = ['alias cf16 = f32;', 'alias cvec3 = vec3<f32>;'].join('\n');
const CRAFT_F16_ALIASES = ['enable f16;', 'alias cf16 = f16;', 'alias cvec3 = vec3<f16>;'].join(
  '\n',
);

/** Builds composed `CraftPass` WGSL with optional hardware `shader-f16` metallic shading ALU. */
export function buildCraftShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CRAFT_F16_ALIASES : CRAFT_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    craftBodyWgsl,
  );
}

export const CRAFT_SHADER_WGSL = buildCraftShaderWgsl(false);
export const CRAFT_SHADER_F16_WGSL = buildCraftShaderWgsl(true);

export interface CraftPassOptions {
  readonly reducedMotion?: boolean;
}

const CRAFT_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const CRAFT_TARGETS: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT, blend: CRAFT_BLEND }];

const FRAME_SPEC_SLOTS = 192;
const TRAIL_SPEC_SLOTS = 32;

export interface CraftPassStats {
  readonly active: boolean;
  readonly tier: CraftTier;
  readonly drawnFrameVerts: number;
  readonly drawnTrails: number;
  readonly coalesced: boolean;
  /** True when the mounted tier's procedural silhouette was suppressed in favor of an external 3D model (`?flags=models,craft`). */
  readonly externalModelReplaced: boolean;
  readonly boostRamp: number;
  readonly machGlow: number;
  readonly skimIntensity: number;
  readonly groundWashIntensity: number;
  readonly slipstreamIntensity: number;
  readonly orbitalWakeIntensity: number;
}

function craftTierMaskBit(tier: CraftTier): number {
  switch (tier) {
    case 'suit':
      return 1;
    case 'flycycle':
      return 2;
    case 'ship':
      return 4;
    default:
      return 0;
  }
}

export interface MutableCraftTelemetry {
  tier: CraftTier;
  mounted: boolean;
  speedMps: number;
  velS: number;
  velU: number;
  velH: number;
  altAglM: number;
  energy: number;
  boostActive: boolean;
  overWater: boolean;
  grounded: boolean;
  airDensity: number;
  effectiveG: number;
  rollRad: number;
  reducedMotion: boolean;
}

export function defaultCraftTelemetry(): MutableCraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
  };
}

export function copyCraftTelemetry(dst: MutableCraftTelemetry, src: CraftTelemetry): void {
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    dst.tier = 'none';
    dst.mounted = false;
    dst.speedMps = 0;
    dst.velS = 0;
    dst.velU = 0;
    dst.velH = 0;
    dst.altAglM = 0;
    dst.energy = 1;
    dst.boostActive = false;
    dst.overWater = false;
    dst.grounded = true;
    dst.airDensity = 1;
    dst.effectiveG = 1;
    dst.rollRad = 0;
    dst.reducedMotion = false;
    return;
  }
  dst.tier = isCraftTier(src.tier) ? src.tier : 'none';
  dst.mounted = Boolean(src.mounted);
  dst.speedMps = src.speedMps;
  dst.velS = src.velS;
  dst.velU = src.velU;
  dst.velH = src.velH;
  dst.altAglM = src.altAglM;
  dst.energy = src.energy;
  dst.boostActive = Boolean(src.boostActive);
  dst.overWater = Boolean(src.overWater);
  dst.grounded = Boolean(src.grounded);
  dst.airDensity = src.airDensity;
  dst.effectiveG = src.effectiveG;
  dst.rollRad = src.rollRad;
  dst.reducedMotion = Boolean(src.reducedMotion);
}

export class CraftPass implements RenderPass {
  readonly name = 'craft';
  readonly order = CRAFT_PASS_ORDER;

  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #framePipeline: GPURenderPipeline | null = null;
  #trailPipeline: GPURenderPipeline | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #trailBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #initGen = 0;
  #usingF16 = false;
  #lastUsedF16 = false;
  #reducedMotionOverride = false;
  readonly #lastUploadedUniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
  readonly #lastUploadedTrails = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
  #uniformsUploaded = false;
  #lastUploadedTrailCount = -1;
  #lastUploadedBytes = 0;
  readonly #frameSpecPipes: Array<GPURenderPipeline | null> = new Array(FRAME_SPEC_SLOTS).fill(
    null,
  );
  readonly #frameSpecPending: boolean[] = new Array(FRAME_SPEC_SLOTS).fill(false);
  readonly #trailSpecPipes: Array<GPURenderPipeline | null> = new Array(TRAIL_SPEC_SLOTS).fill(
    null,
  );
  readonly #trailSpecPending: boolean[] = new Array(TRAIL_SPEC_SLOTS).fill(false);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  readonly #pendingSpecWaiters: Array<() => void> = [];

  readonly #telemetry: MutableCraftTelemetry = defaultCraftTelemetry();
  readonly #effectiveTelemetry: MutableCraftTelemetry = defaultCraftTelemetry();
  readonly #state = createCraftVisualState();
  readonly #uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
  readonly #instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
  readonly #stepResult: CraftVisualStepResult = {
    shouldDraw: false,
    trailCount: 0,
    frameVertCount: 0,
  };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'craft',
    colorAttachments: [this.#colorAttachment],
  };

  #lastTimeS = Number.NaN;
  #lastDrawnFrameVerts = 0;
  #lastDrawnTrails = 0;
  #lastCoalesced = false;
  #lastExternalModelReplaced = false;
  #externalModelMask = 0;

  constructor(opts: CraftPassOptions = {}) {
    this.#reducedMotionOverride = Boolean(opts.reducedMotion);
  }

  /** True when the active GPU pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` for uniform render-pass diagnostics (reset in `destroy()`). */
  get lastUsedF16(): boolean {
    return this.#lastUsedF16;
  }

  /** Total uniform + trail bytes uploaded to the GPU on the most recent `encode()` call. */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` is active via pass option or craft telemetry. */
  get reducedMotion(): boolean {
    return this.#reducedMotionOverride || this.#telemetry.reducedMotion;
  }

  /** Enables or disables pass-level `prefers-reduced-motion` override (freezes shader phaseS to 0). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotionOverride = Boolean(reduced);
  }

  /** Number of in-flight asynchronous specialized frame/trail pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Resolves once all currently queued specialized pipeline compilations have settled (or on destroy/re-init). */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecPromises.size > 0) {
      const gen = this.#initGen;
      let wake: (() => void) | null = null;
      const wakePromise = new Promise<void>((resolve) => {
        wake = resolve;
        this.#pendingSpecWaiters.push(resolve);
      });
      try {
        await Promise.race([Promise.allSettled(this.#pendingSpecPromises), wakePromise]);
      } finally {
        if (wake) {
          const idx = this.#pendingSpecWaiters.indexOf(wake);
          if (idx !== -1) this.#pendingSpecWaiters.splice(idx, 1);
        }
      }
      if (this.#initGen !== gen) return;
    }
  }

  get stats(): CraftPassStats {
    return {
      active: this.#lastDrawnFrameVerts > 0 || this.#lastDrawnTrails > 0,
      tier: this.#state.tier,
      drawnFrameVerts: this.#lastDrawnFrameVerts,
      drawnTrails: this.#lastDrawnTrails,
      coalesced: this.#lastCoalesced,
      externalModelReplaced: this.#lastExternalModelReplaced,
      boostRamp: this.#state.boostRamp,
      machGlow: this.#state.machGlow,
      skimIntensity: this.#state.skimIntensity,
      groundWashIntensity: this.#state.groundWashIntensity,
      slipstreamIntensity: this.#state.slipstreamIntensity,
      orbitalWakeIntensity: this.#state.orbitalWakeIntensity,
    };
  }

  /** Updates the latest craft telemetry snapshot in place with zero heap allocation. */
  setCraftState(next: CraftTelemetry): void {
    copyCraftTelemetry(this.#telemetry, next);
  }

  /**
   * Marks whether a craft tier is rendered by an external 3D model pass (`?flags=models,craft`).
   * When active for the current tier, `CraftPass` suppresses its procedural perimeter silhouette
   * (`drawnFrameVerts = 0`) while keeping boost plumes, Mach shimmer, skim trails, and wakes.
   */
  setExternalModelTier(tier: CraftTier, active: boolean): void {
    if (!isCraftTier(tier)) return;
    const bit = craftTierMaskBit(tier);
    if (bit === 0) return;
    if (active) {
      this.#externalModelMask |= bit;
    } else {
      this.#externalModelMask &= ~bit;
    }
  }

  /** Replaces the complete set of tiers rendered by an external 3D model pass (`null` clears all). */
  setExternalModelTiers(tiers: Iterable<CraftTier> | null): void {
    let mask = 0;
    if (tiers != null && typeof (tiers as Iterable<unknown>)[Symbol.iterator] === 'function') {
      for (const tier of tiers) {
        if (isCraftTier(tier)) {
          mask |= craftTierMaskBit(tier);
        }
      }
    }
    this.#externalModelMask = mask;
  }

  /** True when `tier`'s procedural silhouette is currently suppressed for an external 3D model. */
  hasExternalModelTier(tier: CraftTier): boolean {
    if (!isCraftTier(tier)) return false;
    const bit = craftTierMaskBit(tier);
    return bit !== 0 && (this.#externalModelMask & bit) !== 0;
  }

  /** Resets smoothed visual state (useful on ring switches or deterministic bench scenes). */
  resetVisualState(): void {
    resetCraftVisualState(this.#state);
    this.#lastTimeS = Number.NaN;
    this.#lastDrawnFrameVerts = 0;
    this.#lastDrawnTrails = 0;
    this.#lastCoalesced = false;
    this.#lastExternalModelReplaced = false;
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.resetVisualState();
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const layout = device.createBindGroupLayout({
      label: 'craft',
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
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const shader = device.createShaderModule({
      label: hasF16 ? 'craft.f16' : 'craft',
      code: hasF16 ? CRAFT_SHADER_F16_WGSL : CRAFT_SHADER_WGSL,
    });

    const frameDesc: GPURenderPipelineDescriptor = {
      label: 'craft.frame',
      layout: pipelineLayout,
      vertex: { module: shader, entryPoint: 'vsFrame' },
      fragment: {
        module: shader,
        entryPoint: 'fsFrame',
        targets: CRAFT_TARGETS,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const trailDesc: GPURenderPipelineDescriptor = {
      label: 'craft.trails',
      layout: pipelineLayout,
      vertex: { module: shader, entryPoint: 'vsTrail' },
      fragment: {
        module: shader,
        entryPoint: 'fsTrail',
        targets: CRAFT_TARGETS,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const [framePipeline, trailPipeline] =
      typeof device.createRenderPipelineAsync === 'function'
        ? await Promise.all([
            device.createRenderPipelineAsync(frameDesc),
            device.createRenderPipelineAsync(trailDesc),
          ])
        : [device.createRenderPipeline(frameDesc), device.createRenderPipeline(trailDesc)];

    if (gen !== this.#initGen) return;

    this.#device = device;
    this.#usingF16 = hasF16;
    this.#lastUsedF16 = hasF16;
    this.#layout = layout;
    this.#pipelineLayout = pipelineLayout;
    this.#shaderModule = shader;
    this.#framePipeline = framePipeline;
    this.#trailPipeline = trailPipeline;

    try {
      this.#paramsBuffer = device.createBuffer({
        label: 'craft.params',
        size: CRAFT_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#trailBuffer = device.createBuffer({
        label: 'craft.trails',
        size: MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const layout = this.#layout;
    const framePipeline = this.#framePipeline;
    const trailPipeline = this.#trailPipeline;
    const paramsBuffer = this.#paramsBuffer;
    const trailBuffer = this.#trailBuffer;
    if (
      !ctx ||
      !device ||
      !layout ||
      !framePipeline ||
      !trailPipeline ||
      !paramsBuffer ||
      !trailBuffer ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !Number.isFinite(ctx.width) ||
      ctx.width <= 0 ||
      !Number.isFinite(ctx.height) ||
      ctx.height <= 0
    ) {
      this.#lastDrawnFrameVerts = 0;
      this.#lastDrawnTrails = 0;
      this.#lastCoalesced = false;
      this.#lastExternalModelReplaced = false;
      this.#lastUploadedBytes = 0;
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const targets = hifiCtx.targets;
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(shared && !shared.hasDepth && shared.encoder);
    const canStandalone = Boolean(
      ctx.colorView && typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (!canCoalesce && !canStandalone) {
      this.#lastDrawnFrameVerts = 0;
      this.#lastDrawnTrails = 0;
      this.#lastCoalesced = false;
      this.#lastExternalModelReplaced = false;
      return;
    }

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const rawDt = Number.isFinite(this.#lastTimeS) ? timeS - this.#lastTimeS : 1 / 60;
    const dtS = rawDt >= 0 && rawDt <= 0.25 ? rawDt : 1 / 60;
    this.#lastTimeS = timeS;

    const aspect =
      Number.isFinite(ctx.width) && Number.isFinite(ctx.height) && ctx.height > 0
        ? ctx.width / ctx.height
        : 16 / 9;

    const activeRing = ctx.ring ?? this.#ring;
    const onOneillGlass = Boolean(ctx.view && isCraftPosInOneillWindow(activeRing, ctx.view));
    const effectiveReducedMotion = this.#reducedMotionOverride || this.#telemetry.reducedMotion;
    let telemetryInput: CraftTelemetry = this.#telemetry;
    if (
      (this.#reducedMotionOverride && !this.#telemetry.reducedMotion) ||
      (onOneillGlass && this.#telemetry.overWater)
    ) {
      copyCraftTelemetry(this.#effectiveTelemetry, this.#telemetry);
      if (this.#reducedMotionOverride) this.#effectiveTelemetry.reducedMotion = true;
      if (onOneillGlass) this.#effectiveTelemetry.overWater = false;
      telemetryInput = this.#effectiveTelemetry;
    }

    const res = computeCraftVisualUniformsInto(
      this.#state,
      telemetryInput,
      dtS,
      aspect,
      ctx.quality,
      this.#uniforms,
      this.#instances,
      this.#stepResult,
    );
    if (effectiveReducedMotion) {
      // Freeze animated shader phase cleanly to exact 0 under reducedMotion (zero Mach/wake/curl drift).
      this.#uniforms[10] = 1;
      this.#uniforms[11] = 0;
    }

    let trailCount = res.trailCount;
    if (onOneillGlass) {
      // Suppress phantom low-flight ground-wash dust and water skim spray over O'Neill glass bays,
      // while preserving canopy framing, Mach glow, slipstream ribbons (alpha < 0), and orbital wake.
      this.#uniforms[7] = 0;
      this.#uniforms[19] = 0;
      this.#uniforms[24] = 0;
      if (trailCount > 0) {
        let kept = 0;
        for (let i = 0; i < trailCount; i++) {
          const srcBase = i * TRAIL_INSTANCE_FLOATS;
          if ((this.#instances[srcBase + 7] ?? 0) < 0) {
            if (kept !== i) {
              const dstBase = kept * TRAIL_INSTANCE_FLOATS;
              for (let k = 0; k < TRAIL_INSTANCE_FLOATS; k++) {
                this.#instances[dstBase + k] = this.#instances[srcBase + k] ?? 0;
              }
            }
            kept++;
          }
        }
        trailCount = kept;
        this.#uniforms[14] = trailCount;
      }
    }

    const externalModelReplaced =
      res.frameVertCount > 0 && this.hasExternalModelTier(this.#state.tier);
    const frameVertCount = externalModelReplaced ? 0 : res.frameVertCount;

    if (!res.shouldDraw || (frameVertCount === 0 && trailCount === 0)) {
      this.#lastDrawnFrameVerts = 0;
      this.#lastDrawnTrails = 0;
      this.#lastCoalesced = false;
      this.#lastExternalModelReplaced = externalModelReplaced;
      this.#lastUploadedBytes = 0;
      return;
    }

    let uploadedBytes = 0;
    let uniformsDirty = !this.#uniformsUploaded;
    if (!uniformsDirty) {
      for (let i = 0; i < CRAFT_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#uniformsUploaded = true;
      uploadedBytes += CRAFT_UNIFORM_BYTES;
    }

    if (trailCount > 0) {
      const trailFloats = trailCount * TRAIL_INSTANCE_FLOATS;
      let trailsDirty = trailCount !== this.#lastUploadedTrailCount;
      if (!trailsDirty) {
        for (let i = 0; i < trailFloats; i++) {
          if (this.#instances[i] !== this.#lastUploadedTrails[i]) {
            trailsDirty = true;
            break;
          }
        }
      }
      if (trailsDirty) {
        const trailBytes = trailCount * TRAIL_INSTANCE_BYTES;
        device.queue.writeBuffer(
          trailBuffer,
          0,
          this.#instances.buffer,
          this.#instances.byteOffset,
          trailBytes,
        );
        this.#lastUploadedTrails.set(this.#instances.subarray(0, trailFloats), 0);
        this.#lastUploadedTrailCount = trailCount;
        uploadedBytes += trailBytes;
      }
    }
    this.#lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'craft',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: { buffer: trailBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const activeFramePipeline =
      frameVertCount > 0 ? this.#framePipelineFor(device, framePipeline) : framePipeline;
    const activeTrailPipeline =
      trailCount > 0 ? this.#trailPipelineFor(device, trailCount, trailPipeline) : trailPipeline;

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      this.#recordDraws(
        shared.encoder,
        activeFramePipeline,
        activeTrailPipeline,
        frameVertCount,
        trailCount,
      );
      this.#lastDrawnFrameVerts = frameVertCount;
      this.#lastDrawnTrails = trailCount;
      this.#lastCoalesced = true;
      this.#lastExternalModelReplaced = externalModelReplaced;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      try {
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        this.#recordDraws(rp, activeFramePipeline, activeTrailPipeline, frameVertCount, trailCount);
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.#lastDrawnFrameVerts = frameVertCount;
    this.#lastDrawnTrails = trailCount;
    this.#lastCoalesced = false;
    this.#lastExternalModelReplaced = externalModelReplaced;
  }

  #framePipelineFor(device: GPUDevice, fallback: GPURenderPipeline): GPURenderPipeline {
    const pipelineLayout = this.#pipelineLayout;
    const shader = this.#shaderModule;
    if (!pipelineLayout || !shader || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const tierId = this.#state.tierId;
    if (tierId !== 1 && tierId !== 2 && tierId !== 3) return fallback;

    let hasRoll = false;
    let hasMach = false;
    let hasPulse = false;
    let hasWake = false;
    let hasWash = false;
    let rm = false;
    if (tierId === 2) {
      hasRoll = Math.abs(Math.sin(this.#uniforms[3] ?? 0)) > 1e-4;
      hasWash =
        (this.#uniforms[24] ?? 0) > 0.002 ||
        (this.#uniforms[7] ?? 0) > 0.002 ||
        (this.#uniforms[25] ?? 0) > 0.002;
    } else if (tierId === 3) {
      hasRoll = Math.abs(Math.sin(this.#uniforms[3] ?? 0)) > 1e-4;
      hasMach = (this.#uniforms[6] ?? 0) > 0.002;
      const air = Math.min(1, Math.max(0, this.#uniforms[5] ?? 1));
      hasPulse = (this.#uniforms[2] ?? 0) * (1 - air) > 0.002;
      hasWake = (this.#uniforms[26] ?? 0) > 0.002;
      hasWash = (this.#uniforms[24] ?? 0) > 0.002;
      rm = (this.#uniforms[10] ?? 0) > 0.5;
    }

    const key =
      (((tierId - 1) & 3) << 6) |
      ((hasRoll ? 1 : 0) << 5) |
      ((hasMach ? 1 : 0) << 4) |
      ((hasPulse ? 1 : 0) << 3) |
      ((hasWake ? 1 : 0) << 2) |
      ((hasWash ? 1 : 0) << 1) |
      (rm ? 1 : 0);
    const cached = this.#frameSpecPipes[key];
    if (cached) return cached;
    if (!this.#frameSpecPending[key]) {
      this.#frameSpecPending[key] = true;
      const token = this.#initGen;
      const r = hasRoll ? 1 : 0;
      const m = hasMach ? 1 : 0;
      const p = hasPulse ? 1 : 0;
      const k = hasWake ? 1 : 0;
      const w = hasWash ? 1 : 0;
      const red = rm ? 1 : 0;
      const compilePromise: Promise<void> = device
        .createRenderPipelineAsync({
          label: 'craft.frame',
          layout: pipelineLayout,
          vertex: {
            module: shader,
            entryPoint: 'vsFrame',
            constants: {
              C_USE_SPEC: 1,
              C_TIER: tierId,
              C_HAS_ROLL: r,
              C_HAS_WASH: w,
            },
          },
          fragment: {
            module: shader,
            entryPoint: 'fsFrame',
            constants: {
              C_USE_SPEC: 1,
              C_TIER: tierId,
              C_HAS_ROLL: r,
              C_HAS_MACH: m,
              C_HAS_PULSE: p,
              C_HAS_WAKE: k,
              C_HAS_WASH: w,
              C_REDUCED_MOTION: red,
            },
            targets: CRAFT_TARGETS,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        })
        .then(
          (pipe) => {
            this.#pendingSpecPromises.delete(compilePromise);
            if (token === this.#initGen && this.#device === device) {
              this.#frameSpecPipes[key] = pipe;
            }
          },
          () => {
            this.#pendingSpecPromises.delete(compilePromise);
          },
        );
      this.#pendingSpecPromises.add(compilePromise);
    }
    return fallback;
  }

  #trailPipelineFor(
    device: GPUDevice,
    trailCount: number,
    fallback: GPURenderPipeline,
  ): GPURenderPipeline {
    const pipelineLayout = this.#pipelineLayout;
    const shader = this.#shaderModule;
    if (!pipelineLayout || !shader || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const tierId = this.#state.tierId;
    if (tierId !== 1 && tierId !== 2 && tierId !== 3) return fallback;

    let hasNeg = false;
    let hasPos = false;
    for (let i = 0; i < trailCount; i++) {
      if ((this.#instances[i * TRAIL_INSTANCE_FLOATS + 7] ?? 0) < 0) hasNeg = true;
      else hasPos = true;
      if (hasNeg && hasPos) break;
    }
    const trailKind = hasNeg && !hasPos ? 1 : hasPos && !hasNeg ? 2 : 0;
    const rm = trailKind === 1 ? 0 : (this.#uniforms[10] ?? 0) > 0.5 ? 1 : 0;
    const key = (((tierId - 1) & 3) << 3) | (rm << 2) | (trailKind & 3);

    const cached = this.#trailSpecPipes[key];
    if (cached) return cached;
    if (!this.#trailSpecPending[key]) {
      this.#trailSpecPending[key] = true;
      const token = this.#initGen;
      const compilePromise: Promise<void> = device
        .createRenderPipelineAsync({
          label: 'craft.trails',
          layout: pipelineLayout,
          vertex: {
            module: shader,
            entryPoint: 'vsTrail',
            constants: {
              C_USE_SPEC: 1,
              C_TIER: tierId,
              C_TRAIL_KIND: trailKind,
            },
          },
          fragment: {
            module: shader,
            entryPoint: 'fsTrail',
            constants: {
              C_USE_SPEC: 1,
              C_REDUCED_MOTION: rm,
              C_TRAIL_KIND: trailKind,
            },
            targets: CRAFT_TARGETS,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        })
        .then(
          (pipe) => {
            this.#pendingSpecPromises.delete(compilePromise);
            if (token === this.#initGen && this.#device === device) {
              this.#trailSpecPipes[key] = pipe;
            }
          },
          () => {
            this.#pendingSpecPromises.delete(compilePromise);
          },
        );
      this.#pendingSpecPromises.add(compilePromise);
    }
    return fallback;
  }

  #recordDraws(
    pass: GPURenderPassEncoder,
    framePipeline: GPURenderPipeline,
    trailPipeline: GPURenderPipeline,
    frameVertCount: number,
    trailCount: number,
  ): void {
    if (!this.#bindGroup) return;
    if (trailCount > 0) {
      pass.setPipeline(trailPipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, trailCount);
    }
    if (frameVertCount > 0) {
      pass.setPipeline(framePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(frameVertCount);
    }
  }

  destroy(): void {
    this.#initGen++;
    this.#usingF16 = false;
    this.#lastUsedF16 = false;
    this.#uniformsUploaded = false;
    this.#lastUploadedTrailCount = -1;
    this.#lastUploadedBytes = 0;
    this.#pendingSpecPromises.clear();
    while (this.#pendingSpecWaiters.length > 0) {
      this.#pendingSpecWaiters.pop()?.();
    }
    const paramsBuffer = this.#paramsBuffer;
    const trailBuffer = this.#trailBuffer;
    this.#paramsBuffer = null;
    this.#trailBuffer = null;
    this.#framePipeline = null;
    this.#trailPipeline = null;
    this.#pipelineLayout = null;
    this.#shaderModule = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#frameSpecPipes.fill(null);
    this.#frameSpecPending.fill(false);
    this.#trailSpecPipes.fill(null);
    this.#trailSpecPending.fill(false);
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#lastDrawnFrameVerts = 0;
    this.#lastDrawnTrails = 0;
    this.#lastCoalesced = false;
    this.#lastExternalModelReplaced = false;
    try {
      paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
    try {
      trailBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
  }
}

export function createCraftPass(opts?: CraftPassOptions): CraftPass {
  return new CraftPass(opts);
}
const defaultFactory: RenderPassFactory = () => new CraftPass();
export default defaultFactory;
