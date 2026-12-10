// Pure 26-generator seasonal migration flavor catalog and multi-tile O'Neill Option B
// strip classifier for `?flags=ecology` (`apps/web/src/ecology/flavor.ts`).
// Zero DOM dependencies; future-proof slug fallback for 27+ registered generators.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Curated seasonal migration & biome flavor metadata for a pluggable world generator. */
export interface EcologyGeneratorFlavor {
  readonly generatorId: string;
  readonly biomeLabel: string;
  readonly corridorFlavor: string;
  readonly seasonalCue: string;
}

/** O'Neill Option B multi-tile strip classification for ecology & migration readouts. */
export interface EcologyOptionBStripInfo {
  readonly kind: 'land' | 'window' | 'open';
  /** 1-based strip index within its kind (`1..3` for 3L+3W), or `0` on non-banded worlds. */
  readonly index: number;
  /** Total strips of this kind (`3` for 3L+3W), or `0` on non-banded worlds. */
  readonly total: number;
  readonly isOptionB: boolean;
  readonly onOptionBGlass: boolean;
  readonly label: string;
}

const DEFAULT_MARGIN_FRAC = 0.015;

export const ECOLOGY_GENERATOR_FLAVORS: Readonly<
  Record<string, Omit<EcologyGeneratorFlavor, 'generatorId'>>
> = {
  'ring-v1': {
    biomeLabel: 'Temperate Ringworld',
    corridorFlavor: 'Trans-Continental Drift',
    seasonalCue: 'Broadleaf valleys & coastal plains',
  },
  'oneill-habitat-v1': {
    biomeLabel: "O'Neill Full-Hull Cylinder",
    corridorFlavor: 'Endcap Thermal Circuit',
    seasonalCue: 'Artificial mirror-cycle daylight',
  },
  'topopolis-v1': {
    biomeLabel: "O'Neill Full-Hull Cylinder",
    corridorFlavor: 'Endcap Thermal Circuit',
    seasonalCue: 'Artificial mirror-cycle daylight',
  },
  'oneill-banded-v1': {
    biomeLabel: "O'Neill Banded 3L+3W",
    corridorFlavor: 'Land-Strip Corridor',
    seasonalCue: '45° solar mirror bands (glass bays barren)',
  },
  'archipelago-v1': {
    biomeLabel: 'Island Archipelago',
    corridorFlavor: 'Inter-Island Flyway',
    seasonalCue: 'Pelagic straits & leeward shoals',
  },
  'canyon-rift-v1': {
    biomeLabel: 'Rift Canyonlands',
    corridorFlavor: 'Rim-to-Gorge Passage',
    seasonalCue: 'Shaded floor creeks & rim updrafts',
  },
  'alpine-fjord-v1': {
    biomeLabel: 'Alpine Fjords',
    corridorFlavor: 'Glacial Bench Migration',
    seasonalCue: 'Snowmelt cirques & coastal headwalls',
  },
  'terraced-garden-v1': {
    biomeLabel: 'Terraced Gardens',
    corridorFlavor: 'Stepped Terrace Circuit',
    seasonalCue: 'Irrigated benches & orchard tiers',
  },
  'volcanic-caldera-v1': {
    biomeLabel: 'Volcanic Calderas',
    corridorFlavor: 'Ash-Rim Geothermal Loop',
    seasonalCue: 'Warm fumarole basins & fertile tuff',
  },
  'coral-atoll-v1': {
    biomeLabel: 'Coral Atolls',
    corridorFlavor: 'Lagoon Barrier Flyway',
    seasonalCue: 'Reef-ring shoals & trade-wind cays',
  },
  'desert-dunes-v1': {
    biomeLabel: 'Erg Dune Seas',
    corridorFlavor: 'Oasis-to-Oasis Crossing',
    seasonalCue: 'Interdune wadis & dawn dew flats',
  },
  'glacial-icecap-v1': {
    biomeLabel: 'Glacial Icecap',
    corridorFlavor: 'Nunatak Edge Track',
    seasonalCue: 'Ice-margin lichen & meltwater leads',
  },
  'karst-towers-v1': {
    biomeLabel: 'Karst Towers',
    corridorFlavor: 'Limestone Spire Flyway',
    seasonalCue: 'Sinkhole groves & mist-fed valleys',
  },
  'braided-delta-v1': {
    biomeLabel: 'Braided Deltas',
    corridorFlavor: 'Floodplain Siltway',
    seasonalCue: 'Alluvial bars & reed marsh channels',
  },
  'fist-of-god-v1': {
    biomeLabel: 'Fist-of-God Massif',
    corridorFlavor: 'Alpine Skirt Detour',
    seasonalCue: 'High-altitude flanks & rain-shadow valleys',
  },
  'mesa-buttes-v1': {
    biomeLabel: 'Mesa & Buttes',
    corridorFlavor: 'Canyon Bench Trail',
    seasonalCue: 'Caprock springs & talus aprons',
  },
  'basalt-columns-v1': {
    biomeLabel: 'Basalt Columns',
    corridorFlavor: 'Headland Ledge Route',
    seasonalCue: 'Hexagonal cliffs & kelp-rich coves',
  },
  'salt-flats-v1': {
    biomeLabel: 'Salar Salt Flats',
    corridorFlavor: 'Playa Margin Crossing',
    seasonalCue: 'Seasonal brine pans & crust oases',
  },
  'cloud-forest-v1': {
    biomeLabel: 'Tepui Cloud Forest',
    corridorFlavor: 'Canopy Mist Corridor',
    seasonalCue: 'Perpetual fog drip & epiphyte crowns',
  },
  'badlands-hoodoos-v1': {
    biomeLabel: 'Painted Badlands',
    corridorFlavor: 'Arroyo Wash Passage',
    seasonalCue: 'Ephemeral gullies & mineral benches',
  },
  'glacial-lagoons-v1': {
    biomeLabel: 'Proglacial Lagoons',
    corridorFlavor: 'Moraine Outwash Track',
    seasonalCue: 'Calving ice bays & braided melt streams',
  },
  'sea-stacks-v1': {
    biomeLabel: 'Sea-Stack Coast',
    corridorFlavor: 'Coastal Headland Flyway',
    seasonalCue: 'Tidal arches, surf stacks & cliff rookeries',
  },
  'limestone-cenotes-v1': {
    biomeLabel: 'Limestone Cenotes',
    corridorFlavor: 'Sinkhole Canopy Trail',
    seasonalCue: 'Freshwater karst wells & subterranean springs',
  },
  'mangrove-deltas-v1': {
    biomeLabel: 'Tidal Mangrove Deltas',
    corridorFlavor: 'Estuarine Tidal Drift',
    seasonalCue: 'Brackish root mazes & nutrient-rich mudflats',
  },
  'obsidian-steppes-v1': {
    biomeLabel: 'Obsidian Steppes',
    corridorFlavor: 'Escarpment Ridge Trail',
    seasonalCue: 'Volcanic glass plateaus & wind-sheltered rifts',
  },
  'bioluminescent-fjords-v1': {
    biomeLabel: 'Bioluminescent Fjords',
    corridorFlavor: 'Luminous Fjord Drift',
    seasonalCue: 'Glowing tidal arms & hanging glacial benches',
  },
  'redwood-calderas-v1': {
    biomeLabel: 'Redwood Mist Calderas',
    corridorFlavor: 'Old-Growth Basin Circuit',
    seasonalCue: 'Giant conifer fog basins & thermal spring lakes',
  },
};

const MAX_ECOLOGY_GENERATOR_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function humanizeGeneratorSlug(id: string): string {
  return id
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) =>
      part.toLowerCase() === 'oneill'
        ? "O'Neill"
        : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`,
    )
    .join(' ');
}

/** Lists all 26 curated generator IDs in the Ecology migration flavor table. */
export function listEcologyFlavorGeneratorIds(): readonly string[] {
  return Object.keys(ECOLOGY_GENERATOR_FLAVORS);
}

/** Prototype-safe case-insensitive check for whether `raw` matches a curated Ecology generator. */
export function hasCuratedEcologyGenerator(raw: string | undefined): boolean {
  const key = typeof raw === 'string' ? stripControlChars(raw).trim().toLowerCase() : '';
  return key.length > 0 && Object.hasOwn(ECOLOGY_GENERATOR_FLAVORS, key);
}

/** Resolves curated seasonal migration flavor for any built-in (26/26) or future (27+) generator. */
export function resolveEcologyMigrationFlavor(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): EcologyGeneratorFlavor {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const rawGen =
    typeof safeSpec?.generator === 'string'
      ? stripControlChars(safeSpec.generator).trim().slice(0, MAX_ECOLOGY_GENERATOR_LEN)
      : '';
  const fallbackId =
    rawGen ||
    (safeSpec?.ends === 'caps'
      ? typeof safeSpec.bands === 'number' && Number.isFinite(safeSpec.bands) && safeSpec.bands >= 2
        ? 'oneill-banded-v1'
        : 'oneill-habitat-v1'
      : 'ring-v1');
  const normalizedKey = fallbackId.toLowerCase();
  if (Object.hasOwn(ECOLOGY_GENERATOR_FLAVORS, normalizedKey)) {
    const entry = ECOLOGY_GENERATOR_FLAVORS[normalizedKey] as Omit<
      EcologyGeneratorFlavor,
      'generatorId'
    >;
    return { generatorId: normalizedKey, ...entry };
  }
  const label = humanizeGeneratorSlug(fallbackId) || 'Ring Habitat';
  return {
    generatorId: fallbackId,
    biomeLabel: label,
    corridorFlavor: `${label} Seasonal Drift`,
    seasonalCue: `Adaptive ecology corridor (${fallbackId})`,
  };
}

/**
 * Normalizes O'Neill Option B pair count (`even 6 -> 3`, `odd 3 -> 3`, defaulted/non-finite
 * `bands` on `ends === 'caps'` + case-insensitive `oneill-banded-v1` -> `3`), returning `0` on
 * open rings (`ends !== 'caps'`) and explicit Option A cylinders (`bands < 2`).
 */
export function resolveEcologyOptionBPairCount(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    const pairs = n % 2 === 0 ? Math.floor(n / 2) : n;
    return Math.max(1, Math.min(8, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Classifies normalized circumferential coordinate `sNorm ∈ [0, 1)` into Land Strip vs Glass Window Bay. */
export function classifyEcologyOptionBStripAtNorm(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
  sNorm: number,
  marginFrac = DEFAULT_MARGIN_FRAC,
): EcologyOptionBStripInfo {
  const pairs = resolveEcologyOptionBPairCount(spec);
  if (pairs <= 0) {
    if (spec?.ends === 'caps') {
      return {
        kind: 'land',
        index: 0,
        total: 0,
        isOptionB: false,
        onOptionBGlass: false,
        label: 'Full-Hull Cylinder',
      };
    }
    return {
      kind: 'open',
      index: 0,
      total: 0,
      isOptionB: false,
      onOptionBGlass: false,
      label: 'Open Ring',
    };
  }
  const u = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const scaled = u * pairs;
  const pairIdx = Math.max(0, Math.min(pairs - 1, Math.floor(scaled)));
  const m = Math.max(0, Math.min(0.2, Number.isFinite(marginFrac) ? marginFrac : 0));
  const checkWindow = (v: number): boolean => floorMod(floorMod(v, 1) * pairs, 1) >= 0.5;
  const onOptionBGlass = checkWindow(u) || checkWindow(u - m) || checkWindow(u + m);
  const oneBased = pairIdx + 1;
  return {
    kind: onOptionBGlass ? 'window' : 'land',
    index: oneBased,
    total: pairs,
    isOptionB: true,
    onOptionBGlass,
    label: onOptionBGlass
      ? `Glass Window Bay ${oneBased}/${pairs}`
      : `Land Strip ${oneBased}/${pairs}`,
  };
}

/**
 * Overflow-safe multi-tile `absS(pos)` (`ts0 * TILE_BASE_M + s` + `floorMod`) O'Neill Option B
 * strip classifier returning `Land Strip N/3` vs `Glass Window Bay N/3`.
 */
export function classifyEcologyOptionBStrip(
  spec: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  marginFrac = DEFAULT_MARGIN_FRAC,
): EcologyOptionBStripInfo {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return classifyEcologyOptionBStripAtNorm(null, 0, marginFrac);
  }
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 0;
  let sNorm = 0;
  if (
    pos &&
    typeof pos === 'object' &&
    circ > 0 &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s)
  ) {
    const rawS = pos.ts0 * TILE_BASE_M + pos.s;
    let sAbs = 0;
    if (Number.isFinite(rawS)) {
      sAbs = floorMod(rawS, circ);
    } else {
      const tilesAround = circ / TILE_BASE_M;
      if (Number.isFinite(tilesAround) && tilesAround > 0) {
        const wrappedTs0 = floorMod(pos.ts0, tilesAround);
        const wrappedS = floorMod(pos.s, circ);
        sAbs = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circ);
      }
    }
    const norm = Number.isFinite(sAbs) ? floorMod(sAbs / circ, 1) : 0;
    sNorm = norm === 0 ? 0 : norm;
  }
  return classifyEcologyOptionBStripAtNorm(spec, sNorm, marginFrac);
}
