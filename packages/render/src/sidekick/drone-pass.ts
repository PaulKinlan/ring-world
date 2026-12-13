// Instanced SK4 Sidekick Survey Drone RenderPass (`?flags=sidekick`, order 235; Design 39 SK4,
// Design 37 agent badge, #4870). Combines opaque PBR chassis/skids/gimbal via `ModelPass` with
// instanced thruster, terraforming sparks/dust, and AI Agent Holo-Badge via `SidekickEffectsRenderer`.
import {
  type DecodedModel,
  type FrameContext,
  MODEL_INSTANCE_STRIDE,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  type SidekickId,
  type SidekickRenderState,
  type SidekickRenderUpdate,
} from '@arcward/core';
import type { FrameHookPass } from '../frame/hifi-hooks.ts';
import { ModelPass, type ModelPassOptions } from '../models/pass.ts';
import { SidekickEffectsRenderer } from './effects.ts';
import { buildSk4DroneModels, SK4_CONCEPT_SKETCH, SK4_MODEL_ROLES } from './model.ts';
import { packSidekickFrameInto } from './pack.ts';
import {
  applySidekickTrackUpdate,
  getSidekickTierBudget,
  resolveSidekickQualityPreset,
  SIDEKICK_FLAG,
  SIDEKICK_MAX_MODEL_INSTANCES,
  SIDEKICK_PASS_ORDER,
  type SidekickPackResult,
  type SidekickTrack,
} from './types.ts';

export const flag = SIDEKICK_FLAG;
export { SIDEKICK_PASS_ORDER, SK4_CONCEPT_SKETCH };

export interface SidekickDronePassOptions {
  readonly active?: boolean;
  readonly quality?: Quality | QualityPreset;
  readonly reducedMotion?: boolean;
  readonly modelOptions?: Omit<ModelPassOptions, 'getModel'>;
}

export interface SidekickDronePassStats {
  readonly drones: number;
  readonly modelInstances: number;
  readonly modelDrawsLit: number;
  readonly modelDrawsShadow: number;
  readonly effectInstances: number;
  readonly effectDraws: number;
  readonly sparkCount: number;
  readonly dustCount: number;
  readonly badgeCount: number;
  readonly meshes: number;
  readonly usingF16: boolean;
}

const ZERO_PACK: SidekickPackResult = {
  droneCount: 0,
  modelInstances: 0,
  effectInstances: 0,
  sparkCount: 0,
  dustCount: 0,
  badgeCount: 0,
};

export class SidekickDronePass implements FrameHookPass {
  readonly name = 'sidekick';
  readonly order = SIDEKICK_PASS_ORDER;
  readonly prepassKind = 'opaque' as const;
  readonly prepassHasDiscard = false;

  readonly #models: readonly DecodedModel[];
  readonly #modelPass: ModelPass;
  readonly #effects: SidekickEffectsRenderer;
  readonly #tracks = new Map<SidekickId, SidekickTrack>();
  readonly #modelBuffer = new Float32Array(SIDEKICK_MAX_MODEL_INSTANCES * MODEL_INSTANCE_STRIDE);

  #initToken = 0;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #active: boolean;
  #quality: QualityPreset;
  #reducedMotion: boolean;
  #lastTimeS: number | null = null;
  #preparedEncoder: GPUCommandEncoder | null = null;
  #preparedSeq: number | undefined = undefined;
  #packed: SidekickPackResult = ZERO_PACK;

  constructor(opts: SidekickDronePassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#quality = resolveSidekickQualityPreset(opts.quality ?? 'medium');
    this.#reducedMotion = opts.reducedMotion === true;
    this.#models = buildSk4DroneModels();
    this.#modelPass = new ModelPass({
      ...opts.modelOptions,
      reducedMotion: this.#reducedMotion,
      getModel: (modelIndex) => this.#models[modelIndex] ?? null,
    });
    this.#modelPass.setModelMaterials(this.#models.map(() => ({ materials: SK4_MODEL_ROLES })));
    this.#effects = new SidekickEffectsRenderer();
  }

  get active(): boolean {
    return this.#active;
  }

  get quality(): QualityPreset {
    return this.#quality;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#modelPass.usingF16 && this.#effects.usingF16;
  }

  get hasPrepassWork(): boolean {
    return this.#active && this.#packed.modelInstances > 0 && this.#modelPass.hasPrepassWork;
  }

  get trackCount(): number {
    return this.#tracks.size;
  }

  get stats(): SidekickDronePassStats {
    const ms = this.#modelPass.stats;
    return {
      drones: this.#packed.droneCount,
      modelInstances: this.#packed.modelInstances,
      modelDrawsLit: ms.drawsLit,
      modelDrawsShadow: ms.drawsShadow,
      effectInstances: this.#packed.effectInstances,
      effectDraws: this.#effects.lastDraws,
      sparkCount: this.#packed.sparkCount,
      dustCount: this.#packed.dustCount,
      badgeCount: this.#packed.badgeCount,
      meshes: ms.meshes,
      usingF16: this.usingF16,
    };
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
    this.#invalidatePrepared();
  }

  setQuality(quality: Quality | QualityPreset): void {
    this.#quality = resolveSidekickQualityPreset(quality);
    this.#invalidatePrepared();
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
    this.#modelPass.setReducedMotion(this.#reducedMotion);
    this.#invalidatePrepared();
  }

  /** Applies an additive `setSidekickState` update (upsert one, remove one, or clear all). */
  setSidekickState(update: SidekickRenderUpdate): void {
    applySidekickTrackUpdate(this.#tracks, update);
    if (this.#tracks.size === 0) {
      this.#modelPass.setInstances(this.#modelBuffer, 0);
      this.#packed = ZERO_PACK;
    }
    this.#invalidatePrepared();
  }

  /** Replaces all active sidekick drone states at once (`[]` clears cleanly). */
  setSidekicks(states: readonly SidekickRenderState[] | null | undefined): void {
    this.#tracks.clear();
    if (Array.isArray(states)) {
      for (let i = 0; i < states.length; i++) {
        const s = states[i];
        if (s) applySidekickTrackUpdate(this.#tracks, { state: s });
      }
    }
    if (this.#tracks.size === 0) {
      this.#modelPass.setInstances(this.#modelBuffer, 0);
      this.#packed = ZERO_PACK;
    }
    this.#invalidatePrepared();
  }

  clearSidekicks(): void {
    this.#tracks.clear();
    this.#modelPass.setInstances(this.#modelBuffer, 0);
    this.#packed = ZERO_PACK;
    this.#invalidatePrepared();
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    // Tear down prior GPU resources without wiping tracks buffered before init().
    this.#destroyGpu();
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    try {
      await Promise.all([this.#modelPass.init(device, ring), this.#effects.init(device)]);
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
    if (this.#initToken !== token) {
      this.#modelPass.destroy();
      this.#effects.destroy();
      return;
    }
    if (this.#tracks.size === 0) {
      this.#modelPass.setInstances(this.#modelBuffer, 0);
    }
  }

  setRing(ring: RingSpec): void {
    if (
      this.#ring &&
      (this.#ring.seed !== ring.seed ||
        this.#ring.circumferenceM !== ring.circumferenceM ||
        this.#ring.ends !== ring.ends)
    ) {
      this.clearSidekicks();
    }
    this.#ring = ring;
    this.#modelPass.setRing(ring);
    this.#invalidatePrepared();
  }

  prepareShadows(ctx: FrameContext): void {
    const quality = this.#resolveCtxQuality(ctx);
    if (!getSidekickTierBudget(quality).allowShadows) {
      this.#modelPass.setInstances(this.#modelBuffer, 0);
      return;
    }
    this.#prepareFrame(ctx);
  }

  preparePrepass(ctx: FrameContext): void {
    this.#prepareFrame(ctx);
    if (this.#packed.modelInstances > 0) {
      this.#modelPass.preparePrepass(ctx);
    }
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#prepareFrame(ctx);
    if (this.#packed.modelInstances > 0) {
      this.#modelPass.prepass(ctx, pass);
    }
  }

  encode(ctx: FrameContext): void {
    if (!this.#device) return;
    this.#prepareFrame(ctx);
    if (this.#packed.modelInstances === 0 && this.#packed.effectInstances === 0) {
      return;
    }
    if (this.#packed.modelInstances > 0) {
      this.#modelPass.encode(ctx);
    }
    if (this.#packed.effectInstances > 0) {
      this.#effects.encode(ctx, this.#packed.effectInstances);
    }
  }

  destroy(): void {
    this.#destroyGpu();
    this.#tracks.clear();
  }

  #destroyGpu(): void {
    this.#initToken++;
    this.#modelPass.destroy();
    this.#effects.destroy();
    this.#modelPass.setInstances(this.#modelBuffer, 0);
    this.#packed = ZERO_PACK;
    this.#device = null;
    this.#ring = null;
    this.#lastTimeS = null;
    this.#invalidatePrepared();
  }

  #invalidatePrepared(): void {
    this.#preparedEncoder = null;
    this.#preparedSeq = undefined;
  }

  #prepareFrame(ctx: FrameContext): void {
    const seq = (ctx as { readonly frameSeq?: number }).frameSeq;
    if (this.#preparedEncoder === ctx.encoder && this.#preparedSeq === seq) {
      return;
    }
    this.#preparedEncoder = ctx.encoder;
    this.#preparedSeq = seq;

    if (!this.#active || this.#tracks.size === 0 || !ctx?.view) {
      this.#packed = ZERO_PACK;
      this.#modelPass.setInstances(this.#modelBuffer, 0);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.#packed = ZERO_PACK;
      this.#modelPass.setInstances(this.#modelBuffer, 0);
      return;
    }

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const rawDt = (ctx as { readonly dtS?: number }).dtS;
    const dtS =
      rawDt !== undefined && Number.isFinite(rawDt) && rawDt >= 0
        ? rawDt
        : this.#lastTimeS === null
          ? 0
          : Math.max(0, rawTimeS - this.#lastTimeS);
    this.#lastTimeS = rawTimeS;

    const quality = this.#resolveCtxQuality(ctx);
    this.#packed = packSidekickFrameInto(
      this.#modelBuffer,
      this.#effects.uniforms,
      this.#effects.storage,
      this.#tracks,
      ring,
      ctx.view,
      quality,
      rawTimeS,
      dtS,
      this.#reducedMotion,
    );
    this.#modelPass.setInstances(this.#modelBuffer, this.#packed.modelInstances);
  }

  #resolveCtxQuality(ctx: FrameContext): QualityPreset {
    const preset = (ctx as { readonly preset?: QualityPreset }).preset;
    if (preset) return resolveSidekickQualityPreset(preset);
    if (ctx.quality) return resolveSidekickQualityPreset(ctx.quality);
    return this.#quality;
  }
}

export function createSidekickDronePass(opts?: SidekickDronePassOptions): SidekickDronePass {
  return new SidekickDronePass(opts);
}

const factory: RenderPassFactory = () => new SidekickDronePass() as RenderPass;
export default factory;
