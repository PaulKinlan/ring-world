// Deterministic modular building part specifications (#1370, `10-digging-and-building.md`).
import {
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  type BuildingPartKind,
  type BuildingPartSpec,
} from './types.ts';

const materials = Object.freeze(['Original', 'Verdigris', 'Red sandstone']);

function part(
  kind: BuildingPartKind,
  label: string,
  sizeS: number,
  sizeU: number,
  heightM: number,
): BuildingPartSpec {
  return Object.freeze({
    kind,
    kindId: BUILDING_PART_KIND_ID[kind],
    label,
    sizeS,
    sizeU,
    heightM,
    materials,
    wallSupport: false,
    roofCover: false,
    shelterAnchor: false,
  });
}

export function isValidBuildingMaterial(
  kind: BuildingPartKind,
  mat: unknown,
): mat is number | undefined {
  return (
    mat === undefined ||
    (typeof mat === 'number' &&
      Number.isInteger(mat) &&
      mat >= 0 &&
      mat < getBuildingPartSpec(kind).materials.length)
  );
}

export const BUILDING_PART_SPECS: Readonly<Record<BuildingPartKind, BuildingPartSpec>> =
  Object.freeze({
    'timber-beam': Object.freeze({
      kind: 'timber-beam',
      materials,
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
      materials,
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
      materials,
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
      materials,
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
      materials,
      kindId: BUILDING_PART_KIND_ID['shelter-beacon'],
      label: 'Shelter Respawn Beacon',
      sizeS: 0.8,
      sizeU: 0.8,
      heightM: 1.8,
      wallSupport: false,
      roofCover: false,
      shelterAnchor: true,
    }),
    floor: part('floor', 'Floor', 2, 2, 0.18),
    stair: part('stair', 'Stair', 2, 2, 1.5),
    'door-frame': part('door-frame', 'Door Frame', 2, 0.36, 2.4),
    'window-wall': part('window-wall', 'Window Wall', 2, 0.4, 2.4),
    arch: part('arch', 'Arch', 2, 0.45, 2.4),
    post: part('post', 'Post', 0.36, 0.36, 2.4),
    fence: part('fence', 'Fence', 2, 0.24, 1.2),
    railing: part('railing', 'Railing', 2, 0.18, 1),
    'bridge-deck': part('bridge-deck', 'Bridge Deck', 2, 2, 0.32),
    lamp: part('lamp', 'Lamp', 0.5, 0.5, 1.8),
    'roof-ridge': part('roof-ridge', 'Roof Ridge', 2, 0.6, 0.36),
    ramp: part('ramp', 'Ramp', 2, 2, 1.5),
    column: part('column', 'Column', 0.7, 0.7, 3),
    platform: part('platform', 'Platform', 2, 2, 1.5),
    canopy: part('canopy', 'Canopy', 2, 2, 2.4),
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
