import type { RingPos } from '@arcward/core';
import type { ApplyDigOutcome, DigBrushKind } from '@arcward/sim';

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function emitEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

export function formatOutcomeMessage(kind: DigBrushKind, outcome: ApplyDigOutcome): string {
  if (outcome.applied) {
    const verb =
      kind === 'dig'
        ? 'Excavated'
        : kind === 'fill'
          ? 'Filled'
          : kind === 'flatten'
            ? 'Flattened'
            : 'Smoothed';
    const chunkCount = outcome.dirtyChunks.length;
    const base = `${verb} ${chunkCount} ${chunkCount === 1 ? 'chunk' : 'chunks'}`;
    return outcome.result?.hitFoundation
      ? `${base} (reached unbreakable ring foundation).`
      : `${base}.`;
  }
  switch (outcome.reason) {
    case 'no-hit':
      return 'No terrain within 16 m reach.';
    case 'out-of-reach':
      return 'Target is out of 16 m reach.';
    case 'cadence':
      return 'Brush cooling down.';
    case 'no-change':
      return outcome.result?.hitFoundation
        ? 'Blocked by unbreakable ring foundation.'
        : 'No terrain change at target.';
    case 'no-ring':
      return 'Waiting for ring to finish loading.';
    case 'disabled':
      return 'Digging is disabled.';
    default:
      return 'Dig edit skipped.';
  }
}
