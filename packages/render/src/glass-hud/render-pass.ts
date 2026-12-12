// RenderPass adapter & bridge contract for HTML-in-Canvas frosted-glass HUD (`#5378`, Design 66).
// Kept in `render-pass.ts` (rather than auto-globbed `pass.ts`) in Slice 2B-Render so `@arcward/render`
// stays 100% decoupled from `apps/web/src/flags/*` and `README.md` until Slice 2C enables `?flags=glass-hud`.
import type { FrameContext, RenderPass, RingSpec } from '@arcward/core';
import { GLASS_HUD_PASS_ORDER, type GlassHudPanelInput } from './glass-hud.ts';
import {
  createGlassHudPass,
  type GlassHudOutputTarget,
  type GlassHudPass,
  type GlassHudPassStats,
  type StandaloneGlassHudOptions,
} from './glass-hud-pass.ts';

/** Feature flag gating the glass HUD pass once wired in Slice 2C (`?flags=glass-hud`). */
export const GLASS_HUD_FLAG = 'glass-hud' as const;
export const GLASS_HUD_PASS_NAME = 'glass-hud' as const;
export { GLASS_HUD_PASS_ORDER };

/** Runtime control surface expected by `apps/web/src/glass-hud/render-bridge.ts`. */
export interface GlassHudPassHandle extends RenderPass {
  readonly name: typeof GLASS_HUD_PASS_NAME;
  readonly order: number;
  readonly device: GPUDevice | null;
  readonly stats: Readonly<GlassHudPassStats>;
  setPanels(panels: readonly GlassHudPanelInput[]): void;
  setActive(active: boolean): void;
  setReducedMotion(reduced: boolean): void;
  setHighContrast(highContrast: boolean): void;
  setSunSheenScale(scale: number): void;
  setOutputTarget(target: GlassHudOutputTarget | null): void;
  setSceneBackdrop(view: GPUTextureView | null, isHdr?: boolean, texture?: GPUTexture | null): void;
  encodeInto(opts: StandaloneGlassHudOptions): boolean;
}

/**
 * Post-tonemap / pre-present `RenderPass` adapter wrapping `GlassHudPass` with strict viewport
 * and idle zero-panel guards (`order = GLASS_HUD_PASS_ORDER = 870`, `PASS_ORDER.post < 870 < PASS_ORDER.debug`).
 */
export class GlassHudRenderPass implements GlassHudPassHandle {
  readonly name = GLASS_HUD_PASS_NAME;
  readonly order = GLASS_HUD_PASS_ORDER;
  readonly #inner: GlassHudPass;
  #hasPanels = false;
  #active = true;

  constructor(inner: GlassHudPass = createGlassHudPass()) {
    this.#inner = inner;
  }

  get device(): GPUDevice | null {
    return this.#inner.device;
  }

  get stats(): Readonly<GlassHudPassStats> {
    return this.#inner.stats;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    await this.#inner.init(device, ring);
  }

  setRing(ring: RingSpec): void {
    this.#inner.setRing(ring);
  }

  setPanels(panels: readonly GlassHudPanelInput[]): void {
    const valid = Array.isArray(panels) ? panels : [];
    this.#hasPanels = valid.length > 0;
    this.#inner.setPanels(valid);
  }

  setActive(active: boolean): void {
    this.#active = active === true;
    this.#inner.setActive(this.#active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#inner.setReducedMotion(reduced === true);
  }

  setHighContrast(highContrast: boolean): void {
    this.#inner.setHighContrast(highContrast === true);
  }

  setSunSheenScale(scale: number): void {
    this.#inner.setSunSheenScale(scale);
  }

  setOutputTarget(target: GlassHudOutputTarget | null): void {
    this.#inner.setOutputTarget(target);
  }

  setSceneBackdrop(
    view: GPUTextureView | null,
    isHdr = true,
    texture: GPUTexture | null = null,
  ): void {
    this.#inner.setSceneBackdrop(view, isHdr, texture);
  }

  encode(ctx: FrameContext): void {
    if (!this.#active) {
      this.#inner.stats.drawn = 0;
      this.#inner.stats.drawCalls = 0;
      this.#inner.stats.culled = 0;
      this.#inner.stats.lastUploadedBytes = 0;
      this.#inner.stats.skipReason = 'inactive';
      return;
    }
    if (!this.#hasPanels) {
      this.#inner.stats.drawn = 0;
      this.#inner.stats.drawCalls = 0;
      this.#inner.stats.culled = 0;
      this.#inner.stats.lastUploadedBytes = 0;
      this.#inner.stats.skipReason = 'empty';
      return;
    }
    if (
      !ctx?.encoder ||
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width <= 0 ||
      ctx.height <= 0
    ) {
      this.#inner.stats.drawn = 0;
      this.#inner.stats.drawCalls = 0;
      this.#inner.stats.culled = 0;
      this.#inner.stats.lastUploadedBytes = 0;
      this.#inner.stats.skipReason = ctx?.encoder ? 'zero-viewport' : 'uninitialized';
      return;
    }
    this.#inner.encode(ctx);
  }

  encodeInto(opts: StandaloneGlassHudOptions): boolean {
    return this.#inner.encodeInto(opts);
  }

  destroy(): void {
    this.#hasPanels = false;
    this.#inner.destroy();
  }
}

export function createGlassHudRenderPass(): GlassHudRenderPass {
  return new GlassHudRenderPass();
}

export function isGlassHudRenderPass(pass: RenderPass | undefined): pass is GlassHudRenderPass {
  return (
    pass instanceof GlassHudRenderPass ||
    Boolean(
      pass &&
        pass.name === GLASS_HUD_PASS_NAME &&
        typeof (pass as Partial<GlassHudPassHandle>).setPanels === 'function',
    )
  );
}

export default createGlassHudRenderPass;
