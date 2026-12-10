// Curated 26/26 world-generator photography guides & defaulted O'Neill Option B 3L+3W skylight framing.
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { PhotoModeGuide } from './state.ts';

export interface PhotoModeGeneratorProfile {
  readonly label: string;
  readonly recommendedT: number;
  readonly recommendedGuide: PhotoModeGuide;
  readonly tip: string;
}

export interface PhotoModeSceneGuide extends PhotoModeGeneratorProfile {
  readonly generatorId: string;
  readonly curated: boolean;
  readonly optionBBandPairs: number;
  readonly inOptionBWindow: boolean;
}

export const PHOTO_MODE_FALLBACK_PROFILE: PhotoModeGeneratorProfile = {
  label: 'Custom Ringworld',
  recommendedT: 0.28,
  recommendedGuide: 'thirds',
  tip: 'Low golden raking sun highlights ring curvature and horizon haze.',
};

/** Curated golden-hour lighting & framing presets for all 26 live registered world generators. */
export const PHOTO_MODE_CURATED_GENERATORS: Readonly<Record<string, PhotoModeGeneratorProfile>> = {
  'ring-v1': {
    label: 'Ringworld',
    recommendedT: 0.27,
    recommendedGuide: 'thirds',
    tip: 'Frame the rising arch on the upper third against morning valley mist.',
  },
  'oneill-habitat-v1': {
    label: 'O’Neill Habitat',
    recommendedT: 0.34,
    recommendedGuide: 'golden',
    tip: 'Tilt skyward to capture the inverted upper farms and endcap spoke.',
  },
  'oneill-banded-v1': {
    label: 'O’Neill Banded 3L+3W',
    recommendedT: 0.32,
    recommendedGuide: 'cinema-239',
    tip: 'Balance solid land strips beside the sunlit glass skylight mullions.',
  },
  'archipelago-v1': {
    label: 'Archipelago',
    recommendedT: 0.26,
    recommendedGuide: 'thirds',
    tip: 'Catch low dawn sun grazing lagoon shoals and volcanic island silhouettes.',
  },
  'canyon-rift-v1': {
    label: 'Canyon Rift',
    recommendedT: 0.72,
    recommendedGuide: 'cinema-239',
    tip: 'Late-afternoon cross-light carves deep strata relief across rift walls.',
  },
  'alpine-fjord-v1': {
    label: 'Alpine Fjord',
    recommendedT: 0.29,
    recommendedGuide: 'thirds',
    tip: 'Mirror snow peaks in still fjord water before midday wind ripples.',
  },
  'terraced-garden-v1': {
    label: 'Terraced Garden',
    recommendedT: 0.31,
    recommendedGuide: 'golden',
    tip: 'Follow sweeping agricultural contours into the sunlit ring horizon.',
  },
  'volcanic-caldera-v1': {
    label: 'Volcanic Caldera',
    recommendedT: 0.78,
    recommendedGuide: 'cinema-239',
    tip: 'Twilight sky deepens caldera rim smoke and warm basalt glow.',
  },
  'coral-atoll-v1': {
    label: 'Coral Atoll',
    recommendedT: 0.44,
    recommendedGuide: 'thirds',
    tip: 'High sun reveals turquoise reef shelves through shallow lagoon water.',
  },
  'desert-dunes-v1': {
    label: 'Desert Dunes',
    recommendedT: 0.24,
    recommendedGuide: 'golden',
    tip: 'Grazing dawn light turns wind-carved dune crests into razor shadows.',
  },
  'glacial-icecap-v1': {
    label: 'Glacial Icecap',
    recommendedT: 0.25,
    recommendedGuide: 'cinema-239',
    tip: 'Low amber sun warms blue crevasses across the wide ice plain.',
  },
  'fist-of-god-v1': {
    label: 'Fist-of-God Spire',
    recommendedT: 0.74,
    recommendedGuide: 'golden',
    tip: 'Anchor the central peak off-center so the sky arch crowns its summit.',
  },
  'karst-towers-v1': {
    label: 'Karst Towers',
    recommendedT: 0.27,
    recommendedGuide: 'thirds',
    tip: 'Backlit dawn haze separates stacked limestone pillars in depth.',
  },
  'braided-delta-v1': {
    label: 'Braided Delta',
    recommendedT: 0.33,
    recommendedGuide: 'thirds',
    tip: 'Elevate camera to trace silver river channels through silt bars.',
  },
  'mesa-buttes-v1': {
    label: 'Mesa Buttes',
    recommendedT: 0.73,
    recommendedGuide: 'cinema-239',
    tip: 'Warm dusk rakes ochre sandstone cliffs with dramatic long shadows.',
  },
  'basalt-columns-v1': {
    label: 'Basalt Columns',
    recommendedT: 0.28,
    recommendedGuide: 'golden',
    tip: 'Angle across hexagonal terraces to catch specular sea spray.',
  },
  'salt-flats-v1': {
    label: 'Salt Flats',
    recommendedT: 0.76,
    recommendedGuide: 'cinema-239',
    tip: 'Drop low near the crust to mirror the glowing ring arch at dusk.',
  },
  'cloud-forest-v1': {
    label: 'Cloud Forest',
    recommendedT: 0.3,
    recommendedGuide: 'thirds',
    tip: 'Morning shafts pierce layered canopy ridges and valley fog.',
  },
  'badlands-hoodoos-v1': {
    label: 'Badlands Hoodoos',
    recommendedT: 0.74,
    recommendedGuide: 'golden',
    tip: 'Side-lit late sun brings out banded clay spires and canyon alcoves.',
  },
  'glacial-lagoons-v1': {
    label: 'Glacial Lagoons',
    recommendedT: 0.26,
    recommendedGuide: 'thirds',
    tip: 'Contrast glowing turquoise meltwater against dark moraine headlands.',
  },
  'sea-stacks-v1': {
    label: 'Sea Stacks',
    recommendedT: 0.75,
    recommendedGuide: 'cinema-239',
    tip: 'Silhouette towering basalt needles against surf foam and dusk sky.',
  },
  'limestone-cenotes-v1': {
    label: 'Limestone Cenotes',
    recommendedT: 0.48,
    recommendedGuide: 'golden',
    tip: 'Near-zenith light drops clean beams into sunken turquoise pools.',
  },
  'mangrove-deltas-v1': {
    label: 'Mangrove Deltas',
    recommendedT: 0.29,
    recommendedGuide: 'thirds',
    tip: 'Low morning sun skims tidal creeks and tangled root archways.',
  },
  'obsidian-steppes-v1': {
    label: 'Obsidian Steppes',
    recommendedT: 0.77,
    recommendedGuide: 'cinema-239',
    tip: 'Dusk glint flashes off volcanic glass ridges beneath the arch.',
  },
  'bioluminescent-fjords-v1': {
    label: 'Bioluminescent Fjords',
    recommendedT: 0.06,
    recommendedGuide: 'cinema-239',
    tip: 'Nightfall lets glowing coastal bays shine beneath auroral curtains.',
  },
  'redwood-calderas-v1': {
    label: 'Redwood Calderas',
    recommendedT: 0.31,
    recommendedGuide: 'golden',
    tip: 'Mid-morning beams cut down into giant groves ringing the caldera.',
  },
};

/** Prototype-safe check for whether `id` has a curated Photo Mode framing profile. */
export function hasCuratedPhotoModeGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim().toLowerCase();
  if (!key) return false;
  return Object.hasOwn(PHOTO_MODE_CURATED_GENERATORS, key);
}

/** Normalizes a RingSpec's generator id cleanly, defaulting to `ring-v1`. */
export function resolvePhotoModeGeneratorId(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return DEFAULT_WORLD_GENERATOR;
  if (typeof spec.generator === 'string') {
    const trimmed = spec.generator.trim().toLowerCase();
    if (trimmed.length > 0) return trimmed;
  }
  return DEFAULT_WORLD_GENERATOR;
}

/** Maximum O'Neill Option B land/window pair count (`12` pairs = `12L+12W`). */
export const MAX_PHOTO_MODE_OPTION_B_PAIRS = 12;

/**
 * Resolves O'Neill Option B land/window pair count (`3` pairs for `3L+3W`), honoring explicit
 * `bands >= 2` (even `6 -> 3`, odd `3 -> 3`, capped at `12`) and defaulting omitted/non-finite
 * `bands` on `ends === 'caps'` + `oneill-banded-v1` to `3` pairs (`0` on Option A `bands === 1` & open rings).
 */
export function resolvePhotoModeOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    const n = Math.floor(rawBands);
    if (n < 2) return 0;
    const pairs = n >= 4 && n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_PHOTO_MODE_OPTION_B_PAIRS, pairs);
  }
  return resolvePhotoModeGeneratorId(spec) === 'oneill-banded-v1' ? 3 : 0;
}

function addModFinite(a: number, b: number, mod: number): number {
  const half = mod - a;
  return b >= half ? b - half : a + b;
}

function mulModFinite(a: number, k: number, mod: number): number {
  let acc = 0;
  let base = floorMod(a, mod);
  let rem = Math.trunc(k);
  while (rem > 0) {
    if (rem % 2 === 1) acc = addModFinite(acc, base, mod);
    base = addModFinite(base, base, mod);
    rem = Math.floor(rem / 2);
  }
  return acc;
}

/** Overflow-safe wrapped along-ring coordinate in `[0, circumferenceM)` using `TILE_BASE_M`. */
export function wrapPhotoModeAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(circumferenceM)
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tileBaseMod = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = addModFinite(tileBaseMod, sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Multi-tile wrap-safe check for whether `pos` lies inside an O'Neill Option B skylight bay. */
export function isPhotoModePosInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
): boolean {
  if (!spec || !pos) return false;
  const pairs = resolvePhotoModeOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  const c = spec.circumferenceM;
  if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) return false;
  const frac = wrapPhotoModeAbsS(pos, c) / c;
  const phase = floorMod(frac * pairs, 1);
  return phase >= 0.5;
}

/** Resolves curated framing guidance (26/26 generators + deterministic 27+ fallback + Option B awareness). */
export function resolvePhotoModeSceneGuide(
  spec: Pick<RingSpec, 'generator' | 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  pos?: Pick<RingPos, 'ts0' | 's'> | null,
): PhotoModeSceneGuide {
  const generatorId = resolvePhotoModeGeneratorId(spec);
  const curated = Object.hasOwn(PHOTO_MODE_CURATED_GENERATORS, generatorId);
  const base = curated
    ? (PHOTO_MODE_CURATED_GENERATORS[generatorId] ?? PHOTO_MODE_FALLBACK_PROFILE)
    : PHOTO_MODE_FALLBACK_PROFILE;
  const optionBBandPairs = resolvePhotoModeOptionBBandPairs(spec);
  const inOptionBWindow = isPhotoModePosInOptionBWindow(spec, pos);

  if (optionBBandPairs > 0) {
    const bandTag = `${optionBBandPairs}L+${optionBBandPairs}W`;
    return {
      generatorId,
      curated,
      label: curated ? base.label : `O’Neill ${bandTag}`,
      recommendedT: base.recommendedT,
      recommendedGuide: base.recommendedGuide,
      tip: inOptionBWindow
        ? `${bandTag} skylight bay — tilt zenith to frame twin opposite land arches.`
        : `${bandTag} land strip — frame opposite valleys across the glass mullions.`,
      optionBBandPairs,
      inOptionBWindow,
    };
  }

  return {
    generatorId,
    curated,
    label: base.label,
    recommendedT: base.recommendedT,
    recommendedGuide: base.recommendedGuide,
    tip: base.tip,
    optionBBandPairs: 0,
    inOptionBWindow: false,
  };
}
