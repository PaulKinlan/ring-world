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
import { CascadeShadowPart } from './cascade-part.ts';
import { HeightfieldPart } from './heightfield.ts';
import type { ShadowPart } from './part.ts';
import { ShadowResources } from './resources.ts';

export const flag = 'render-shadows';

export class ShadowsPass implements RenderPass {
  readonly name = 'shadows';
  readonly order = PASS_ORDER.shadows;
  /** The terrain shadow. Give it the terrain heights with `heightfield.setTerrainSource(...)`. */
  readonly heightfield: HeightfieldPart;
  /** The cascaded shadow maps. Casters come from `registerShadowCaster` (casters.ts). */
  readonly cascades: CascadeShadowPart;
  readonly #parts: ShadowPart[];
  #resources: ShadowResources | null = null;

  constructor(heightfield = new HeightfieldPart(), cascades = new CascadeShadowPart()) {
    this.heightfield = heightfield;
    this.cascades = cascades;
    this.#parts = [heightfield, cascades];
  }

  /** What lit passes bind to call `shadowAt`. Null before `init`. */
  get resources(): ShadowResources | null {
    return this.#resources;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const resources = ShadowResources.for(device);
    this.#resources = resources;
    for (const p of this.#parts) await p.init(device, ring, resources);
  }

  setRing(ring: RingSpec): void {
    for (const p of this.#parts) p.setRing(ring);
  }

  encode(ctx: FrameContext): void {
    const resources = this.#resources;
    if (!resources) return;
    const parts = this.#parts;
    for (let i = 0; i < parts.length; i++) (parts[i] as ShadowPart).encode(ctx, resources);
    resources.flush();
  }

  destroy(): void {
    for (const p of this.#parts) p.destroy();
    this.#resources?.destroy();
    this.#resources = null;
  }
}

const factory: RenderPassFactory = () => new ShadowsPass();
export default factory;
