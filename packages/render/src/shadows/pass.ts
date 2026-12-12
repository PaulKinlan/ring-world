// The shadow pass (order 50, before anything is lit): terrain self-shadowing from the
// height field and cascaded shadow maps for trees, props and structures. It draws
// nothing to the screen; it fills what `shadowAt(...)` reads (shadow-at.wgsl).
//
// Behind `?flags=render-shadows` until the lit passes call `shadowAt` (task
// render-hifi-integration adds the include to terrain, trees and ground cover).
import {
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import type { TerrainTileSource } from '../terrain/pass.ts';
import { CascadeShadowPart } from './cascade-part.ts';
import { HeightfieldPart } from './heightfield.ts';
import type { ShadowPart } from './part.ts';
import { ShadowResources } from './resources.ts';
import { frameStarAt, type Star } from './star.ts';
import { TerrainTileSourceAdapter } from './terrain-source.ts';

export const flag = 'render-shadows';

function findTerrainTileSource(
  passes: readonly RenderPass[] | undefined,
): TerrainTileSource | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as { terrainTileSource?: TerrainTileSource | null } | undefined;
    if (p && 'terrainTileSource' in p) return p.terrainTileSource ?? null;
  }
  return null;
}

export class ShadowsPass implements RenderPass {
  readonly name = 'shadows';
  readonly order = PASS_ORDER.shadows;
  /** The terrain shadow. Give it the terrain heights with `heightfield.setTerrainSource(...)`. */
  readonly heightfield: HeightfieldPart;
  /** The cascaded shadow maps. Casters come from `registerShadowCaster` (casters.ts). */
  readonly cascades: CascadeShadowPart;
  readonly #parts: ShadowPart[];
  #resources: ShadowResources | null = null;
  #autoTileSource: TerrainTileSource | null = null;
  #autoAdapter: TerrainTileSourceAdapter | null = null;
  #initToken = 0;
  #destroyed = false;

  /** True under `?flags=cylinder-light-sources` (set by `setRenderFlags`); read by the default parts' star. */
  #cylinderSources = false;
  /**
   * The star the default parts cast from: the frame light (`frameStarAt`), the same selection the
   * renderer's `lightFill` makes, so shadows line up with `frame.sunDir` on a source-lit cylinder.
   */
  readonly #frameStar = (ctx: FrameContext, out: Star): Star =>
    frameStarAt(ctx, out, this.#cylinderSources);

  /** Parts passed in keep the star source they were built with; the defaults read `#frameStar`. */
  constructor(heightfield?: HeightfieldPart, cascades?: CascadeShadowPart) {
    this.heightfield = heightfield ?? new HeightfieldPart(this.#frameStar);
    this.cascades = cascades ?? new CascadeShadowPart({ star: this.#frameStar });
    this.#parts = [this.heightfield, this.cascades];
  }

  /** Renderer hook: the frame light comes from a closed cylinder's sources under the flag. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  /** True when the default parts cast from a closed cylinder's own sources (the flag is on). */
  get cylinderLightSources(): boolean {
    return this.#cylinderSources;
  }

  /** What lit passes bind to call `shadowAt`. Null before `init`. */
  get resources(): ShadowResources | null {
    return this.#resources;
  }

  /** True when the height-field shadow march uses WebGPU `shader-f16` visibility math. */
  get usingF16(): boolean {
    return this.heightfield.usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.heightfield.lastUsedF16;
  }

  /** Byte count uploaded by the most recent `ShadowResources.flush()` call (`0` when unchanged). */
  get lastUploadedBytes(): number {
    return this.#resources?.lastUploadedBytes ?? 0;
  }

  /** True when stationary far cascades stay locked without cadence re-draws (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.cascades.reducedMotion;
  }

  /** Toggles stationary far-cascade temporal lock (`prefers-reduced-motion`). */
  setReducedMotion(enabled: boolean): void {
    this.cascades.setReducedMotion(enabled);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    const prev = this.#resources;
    const resources = ShadowResources.acquire(device);
    this.#resources = null;
    for (const p of this.#parts) p.destroy();
    this.#autoTileSource = null;
    this.#autoAdapter = null;
    if (prev) {
      prev.setCascadeMap(null);
      prev.setHfShadow(null);
      prev.setContactShadow(null);
      prev.release();
      if (!prev.destroyed) prev.flush();
    }
    const initialized: ShadowPart[] = [];
    try {
      for (const p of this.#parts) {
        await p.init(device, ring, resources);
        initialized.push(p);
        if (this.#initToken !== token) {
          if (this.#destroyed) {
            for (let i = initialized.length - 1; i >= 0; i--) {
              (initialized[i] as ShadowPart).destroy();
            }
          }
          resources.release();
          return;
        }
      }
    } catch (err) {
      if (this.#initToken === token || this.#destroyed) {
        for (let i = initialized.length - 1; i >= 0; i--) {
          (initialized[i] as ShadowPart).destroy();
        }
      }
      resources.release();
      throw err;
    }
    this.#resources = resources;
  }

  setRing(ring: RingSpec): void {
    for (const p of this.#parts) p.setRing(ring);
  }

  encode(ctx: FrameContext): void {
    const resources = this.#resources;
    if (!resources || resources.destroyed || !ctx?.encoder || !ctx.view || !ctx.ring) return;
    const current = this.heightfield.terrainSource;
    if (current === null || current === this.#autoAdapter) {
      const tileSource = findTerrainTileSource((ctx as HifiFrameContext).passes);
      if (tileSource !== this.#autoTileSource) {
        this.#autoTileSource = tileSource;
        this.#autoAdapter = tileSource ? new TerrainTileSourceAdapter(tileSource) : null;
        this.heightfield.setTerrainSource(this.#autoAdapter);
      }
    }
    const parts = this.#parts;
    for (let i = 0; i < parts.length; i++) (parts[i] as ShadowPart).encode(ctx, resources);
    resources.flush();
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    for (const p of this.#parts) p.destroy();
    this.#autoTileSource = null;
    this.#autoAdapter = null;
    const resources = this.#resources;
    this.#resources = null;
    if (resources) {
      resources.setCascadeMap(null);
      resources.setHfShadow(null);
      resources.setContactShadow(null);
      resources.release();
      if (!resources.destroyed) resources.flush();
    }
  }
}

const factory: RenderPassFactory = () => new ShadowsPass();
export default factory;
