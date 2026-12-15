// Tracks frame-to-frame coalesced GPU host -> joined pass membership without per-frame
// allocations on steady state and publishes topology changes to RendererStats & @arcward/obs (#5746).
import { obs } from '@arcward/obs';
import type { ColorPassCoalescer } from './coalesce.ts';

/** Obs event emitted when coalesced GPU host -> joined pass membership changes. */
export const COALESCED_GPU_PASSES_EVENT = 'render.gpu_coalesced';

/** Map from host pass name (whose `gpu.<host>` timer ran) -> downstream joined pass names. */
export type CoalescedGpuGroups = Record<string, string[]>;

/** Minimum frame interval between non-empty coalesced topology obs emissions (~10 s at 60 fps). */
export const MIN_OBS_EMIT_INTERVAL_FRAMES = 600;

/** Steady-state periodic refresh interval for coalesced topology obs emissions (~60 s at 60 fps). */
export const PERIODIC_REFRESH_FRAMES = 3600;

function buildCoalescedSignature(coalescer: ColorPassCoalescer): string {
  const count = coalescer.activeGroupCount;
  if (count <= 0) return '';
  let sig = '';
  for (let i = 0; i < count; i++) {
    const joinedCount = coalescer.groupJoinedCountAt(i);
    if (joinedCount <= 0) continue;
    if (sig.length > 0) sig += ';';
    sig += `${coalescer.groupHostAt(i)}:`;
    for (let j = 0; j < joinedCount; j++) {
      if (j > 0) sig += ',';
      sig += coalescer.groupJoinedAt(i, j);
    }
  }
  return sig;
}

function snapshotCoalescedGroups(coalescer: ColorPassCoalescer): CoalescedGpuGroups {
  const groups: CoalescedGpuGroups = {};
  const count = coalescer.activeGroupCount;
  for (let i = 0; i < count; i++) {
    const joinedCount = coalescer.groupJoinedCountAt(i);
    if (joinedCount <= 0) continue;
    const host = coalescer.groupHostAt(i);
    const joined: string[] = new Array(joinedCount);
    for (let j = 0; j < joinedCount; j++) {
      joined[j] = coalescer.groupJoinedAt(i, j);
    }
    groups[host] = joined;
  }
  return groups;
}

/**
 * Change-gated, cooldown-throttled publisher for coalesced GPU render-pass membership.
 * Updates `statsTarget.coalescedGpuPasses` immediately on every topology change while
 * rate-limiting non-empty `render.gpu_coalesced` obs events to avoid D1 event spam under
 * frustum-culling oscillations. Steady-state frames perform zero object allocations.
 */
export class CoalescedGpuTelemetry {
  #lastSignature = '';
  #lastObsSignature = '';
  #lastObsFrame = -1;
  #dirtyObs = false;
  #lastGroups: CoalescedGpuGroups = {};

  /** Updates `statsTarget.coalescedGpuPasses` and emits `render.gpu_coalesced` with trailing-edge rate limiting. */
  update(
    coalescer: ColorPassCoalescer,
    frameIndex: number,
    statsTarget: { coalescedGpuPasses?: CoalescedGpuGroups },
  ): void {
    const count = coalescer.activeGroupCount;
    if (count === 0 && this.#lastSignature === '') return;

    const prevSig = this.#lastSignature;
    const sig = buildCoalescedSignature(coalescer);
    if (sig !== prevSig) {
      const groups = sig.length > 0 ? snapshotCoalescedGroups(coalescer) : {};
      this.#lastSignature = sig;
      this.#lastGroups = groups;
      statsTarget.coalescedGpuPasses = groups;

      const shouldEmitNow =
        prevSig === '' ||
        sig === '' ||
        this.#lastObsFrame < 0 ||
        frameIndex - this.#lastObsFrame >= MIN_OBS_EMIT_INTERVAL_FRAMES;

      if (shouldEmitNow) {
        this.#lastObsFrame = frameIndex;
        this.#lastObsSignature = sig;
        this.#dirtyObs = false;
        obs.event(COALESCED_GPU_PASSES_EVENT, { groups });
      } else {
        this.#dirtyObs = sig !== this.#lastObsSignature;
      }
      return;
    }

    if (
      sig.length > 0 &&
      ((this.#dirtyObs && frameIndex - this.#lastObsFrame >= MIN_OBS_EMIT_INTERVAL_FRAMES) ||
        frameIndex - this.#lastObsFrame >= PERIODIC_REFRESH_FRAMES)
    ) {
      this.#lastObsFrame = frameIndex;
      this.#lastObsSignature = sig;
      this.#dirtyObs = false;
      obs.event(COALESCED_GPU_PASSES_EVENT, { groups: this.#lastGroups });
    }
  }

  /** Clears cached topology state on renderer teardown or device loss. */
  reset(statsTarget?: { coalescedGpuPasses?: CoalescedGpuGroups }): void {
    this.#lastSignature = '';
    this.#lastObsSignature = '';
    this.#lastObsFrame = -1;
    this.#dirtyObs = false;
    this.#lastGroups = {};
    if (statsTarget) statsTarget.coalescedGpuPasses = {};
  }
}
