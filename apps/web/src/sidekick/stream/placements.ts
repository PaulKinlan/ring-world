import {
  BLUEPRINT_MAX_PARTS,
  type BuildJob,
  type RingKey,
  type SidekickBuildCaptureRequest,
} from '@arcward/core';

export type JobIdentity = Pick<BuildJob, 'ownerId' | 'sidekick' | 'id' | 'taskId'>;
type Sphere = SidekickBuildCaptureRequest['parts'][number];

/** From the trusted placement applier, never from the streamed blueprint. */
export interface PlacementReceipt extends JobIdentity {
  readonly ringKey: RingKey;
  readonly parts: readonly (Sphere & { readonly partId: number })[];
  readonly removedPartIds?: readonly number[];
}

export type CaptureFor = (
  current: JobIdentity & Pick<BuildJob, 'phase' | 'partsPlaced'>,
  ringKey: RingKey,
) => Omit<SidekickBuildCaptureRequest, 'id'> | null;

/** One ledger per stream. Missing provenance disables capture, not job progress or undo. */
export function trackPlacements(job: JobIdentity, ringKey?: RingKey, signal?: AbortSignal) {
  const { ownerId, sidekick, id, taskId } = job;
  const matches = (other: JobIdentity) =>
    other.id === id &&
    other.ownerId === ownerId &&
    other.sidekick === sidekick &&
    other.taskId === taskId;
  const parts = new Map<number, Sphere>();
  let valid = Boolean(ringKey);
  let cumulative = 0;

  function add(count: number, receipt?: PlacementReceipt) {
    if (!valid) return;
    if (
      !receipt ||
      receipt.ringKey !== ringKey ||
      !matches(receipt) ||
      receipt.parts.length !== count
    ) {
      valid = false;
      return;
    }
    for (const removed of receipt.removedPartIds ?? []) parts.delete(removed);
    if (parts.size + count > BLUEPRINT_MAX_PARTS) {
      valid = false;
      return;
    }
    cumulative += count;
    for (const { partId, ts0, s, u, h, radius } of receipt.parts) {
      if (
        !Number.isSafeInteger(partId) ||
        parts.has(partId) ||
        !Number.isSafeInteger(ts0) ||
        ![s, u, h, radius].every(Number.isFinite) ||
        radius <= 0
      ) {
        valid = false;
        return;
      }
      parts.set(partId, { ts0, s, u, h, radius });
    }
  }

  const captureFor: CaptureFor = (current, key) => {
    if (
      !valid ||
      signal?.aborted ||
      key !== ringKey ||
      !matches(current) ||
      (current.phase !== 'checking' && current.phase !== 'done') ||
      !parts.size ||
      cumulative !== current.partsPlaced
    )
      return null;
    return {
      ringKey: key,
      // The card counts all placements; the camera frames only surviving parts.
      job: { id, phase: current.phase, partsPlaced: parts.size },
      parts: Array.from(parts.values(), (part) => ({ ...part })),
    };
  };
  return { add, captureFor };
}
