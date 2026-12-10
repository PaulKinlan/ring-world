// Live pluggable WorldGenerator & curated Ringworld / O'Neill Cylinder preset catalog
// exposed by the Remote Headless MCP v3 `list_world_generators` tool.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type RingEnds,
  type RingOverrides,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { resolveHabitatBands } from './habitat.ts';

const STANDARD_GRAVITY_MPS2 = 9.80665;

export interface WorldGeneratorCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
  readonly supportsCaps: boolean;
  readonly defaultBands: number;
}

export interface WorldPresetCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly radiusM: number;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly rimSpeedMps: number;
  readonly rotationPeriodS: number;
}

export interface WorldGeneratorCatalog {
  readonly generators: readonly WorldGeneratorCatalogEntry[];
  readonly presets: readonly WorldPresetCatalogEntry[];
}

const CURATED_PRESET_SPECS: readonly {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly overrides?: RingOverrides;
}[] = [
  {
    id: 'amber-hollow',
    label: 'Classic Open Ringworld',
    description:
      'Open orbital Ringworld with sheer rim walls, arched horizon, day/night shadow squares, and full continents.',
  },
  {
    id: 'island-three',
    label: "O'Neill Island Three (Continuous)",
    description:
      'Enclosed 32 km x 6.5 km spinning O’Neill cylinder habitat with hemispherical end-caps and continuous 360-degree interior terrain.',
    overrides: cylinderPresets.islandThree,
  },
  {
    id: 'island-three-banded',
    label: "O'Neill Island Three (Banded 3+3 Windows)",
    description:
      'Classic Gerard K. O’Neill Island Three with 3 alternating 60-degree land valleys and 3 glazed solarium window strips (bands: 6).',
    overrides: {
      ...cylinderPresets.islandThree,
      bands: 6,
      generator: 'oneill-banded-v1',
    },
  },
  {
    id: 'rama',
    label: 'Rama Hollow Cylinder',
    description:
      'Giant 50 km x 15.6 km low-gravity (0.7g) cylindrical megastructure with dramatic internal relief and long axial vistas.',
    overrides: cylinderPresets.rama,
  },
];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1_000) / 1_000;
}

/** Builds the live catalog of registered `@arcward/worldgen` generators and curated habitat presets. */
export function buildWorldGeneratorCatalog(): WorldGeneratorCatalog {
  const generators: WorldGeneratorCatalogEntry[] = listWorldGenerators().map((g) => {
    const supportsCaps = g.supportsEnds.includes('caps');
    const isBanded =
      supportsCaps &&
      (g.id === 'oneill-banded-v1' || g.id.includes('banded') || /band|window/i.test(g.summary));
    return {
      id: g.id,
      label: g.label,
      summary: g.summary,
      supportsEnds: [...g.supportsEnds],
      supportsCaps,
      defaultBands: isBanded ? 6 : DEFAULT_RING_BANDS,
    };
  });

  const presets: WorldPresetCatalogEntry[] = CURATED_PRESET_SPECS.map((entry) => {
    const { spec } = ringSpecFromName(entry.id, entry.overrides);
    const gMps2 = spec.gravityG * STANDARD_GRAVITY_MPS2;
    const rimSpeedMps = Math.sqrt(Math.max(0, gMps2 * spec.radiusM));
    const rotationPeriodS = rimSpeedMps > 0 ? (2 * Math.PI * spec.radiusM) / rimSpeedMps : 0;
    return {
      id: entry.id,
      label: entry.label,
      description: entry.description,
      ends: spec.ends ?? DEFAULT_RING_ENDS,
      bands: resolveHabitatBands(spec),
      generator: spec.generator ?? DEFAULT_WORLD_GENERATOR,
      radiusM: round1(spec.radiusM),
      interiorDiameterM: round1(spec.radiusM * 2),
      widthM: round1(spec.widthM),
      circumferenceM: round1(spec.circumferenceM),
      gravityG: round3(spec.gravityG),
      rimSpeedMps: round1(rimSpeedMps),
      rotationPeriodS: round1(rotationPeriodS),
    };
  });

  return { generators, presets };
}
