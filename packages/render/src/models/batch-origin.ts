import {
  deltaPosS,
  MODEL_INSTANCE_FIELD as F,
  MODEL_INSTANCE_STRIDE,
  type RingPos,
} from '@arcward/core';

/** Only the world prefix moves relative to the eye; a trailing chase hull does not. */
export type BatchOrigin = RingPos & { worldCount: number };

export class WorldOffsets {
  #positions = new Float32Array(0);
  #origin: BatchOrigin | undefined;

  capture(packed: Float32Array, count: number, origin?: BatchOrigin): void {
    this.#origin = undefined;
    if (
      !origin ||
      !Number.isInteger(origin.worldCount) ||
      origin.worldCount <= 0 ||
      origin.worldCount > count
    )
      return;
    this.#origin = { ...origin };
    const length = origin.worldCount * 3;
    if (this.#positions.length < length) this.#positions = new Float32Array(length);
    for (let i = 0, j = 0; j < length; i += MODEL_INSTANCE_STRIDE, j += 3) {
      this.#positions[j] = packed[i + F.x] as number;
      this.#positions[j + 1] = packed[i + F.y] as number;
      this.#positions[j + 2] = packed[i + F.z] as number;
    }
  }

  /** Start from the original offsets, never accumulate rounded frame deltas. */
  rebase(out: Float32Array, view: RingPos, circumferenceM: number): void {
    const origin = this.#origin;
    if (!origin) return;
    const dx = deltaPosS(view, origin, circumferenceM);
    const dy = origin.u - view.u;
    const dz = origin.h - view.h;
    for (let i = 0, j = 0; j < origin.worldCount * 3; i += MODEL_INSTANCE_STRIDE, j += 3) {
      out[i + F.x] = (this.#positions[j] as number) + dx;
      out[i + F.y] = (this.#positions[j + 1] as number) + dy;
      out[i + F.z] = (this.#positions[j + 2] as number) + dz;
    }
  }
}
