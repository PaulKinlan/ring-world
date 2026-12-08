// The shadow pass (pass.ts, order 50) is made of parts that each own one kind of shadow:
// the height-field terrain shadow and the cascaded shadow maps. A part fills its fields
// of the shared uniform block and hands its texture to ShadowResources.
import type { FrameContext, RingSpec } from '@arcward/core';
import type { ShadowResources } from './resources.ts';

export interface ShadowPart {
  readonly name: string;
  init(device: GPUDevice, ring: RingSpec, resources: ShadowResources): Promise<void> | void;
  setRing(ring: RingSpec): void;
  /**
   * Once a frame, before any lit pass. Encode on `ctx.encoder`, write this part's fields
   * of `resources.uniformData` and call `resources.markDirty()`. Allocates nothing.
   */
  encode(ctx: FrameContext, resources: ShadowResources): void;
  destroy(): void;
}
