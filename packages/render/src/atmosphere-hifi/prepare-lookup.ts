// Shared O(1)-steady-state lookup of `AtmosphereHifiPass` (`name === 'atmosphere-hifi'`) from
// `FrameContext` so `HifiSkyPass` and `AtmosphereHifiApplyPass` work both via explicit
// workbench injection and via `discoverPasses()` with zero duplicated lookup logic.
import type { FrameContext, RenderPass } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { HifiAtmosphereResources } from './tiers.ts';

export interface HifiAtmosphereSource {
  readonly name?: string;
  readonly resources: HifiAtmosphereResources | null;
}

export class HifiPrepareResolver {
  readonly #explicit: HifiAtmosphereSource | null;
  #cached: (HifiAtmosphereSource & RenderPass) | null = null;
  #cachedIdx = -1;

  constructor(explicit?: HifiAtmosphereSource) {
    this.#explicit = explicit ?? null;
  }

  /** Returns live `HifiAtmosphereResources` from the explicit source or `ctx.passes`. */
  resources(ctx: FrameContext): HifiAtmosphereResources | null {
    if (this.#explicit) return this.#explicit.resources;
    const passes = (ctx as Partial<HifiFrameContext>).passes;
    if (!passes) return null;
    if (this.#cachedIdx >= 0 && passes[this.#cachedIdx] === this.#cached) {
      return this.#cached?.resources ?? null;
    }
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p?.name === 'atmosphere-hifi') {
        const source = p as unknown as HifiAtmosphereSource & RenderPass;
        this.#cached = source;
        this.#cachedIdx = i;
        return source.resources;
      }
    }
    this.#cached = null;
    this.#cachedIdx = -1;
    return null;
  }

  /** Clears auto-resolved pass cache on destroy / device teardown. */
  reset(): void {
    this.#cached = null;
    this.#cachedIdx = -1;
  }
}
