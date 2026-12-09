// Public constants, SoA buffer types, and DOM event contracts for `?flags=building`
// (docs/tasks/web-building-flag.md, #1382). Mirrors `#1370` (`sim-building`) & `#1383` (`ui-building`) until merged.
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

/** Plain HUD event payload matching `@arcward/ui` `panels/building/types.ts` (`#1383`). */
export interface BuildingHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly selectedPart: BuildingPartKind;
  readonly yawDeg: number;
  readonly snapEnabled: boolean;
  readonly count: number;
  readonly maxParts: number;
  readonly validPlacement: boolean;
  readonly placementReason: string;
  readonly enclosedShelter: {
    readonly sheltered: boolean;
    readonly wallCount: number;
    readonly roofCount: number;
    readonly radiusM: number;
  };
  readonly unlockedKinds?: readonly BuildingPartKind[];
  readonly statusMessage?: string;
}

/** User action detail matching `@arcward/ui` `panels/building/types.ts` (`#1383`). */
export type BuildingActionDetail =
  | { readonly action: 'select-part'; readonly partKind: BuildingPartKind }
  | { readonly action: 'rotate-step'; readonly deltaDeg: number }
  | { readonly action: 'toggle-snap'; readonly snapEnabled: boolean }
  | {
      readonly action: 'place-part';
      readonly partKind: BuildingPartKind;
      readonly yawDeg: number;
      readonly snapEnabled: boolean;
    }
  | { readonly action: 'remove-nearest' };
