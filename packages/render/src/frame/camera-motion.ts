// Shared camera-motion detection, reactive-mask blend state, and lazy pipeline helpers for
// passes that update `motion` (`rg16float`) / `reactiveView` (`r8unorm`) post-color (#6280).
import type { FrameContext, RingSpec } from '@arcward/core';

/** Monotonic max blend for `r8unorm` reactive mask targets across translucent passes. */
export const REACTIVE_MAX_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
};

export interface MotionReactivePass {
  readonly order: number;
  encodeMotionReactive?(ctx: FrameContext): void;
}

/**
 * Tracks camera pose & viewport across frames with zero heap allocations so passes only
 * encode extra `motionTex` updates when the camera actually moved or rotated (#6280).
 */
export class CameraPoseTracker {
  #hasPrev = false;
  #prevRing: RingSpec | null = null;
  #prevTs0 = 0;
  #prevS = 0;
  #prevU = 0;
  #prevH = 0;
  #prevYaw = 0;
  #prevPitch = 0;
  #prevFov = 0;
  #prevW = 0;
  #prevHpx = 0;
  #prevExtra = 0;

  reset(): void {
    this.#hasPrev = false;
  }

  /** Returns `true` on initial frame or when pose/viewport/`extra` changed since the prior call. */
  shouldUpdateMotion(ctx: FrameContext, extra = 0): boolean {
    const v = ctx.view;
    const t = ctx.targets as { internalWidth?: number; internalHeight?: number } | undefined;
    const w = t?.internalWidth ?? ctx.width;
    const hpx = t?.internalHeight ?? ctx.height;
    const ts0 = v?.ts0 ?? 0;
    const s = v?.s ?? 0;
    const u = v?.u ?? 0;
    const h = v?.h ?? 0;
    const yaw = v?.yaw ?? 0;
    const pitch = v?.pitch ?? 0;
    const fov = v?.fovRad ?? 0;
    const ring = ctx.ring ?? null;

    const changed =
      !this.#hasPrev ||
      ring !== this.#prevRing ||
      w !== this.#prevW ||
      hpx !== this.#prevHpx ||
      ts0 !== this.#prevTs0 ||
      Math.abs(s - this.#prevS) > 1e-5 ||
      Math.abs(u - this.#prevU) > 1e-5 ||
      Math.abs(h - this.#prevH) > 1e-5 ||
      Math.abs(yaw - this.#prevYaw) > 1e-6 ||
      Math.abs(pitch - this.#prevPitch) > 1e-6 ||
      Math.abs(fov - this.#prevFov) > 1e-6 ||
      Math.abs(extra - this.#prevExtra) > 1e-4;

    this.#hasPrev = true;
    this.#prevRing = ring;
    this.#prevTs0 = ts0;
    this.#prevS = s;
    this.#prevU = u;
    this.#prevH = h;
    this.#prevYaw = yaw;
    this.#prevPitch = pitch;
    this.#prevFov = fov;
    this.#prevW = w;
    this.#prevHpx = hpx;
    this.#prevExtra = extra;
    return changed;
  }
}

/** Resolves an optional pipeline slot lazily, preferring non-blocking async compilation. */
export function resolveLazyRenderPipeline(
  device: GPUDevice,
  cache: Array<GPURenderPipeline | null>,
  pending: Uint8Array,
  slot: number,
  pendingSet: Set<Promise<void>>,
  isAlive: () => boolean,
  makeDesc: () => GPURenderPipelineDescriptor | null,
): GPURenderPipeline | null {
  const cached = cache[slot];
  if (cached) return cached;
  if (pending[slot]) return null;
  const desc = makeDesc();
  if (!desc) return null;
  if (typeof device.createRenderPipelineAsync === 'function') {
    pending[slot] = 1;
    const p = device
      .createRenderPipelineAsync(desc)
      .then(
        (pipe) => {
          pending[slot] = 0;
          if (isAlive()) cache[slot] = pipe;
        },
        () => {
          pending[slot] = 0;
        },
      )
      .finally(() => {
        pendingSet.delete(p);
      });
    pendingSet.add(p);
    return null;
  }
  if (typeof device.createRenderPipeline !== 'function') return null;
  try {
    const pipe = device.createRenderPipeline(desc);
    cache[slot] = pipe;
    return pipe;
  } catch {
    return null;
  }
}
