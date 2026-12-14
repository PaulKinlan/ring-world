import type {
  BuildMaterial,
  BuildPartKind,
  SharedEditOpInput,
  SharedEditOverlayEntry,
} from '../shared-edits/types.ts';
import { chunkAndRegionForPos } from '../shared-edits/types.ts';
import {
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  type BuildingPartKind,
  type BuildingPartRecord,
} from './types.ts';

// The collector describes geometry + material separately; the player kit has
// five combined meshes. Keep every kit piece round-trippable.
const wireParts: Record<BuildingPartKind, [BuildPartKind, BuildMaterial]> = {
  'timber-beam': ['pillar', 'timber'],
  'stone-wall': ['wall', 'stone'],
  'roof-slate': ['roof', 'basalt'],
  'alloy-strut': ['pillar', 'alloy'],
  'shelter-beacon': ['beacon-mount', 'alloy'],
};

function mesh(part: BuildPartKind, material: BuildMaterial): BuildingPartKind {
  switch (part) {
    case 'beacon-mount':
      return 'shelter-beacon';
    case 'floor':
    case 'roof':
    case 'foundation':
      return 'roof-slate';
    case 'pillar':
      return material === 'alloy' ? 'alloy-strut' : 'timber-beam';
    default:
      return 'stone-wall';
  }
}

export function placeCommand(entityId: string, rec: BuildingPartRecord): SharedEditOpInput {
  const [partKind, material] = wireParts[rec.kind];
  return {
    kind: 'build',
    action: 'place',
    entityId,
    payload: { pos: rec.pos, partKind, material, yawDeg: (rec.yawRad * 180) / Math.PI },
  };
}

export function removeCommand(
  entityId: string,
  rec: BuildingPartRecord,
  circumference: number,
): SharedEditOpInput {
  return {
    kind: 'build',
    action: 'remove',
    entityId,
    payload: {},
    ...chunkAndRegionForPos(rec.pos, circumference),
  };
}

/** Numeric instance ids stay local, even when another player picked the same sequence number. */
export function projectParts(
  ops: readonly SharedEditOverlayEntry[],
  ids: Map<string, number>,
  allocate: () => number,
): BuildingPartRecord[] {
  const latest = new Map<string, SharedEditOverlayEntry>();
  for (const op of ops) {
    if (op.kind !== 'build') continue;
    latest.delete(op.entityId);
    if (op.action === 'place') latest.set(op.entityId, op);
  }
  const parts: BuildingPartRecord[] = [];
  for (const op of Array.from(latest.values()).slice(-BUILDING_MAX_PARTS)) {
    const p = op.payload;
    if (!('partKind' in p) || !p.partKind) continue;
    const kind = mesh(p.partKind, p.material);
    const id = ids.get(op.entityId) ?? allocate();
    ids.set(op.entityId, id);
    parts.push({
      id,
      kind,
      kindId: BUILDING_PART_KIND_ID[kind],
      pos: p.pos,
      yawRad: (p.yawDeg * Math.PI) / 180,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: id,
      createdTick: 0,
      author: op.authorId,
      authorKind: op.authorKind,
    });
  }
  for (const entity of ids.keys()) if (!latest.has(entity)) ids.delete(entity);
  return parts;
}
