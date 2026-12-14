import type { VolumeBrushOp } from '@arcward/worldgen';
import type { SharedEditOpInput, SharedEditOverlayEntry } from '../shared-edits/types.ts';

export function digCommand(op: VolumeBrushOp): SharedEditOpInput {
  return {
    kind: 'dig',
    action: op.kind === 'dig' ? 'carve' : op.kind,
    entityId: crypto.randomUUID(),
    payload: {
      pos: op.centre,
      radiusM: op.radiusM,
      strength: op.strength,
      ...(op.kind === 'flatten' ? { targetHM: op.targetHM } : {}),
    },
  };
}

// The shared protocol stores smooth as a flatten and has no fill material:
// use the same ring rock on every page, not the receiving player's tool.
export function sharedBrush(op: SharedEditOverlayEntry, rock: number): VolumeBrushOp | null {
  const p = op.payload;
  if (op.kind !== 'dig' || !('radiusM' in p) || !p.radiusM) return null;
  const brush = { centre: p.pos, radiusM: p.radiusM, strength: p.strength };
  switch (op.action) {
    case 'carve':
      return { ...brush, kind: 'dig' };
    case 'fill':
      return { ...brush, kind: 'fill', material: rock };
    case 'flatten':
      return { ...brush, kind: 'flatten', targetHM: p.targetHM ?? p.pos.h };
    default:
      return null;
  }
}
