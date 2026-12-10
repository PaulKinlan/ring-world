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

export interface McpGeneratorCapabilityProfile {
  readonly id: string;
  readonly archetype: string;
  readonly wasmAccelerated: boolean;
  readonly curated: boolean;
  readonly recommendedRenderFlags: readonly string[];
}

export interface WorldGeneratorCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
  readonly supportsCaps: boolean;
  readonly defaultBands: number;
  readonly wasmAccelerated: boolean;
  readonly curated: boolean;
  readonly archetype: string;
  readonly recommendedRenderFlags: readonly string[];
}

export const CURATED_MCP_GENERATOR_PROFILES: Readonly<
  Record<string, Omit<McpGeneratorCapabilityProfile, 'curated'>>
> = {
  'ring-v1': {
    id: 'ring-v1',
    archetype: 'classic-ringworld',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'arch-earthshine'],
  },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    archetype: 'oneill-continuous',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'endcap-veil'],
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    archetype: 'oneill-continuous',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'endcap-veil'],
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    archetype: 'oneill-option-b',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'oneill-mirror-glint'],
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    archetype: 'oceanic-islands',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'ocean-dolphins', 'lagoon-manta'],
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    archetype: 'arid-canyon',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    archetype: 'alpine-glacial',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    archetype: 'cultivated-terraces',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'blossom-drift'],
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    archetype: 'volcanic-basalt',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers'],
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    archetype: 'tropical-atoll',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'ocean-dolphins', 'lagoon-manta'],
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    archetype: 'erg-desert',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'salt-mirage'],
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    archetype: 'polar-icecap',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    archetype: 'impact-megastructure',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'arch-earthshine', 'canyon-swifts'],
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    archetype: 'karst-spires',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    archetype: 'alluvial-delta',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf'],
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    archetype: 'tableland-buttes',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    archetype: 'columnar-basalt',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers', 'coastal-surf'],
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    archetype: 'evaporite-playa',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'salt-mirage'],
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    archetype: 'montane-rainforest',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    archetype: 'eroded-badlands',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    archetype: 'proglacial-lagoons',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    archetype: 'coastal-stacks',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf', 'kelp-forest'],
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    archetype: 'subterranean-cenotes',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist'],
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    archetype: 'tidal-mangroves',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'coastal-surf'],
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    archetype: 'volcanic-steppe',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers'],
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    archetype: 'bioluminescent-fjord',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf', 'kelp-forest'],
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    archetype: 'giant-redwood-caldera',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
  },
};

/** Prototype-safe check for whether `id` has a curated built-in generator capability profile. */
export function hasCuratedMcpGeneratorProfile(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim().toLowerCase();
  return key.length > 0 && Object.hasOwn(CURATED_MCP_GENERATOR_PROFILES, key);
}

/** Resolves a curated built-in generator profile (26/26) or a deterministic neutral 27+ fallback. */
export function resolveMcpGeneratorProfile(
  id: string | null | undefined,
): McpGeneratorCapabilityProfile {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (key.length > 0 && Object.hasOwn(CURATED_MCP_GENERATOR_PROFILES, key)) {
    const found = CURATED_MCP_GENERATOR_PROFILES[key];
    if (found) return { ...found, curated: true };
  }
  return {
    id: key || DEFAULT_WORLD_GENERATOR,
    archetype: 'custom-worldgen',
    wasmAccelerated: false,
    curated: false,
    recommendedRenderFlags: ['living-explore'],
  };
}

const SAFE_COORD_SEGMENT_RE = /^(?:-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?|[a-z0-9][a-z0-9._,-]{0,47})$/i;
const SAFE_RING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;

/**
 * Extracts up to 2 safe canonical coordinate segments (`/<sector>` or `/<sector>/<x>,<y>`,
 * including signed negative decimal `x`/`y` like `-2.5,1` & `-127.501,-11.763`) while strictly
 * blocking `..`, `--`, control characters, `> 48` char segments, and `> 2` segments.
 */
export function extractSafeSharedWorldCoordinateTail(pathname: string | undefined | null): string {
  if (typeof pathname !== 'string') return '';
  const cleanPath = pathname.trim().split(/[?#]/, 1)[0] ?? '';
  const m = /^\/(?:r|w)\/[^/]+(\/.*)$/i.exec(cleanPath);
  if (!m?.[1]) return '';
  const rawSegments = m[1].split('/').filter((s) => s.length > 0);
  if (rawSegments.length === 0 || rawSegments.length > 2) return '';
  const normalized: string[] = [];
  for (const seg of rawSegments) {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return '';
    }
    const trimmed = decoded.trim();
    if (
      !trimmed ||
      trimmed.length > 48 ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('..') ||
      trimmed.includes('--')
    ) {
      return '';
    }
    if (!SAFE_COORD_SEGMENT_RE.test(trimmed)) return '';
    normalized.push(encodeURIComponent(trimmed).replace(/%2C/gi, ','));
  }
  return normalized.length > 0 ? `/${normalized.join('/')}` : '';
}

/**
 * Builds a canonical signed-coordinate shared-world `/w/<ring>[/<sector>/<x>,<y>]` join URL
 * matching live-presence v5 (`#3760`) & MCP Connect v8 (`#3820`).
 */
export function buildSignedSharedWorldJoinUrl(input: {
  readonly origin?: string | null;
  readonly ringKey: string;
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly hash?: string | null;
}): string | null {
  const slug = input.ringKey.trim().toLowerCase();
  if (!SAFE_RING_SLUG_RE.test(slug)) return null;
  let base = 'https://arcward.app';
  if (typeof input.origin === 'string' && input.origin.trim().length > 0) {
    try {
      const parsed = new URL(input.origin.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        base = parsed.origin;
      }
    } catch {
      // Keep default origin.
    }
  }
  const tail = extractSafeSharedWorldCoordinateTail(input.pathname);
  const qs =
    typeof input.search === 'string' && input.search.trim().length > 0
      ? `?${input.search.trim().replace(/^\?/, '')}`
      : '';
  const hash =
    typeof input.hash === 'string' && input.hash.startsWith('#') && !/[\r\n]/.test(input.hash)
      ? input.hash
      : '';
  return `${base}/w/${encodeURIComponent(slug)}${tail}${qs}${hash}`;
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
    const profile = resolveMcpGeneratorProfile(g.id);
    return {
      id: g.id,
      label: g.label,
      summary: g.summary,
      supportsEnds: [...g.supportsEnds],
      supportsCaps,
      defaultBands: isBanded ? 6 : DEFAULT_RING_BANDS,
      wasmAccelerated: profile.wasmAccelerated,
      curated: profile.curated,
      archetype: profile.archetype,
      recommendedRenderFlags: profile.recommendedRenderFlags,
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
