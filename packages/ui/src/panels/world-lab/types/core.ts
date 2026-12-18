// World Lab flags, events, selection/detail types, presets and band options (split from `activity.ts`, #7094).
export const WORLD_LAB_FLAG = 'world-lab';
export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';
export const WORLD_LAB_LIVING_EXPLORE_FLAG = 'living-explore';
export const WORLD_LAB_EVENT = 'arcward:world-lab';
export const WORLD_LAB_APPLY_EVENT = 'arcward:world-lab-apply';
export const WORLD_LAB_READY_EVENT = 'arcward:world-lab-ready';

export type WorldLabEnds = 'rim' | 'caps';
export type WorldLabBands = 1 | 6;
export type WorldLabPresetId =
  | 'open-ring'
  | 'closed-cylinder'
  | 'banded-cylinder'
  | 'deep-cylinder';

export interface WorldLabPreset {
  readonly id: WorldLabPresetId;
  readonly label: string;
  readonly dimensions: string;
  readonly description: string;
  readonly ends: WorldLabEnds;
  readonly defaultBands: WorldLabBands;
  readonly defaultGenerator: string;
  readonly radiusM?: number;
  readonly widthM?: number;
  readonly circumferenceM?: number;
  readonly gravityG?: number;
}

export interface WorldLabSpecPhysics {
  readonly ends?: WorldLabEnds;
  readonly radiusM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly spinMps?: number;
  readonly rotationS?: number;
}

export interface WorldLabCylinderPhysics {
  readonly gravityG: number;
  readonly radiusM: number;
  readonly diameterM: number;
  readonly rimSpinMps: number;
  readonly rotationS: number;
  readonly zeroGAltitudeM: number;
}

export type WorldLabGeneratorCategory = 'Classic' | "O'Neill Habitat" | 'Biomes';

export interface WorldLabGeneratorOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category?: WorldLabGeneratorCategory;
  readonly recommendedEnds?: WorldLabEnds;
  readonly recommendedBands?: WorldLabBands;
}

export interface WorldLabSelection {
  readonly preset: WorldLabPresetId;
  readonly ends: WorldLabEnds;
  readonly bands: WorldLabBands;
  readonly generator: string;
  /** Optional Open Ring / Habitat seed slug (`/r/<seed>` or `/w/<seed>`). */
  readonly seed?: string;
  /** When `true`, appends `living-explore` automatically to the launched & shared URL. */
  readonly livingExplore?: boolean;
}

export interface WorldLabDetail {
  readonly active: boolean;
  readonly open?: boolean;
  readonly currentHref: string;
  readonly selection: WorldLabSelection;
  readonly generators?: readonly WorldLabGeneratorOption[];
  readonly specPhysics?: WorldLabSpecPhysics;
}

export interface WorldLabApplyDetail {
  readonly selection: WorldLabSelection;
  readonly url: string;
}

export const WORLD_LAB_PRESETS: readonly WorldLabPreset[] = [
  {
    id: 'open-ring',
    label: 'Open Ring',
    dimensions: 'Open rim walls',
    description: 'Classic Open Ring ribbon with rim walls and open atmospheric sky.',
    ends: 'rim',
    defaultBands: 1,
    defaultGenerator: 'ring-v1',
  },
  {
    id: 'closed-cylinder',
    label: 'Closed Cylinder · Continuous',
    dimensions: '32 km × 6.4 km',
    description:
      'O’Neill Option A closed cylinder with continuous 360° landscape and hemispherical end caps.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    gravityG: 1.0,
  },
  {
    id: 'banded-cylinder',
    label: 'Banded Cylinder · 3+3',
    dimensions: '32 km × 6.4 km · 3+3 Windows',
    description:
      'O’Neill Option B cylinder with 3 alternating 60° land valleys and 3 sunlit window strips.',
    ends: 'caps',
    defaultBands: 6,
    defaultGenerator: 'oneill-banded-v1',
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    gravityG: 1.0,
  },
  {
    id: 'deep-cylinder',
    label: 'Deep Cylinder',
    dimensions: '50 km × 16 km',
    description: 'Vast deep-space habitat cylinder with dramatic axial vistas and end caps.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 8_000,
    widthM: 50_000,
    circumferenceM: 49_152,
    gravityG: 0.7,
  },
];

export const WORLD_LAB_BAND_OPTIONS: readonly {
  readonly bands: WorldLabBands;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    bands: 1,
    label: 'Option A · Continuous Land (1)',
    description: 'Full 360° uninterrupted landscape floor.',
  },
  {
    bands: 6,
    label: 'Option B · 3 Land + 3 Windows (6)',
    description: 'Alternating land valleys and sunlit window strips.',
  },
];
