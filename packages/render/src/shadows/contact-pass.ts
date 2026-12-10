// Live render-pass wrapper running `ContactShadowPass` after `PrepassPass` (150) and before
// `AmbientPass` (160) / lit passes (200..240) so `shadowAt(...)` includes near-field screen-space
// contact shadows under grass, rocks, pebbles, and terrain micro-relief on the hero tier (#1056).
import type { FrameContext, RenderPass, RingSpec } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ContactShadowPass, type ContactShadowPassOptions } from './contact.ts';
import { ShadowResources } from './resources.ts';

/** Runs strictly after `PASS_ORDER.prepass` (150) and before `PASS_ORDER.ambient` (160). */
export const CONTACT_SHADOWS_PASS_ORDER = 155;

export type ContactShadowsRenderPassOptions = ContactShadowPassOptions;

export class ContactShadowsRenderPass implements RenderPass {
  readonly name = 'contact-shadows';
  readonly order = CONTACT_SHADOWS_PASS_ORDER;

  #resources: ShadowResources | null = null;
  #contact: ContactShadowPass | null = null;
  #reducedMotion = false;

  constructor(options: ContactShadowsRenderPassOptions = {}) {
    this.#reducedMotion = Boolean(options.reducedMotion);
  }

  /** Shared shadow resources bound for this device, or null before `init` / after `destroy`. */
  get resources(): ShadowResources | null {
    return this.#resources;
  }

  /** Underlying compute stage, or null before `init` / after `destroy`. */
  get contact(): ContactShadowPass | null {
    return this.#contact;
  }

  /** True when the active contact shadow shader uses WebGPU `shader-f16` attenuation math. */
  get usingF16(): boolean {
    return this.#contact?.usingF16 ?? false;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#contact?.lastUsedF16 ?? false;
  }

  /** Byte count uploaded by the most recent `ShadowResources.flush()` call (`0` when unchanged). */
  get lastUploadedBytes(): number {
    return this.#resources?.lastUploadedBytes ?? 0;
  }

  /** True when temporal IGN jitter is frozen (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles temporal IGN jitter freeze (`prefers-reduced-motion`). */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
    this.#contact?.setReducedMotion(this.#reducedMotion);
  }

  /** Count of specialized compute pipelines currently compiling asynchronously. */
  get pendingSpecializedPipelineCount(): number {
    return this.#contact?.pendingSpecializedPipelineCount ?? 0;
  }

  /** Resolves once all currently queued specialized compute pipelines have settled. */
  async waitForPendingPipelines(): Promise<void> {
    if (this.#contact) {
      await this.#contact.waitForPendingPipelines();
    }
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    const prevResources = this.#resources;
    const prevContact = this.#contact;
    this.#resources = null;
    this.#contact = null;
    prevContact?.destroy();
    if (prevResources) {
      prevResources.setContactShadow(null);
      prevResources.release();
      if (!prevResources.destroyed) prevResources.flush();
    }

    const resources = ShadowResources.acquire(device);
    let contact: ContactShadowPass;
    try {
      contact = new ContactShadowPass(device, { reducedMotion: this.#reducedMotion });
    } catch (err) {
      resources.release();
      throw err;
    }
    this.#resources = resources;
    this.#contact = contact;
  }

  setRing(_ring: RingSpec): void {}

  encode(baseCtx: FrameContext): void {
    const resources = this.#resources;
    const contact = this.#contact;
    if (!resources || resources.destroyed || !contact || !baseCtx?.encoder) return;

    const ctx = baseCtx as HifiFrameContext;
    const targets = ctx.targets;
    if (!ctx.prepassRan || !targets) {
      contact.releaseTarget();
      resources.setContactShadow(null);
      resources.flush();
      return;
    }
    if (!ctx.frameUniforms || !ctx.depthView) {
      contact.releaseTarget();
      resources.setContactShadow(null);
      resources.flush();
      return;
    }

    const hasInternalDims =
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1 &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1;
    const fullW = hasInternalDims ? targets.internalWidth : ctx.width;
    const fullH = hasInternalDims ? targets.internalHeight : ctx.height;
    // Above 1080p (Retina/4K), march contact shadows at half internal resolution (~4x fewer
    // depth rays) and rely on shadowContactAt()'s bilinear shadowLinear filter; <= 1080p stays 1:1.
    const useHalfRes = fullW * fullH > 1920 * 1080;
    const w = useHalfRes ? Math.max(1, (fullW + 1) >> 1) : fullW;
    const h = useHalfRes ? Math.max(1, (fullH + 1) >> 1) : fullH;
    const sceneDepthTex = targets.sceneDepthTexture;
    const nrTex = targets.textures?.normalRoughness;
    const sameDims =
      !useHalfRes &&
      hasInternalDims &&
      targets.views.normalRoughness != null &&
      (sceneDepthTex
        ? sceneDepthTex.width === w && sceneDepthTex.height === h
        : w === ctx.width && h === ctx.height) &&
      (!nrTex || (nrTex.width === w && nrTex.height === h));

    contact.encode(
      ctx.encoder,
      resources,
      ctx.frameUniforms,
      ctx.depthView,
      w,
      h,
      ctx.quality,
      targets.views.normalRoughness,
      sameDims,
    );
  }

  destroy(): void {
    const contact = this.#contact;
    const resources = this.#resources;
    this.#contact = null;
    this.#resources = null;
    contact?.destroy();
    if (resources) {
      resources.setContactShadow(null);
      resources.release();
      if (!resources.destroyed) resources.flush();
    }
  }
}

export function createContactShadowsRenderPass(
  options?: ContactShadowsRenderPassOptions,
): ContactShadowsRenderPass {
  return new ContactShadowsRenderPass(options);
}
