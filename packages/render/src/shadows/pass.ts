// The shadow pass (order 50, before anything is lit): terrain self-shadowing from the
// height field and cascaded shadow maps for trees, props and structures. It draws
// nothing to the screen; it fills what `shadowAt(...)` reads (shadow-at.wgsl).
//
// Behind `?flags=render-shadows` until the lit passes call `shadowAt` (task
// render-hifi-integration adds the include to terrain, trees and ground cover).
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { PASS_ORDER_SHADOWS } from './contract.ts';
import { HeightfieldPart } from './heightfield.ts';
import type { ShadowPart } from './part.ts';
import { ShadowResources } from './resources.ts';

export const flag = 'render-shadows';

export class ShadowsPass implements RenderPass {
  readonly name = 'shadows';
  readonly order = PASS_ORDER_SHADOWS;
  /** The terrain shadow. Give it the terrain heights with `heightfield.setTerrainSource(...)`. */
  readonly heightfield: HeightfieldPart;
  readonly #parts: ShadowPart[];
  #resources: ShadowResources | null = null;

  constructor(heightfield = new HeightfieldPart(), more: readonly ShadowPart[] = []) {
    this.heightfield = heightfield;
    this.#parts = [heightfield, ...more];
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
