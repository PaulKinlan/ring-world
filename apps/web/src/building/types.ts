// Public constants, SoA buffer types, and DOM event contracts for `?flags=building`
// (docs/tasks/web-building-flag.md, #1382). Mirrors `#1370` (`sim-building`) until merged.
import type { RingPos } from '@arcward/core';

export const BUILDING_FLAG = 'building';

export const BUILDING_PART_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
] as const;

export type BuildingPartKind = (typeof BUILDING_PART_KINDS)[number];

export const BUILDING_PART_KIND_ID: Readonly<Record<BuildingPartKind, number>> = {
  'timber-beam': 0,
  'stone-wall': 1,
  'roof-slate': 2,
  'alloy-strut': 3,
  'shelter-beacon': 4,
};

export const BUILDING_MAX_PARTS = 512;
export const BUILDING_GRID_M = 2.0;
export const BUILDING_STEP_H_M = 1.5;

export const BUILDING_HUD_EVENT = 'arcward:building';
export const BUILDING_READY_EVENT = 'arcward:building-ready';
export const BUILDING_ACTION_EVENT = 'arcward:building-action';
export const BUILDING_RENDER_EVENT = 'arcward:building-render';

export interface BuildingPartRecord {
  readonly id: string;
  readonly kind: BuildingPartKind;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly patina: number;
  readonly seed: number;
}

export interface EnclosedShelterStatus {
  readonly sheltered: boolean;
  readonly shelterCenter: RingPos | null;
  readonly radiusM: number;
  readonly wallCount: number;
  readonly roofCount: number;
}

/** Preallocated SoA render buffer matching `sim-building` (`#1370`) field-for-field. */
export interface BuildingPartInstanceBuffer {
  readonly capacity: number;
  count: number;
  readonly ts0: Float64Array;
  readonly s: Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly partKindId: Uint8Array;
  readonly scaleX: Float32Array;
  readonly scaleY: Float32Array;
  readonly scaleZ: Float32Array;
  readonly enclosed: Uint8Array;
  readonly patina: Float32Array;
  readonly seed: Uint32Array;
}

export interface BuildingStateSnapshot {
  readonly active: boolean;
  readonly ringKey: string;
  readonly count: number;
  readonly enclosedShelter: EnclosedShelterStatus;
  readonly parts: BuildingPartInstanceBuffer;
}

export interface BuildingHudDetail {
  readonly active: boolean;
  readonly openPanel?: boolean;
  readonly ringKey: string;
  readonly selectedKind: BuildingPartKind;
  readonly snapEnabled: boolean;
  readonly yawRad: number;
  readonly count: number;
  readonly maxParts: number;
  readonly enclosedShelter: EnclosedShelterStatus;
}

export type BuildingActionDetail =
  | { readonly action: 'select-kind'; readonly kind: BuildingPartKind }
  | { readonly action: 'place-part' }
  | { readonly action: 'rotate-part'; readonly deltaRad?: number }
  | { readonly action: 'toggle-snap' }
  | { readonly action: 'remove-last' }
  | { readonly action: 'clear-ring' }
  | { readonly action: 'close' };
