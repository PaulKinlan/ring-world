import type { VolumeBrushOp } from '@arcward/worldgen';
import type { SharedEditOpInput, SharedEditOverlayEntry } from '../shared-edits/types.ts';

// An empty id cannot match a wire op. Force replay for rounded strengths,
// non-rock fill and smooth → flatten, rather than keeping a divergent volume.
export function optimisticBrushId(
  op: VolumeBrushOp,
  entry: SharedEditOverlayEntry,
  rock: number,
): string {
  const canonical = sharedBrush(entry, rock);
  if (!canonical || canonical.radiusM !== op.radiusM || canonical.strength !== op.strength)
    return '';
  if (op.kind === 'fill' && (canonical.kind !== 'fill' || canonical.material !== op.material))
    return '';
  if (op.kind === 'flatten' && (canonical.kind !== 'flatten' || canonical.targetHM !== op.targetHM))
    return '';
  return op.kind === canonical.kind ? entry.clientOpId : '';
}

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
