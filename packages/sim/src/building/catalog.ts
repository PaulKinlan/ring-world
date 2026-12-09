// Deterministic modular building part specifications (#1370, `10-digging-and-building.md`).
import {
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  type BuildingPartKind,
  type BuildingPartSpec,
} from './types.ts';

export const BUILDING_PART_SPECS: Readonly<Record<BuildingPartKind, BuildingPartSpec>> =
  Object.freeze({
    'timber-beam': Object.freeze({
      kind: 'timber-beam',
      kindId: BUILDING_PART_KIND_ID['timber-beam'],
      label: 'Timber Frame Beam',
      sizeS: 2.0,
      sizeU: 0.35,
      heightM: 1.5,
      wallSupport: true,
      roofCover: false,
      shelterAnchor: false,
    }),
    'stone-wall': Object.freeze({
      kind: 'stone-wall',
      kindId: BUILDING_PART_KIND_ID['stone-wall'],
      label: 'Dressed Stone Wall',
      sizeS: 2.0,
      sizeU: 0.45,
      heightM: 2.4,
      wallSupport: true,
      roofCover: false,
      shelterAnchor: false,
    }),
    'roof-slate': Object.freeze({
      kind: 'roof-slate',
      kindId: BUILDING_PART_KIND_ID['roof-slate'],
      label: 'Provincial Roof Slate',
      sizeS: 2.4,
      sizeU: 2.4,
      heightM: 0.25,
      wallSupport: false,
      roofCover: true,
      shelterAnchor: false,
    }),
    'alloy-strut': Object.freeze({
      kind: 'alloy-strut',
      kindId: BUILDING_PART_KIND_ID['alloy-strut'],
      label: 'Builder Alloy Strut',
      sizeS: 0.4,
      sizeU: 0.4,
      heightM: 3.0,
      wallSupport: true,
      roofCover: false,
      shelterAnchor: false,
    }),
    'shelter-beacon': Object.freeze({
      kind: 'shelter-beacon',
      kindId: BUILDING_PART_KIND_ID['shelter-beacon'],
      label: 'Shelter Respawn Beacon',
      sizeS: 0.8,
      sizeU: 0.8,
      heightM: 1.8,
      wallSupport: false,
      roofCover: false,
      shelterAnchor: true,
    }),
  });

const VALID_PART_SET = new Set<string>(BUILDING_PART_KINDS);

export function isValidBuildingPartKind(raw: unknown): raw is BuildingPartKind {
  return typeof raw === 'string' && VALID_PART_SET.has(raw);
}

/** Returns immutable catalog metadata for a validated part kind, throwing on unknown/prototype keys. */
export function getBuildingPartSpec(kind: BuildingPartKind): BuildingPartSpec {
  if (!isValidBuildingPartKind(kind)) {
    throw new RangeError(`sim/building: unknown part kind ${String(kind)}`);
  }
  return BUILDING_PART_SPECS[kind];
}
