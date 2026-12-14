// Tracks frame-to-frame coalesced GPU host -> joined pass membership without per-frame
// allocations on steady state and publishes topology changes to RendererStats & @arcward/obs (#5746).
import { obs } from '@arcward/obs';
import type { ColorPassCoalescer } from './coalesce.ts';

/** Obs event emitted when coalesced GPU host -> joined pass membership changes. */
export const COALESCED_GPU_PASSES_EVENT = 'render.gpu_coalesced';

/** Map from host pass name (whose `gpu.<host>` timer ran) -> downstream joined pass names. */
export type CoalescedGpuGroups = Record<string, string[]>;

const PERIODIC_REFRESH_FRAMES = 300;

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
 * Change-gated publisher for coalesced GPU render-pass membership.
 * Steady-state frames with unchanged topology perform zero object or event allocations.
 */
export class CoalescedGpuTelemetry {
  #lastSignature = '';
  #lastPeriodicFrame = -1;
  #lastGroups: CoalescedGpuGroups = {};

  /** Updates `statsTarget.coalescedGpuPasses` and emits `render.gpu_coalesced` on changes or periodic refresh. */
  update(
    coalescer: ColorPassCoalescer,
    frameIndex: number,
    statsTarget: { coalescedGpuPasses?: CoalescedGpuGroups },
  ): void {
    const count = coalescer.activeGroupCount;
    if (count === 0 && this.#lastSignature === '') return;

    const sig = buildCoalescedSignature(coalescer);
    if (sig !== this.#lastSignature) {
      const groups = sig.length > 0 ? snapshotCoalescedGroups(coalescer) : {};
      this.#lastSignature = sig;
      this.#lastGroups = groups;
      this.#lastPeriodicFrame = frameIndex;
      statsTarget.coalescedGpuPasses = groups;
      obs.event(COALESCED_GPU_PASSES_EVENT, { groups });
      return;
    }

    if (sig.length > 0 && frameIndex - this.#lastPeriodicFrame >= PERIODIC_REFRESH_FRAMES) {
      this.#lastPeriodicFrame = frameIndex;
      obs.event(COALESCED_GPU_PASSES_EVENT, { groups: this.#lastGroups });
    }
  }

  /** Clears cached topology state on renderer teardown or device loss. */
  reset(statsTarget?: { coalescedGpuPasses?: CoalescedGpuGroups }): void {
    this.#lastSignature = '';
    this.#lastPeriodicFrame = -1;
    this.#lastGroups = {};
    if (statsTarget) statsTarget.coalescedGpuPasses = {};
  }
}
