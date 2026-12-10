// M3/M5 Weather: O'Neill Option B (`3L+3W`) multi-tile glass-bay honesty & tailored
// meteorological profiles across all built-in pluggable world generators (24+ future-proof).
// Pure deterministic arithmetic via @arcward/core (zero Math.sin/cos/exp/pow).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Default normalized circumferential safety margin around Option B mullion seams (`1.5%`). */
export const ONEILL_WEATHER_WINDOW_MARGIN_FRAC = 0.015;

/** Cloud-cover damping multiplier directly over structural O'Neill Option B glass window strips. */
export const ONEILL_WEATHER_WINDOW_CLOUD_DAMP = 0.25;

/** Tailored meteorological shaping profile for a pluggable world generator. */
export interface GeneratorWeatherProfile {
  readonly generatorId: string;
  /** Multiplier on horizontal wind speed (`1.0` for canonical `'ring-v1'`). */
  readonly windScale: number;
  /** Additive cloud-cover bias in `[-0.35, 0.35]` (`0` for canonical `'ring-v1'`). */
  readonly cloudBias: number;
  /** Multiplier on precipitation intensity (`1.0` for canonical `'ring-v1'`). */
  readonly precipScale: number;
  /** Multiplier on atmospheric mist / haze optical depth (`1.0` for canonical `'ring-v1'`). */
  readonly mistScale: number;
  /** Short meteorological character label for telemetry & field guides. */
  readonly flavor: string;
}

const NEUTRAL_WEATHER_PROFILE: GeneratorWeatherProfile = Object.freeze({
  generatorId: 'ring-v1',
  windScale: 1.0,
  cloudBias: 0,
  precipScale: 1.0,
  mistScale: 1.0,
  flavor: 'Canonical Multi-Province Ringworld Weather',
});

const GENERATOR_WEATHER_PROFILES: Readonly<Record<string, GeneratorWeatherProfile>> = {
  'ring-v1': NEUTRAL_WEATHER_PROFILE,
  'cloud-forest-v1': {
    generatorId: 'cloud-forest-v1',
    windScale: 0.84,
    cloudBias: 0.22,
    precipScale: 1.25,
    mistScale: 1.45,
    flavor: 'Perpetual Montane Mist Deck & Warm Cloud-Forest Showers',
  },
  'mangrove-deltas-v1': {
    generatorId: 'mangrove-deltas-v1',
    windScale: 0.82,
    cloudBias: 0.14,
    precipScale: 1.22,
    mistScale: 1.28,
    flavor: 'Humid Tidal Estuary Breezes & Tropical Monsoon Squalls',
  },
  'redwood-calderas-v1': {
    generatorId: 'redwood-calderas-v1',
    windScale: 0.72,
    cloudBias: 0.18,
    precipScale: 1.15,
    mistScale: 1.5,
    flavor: 'Sheltered Caldera Fog-Drip & Calm Thermal-Basin Mist',
  },
  'bioluminescent-fjords-v1': {
    generatorId: 'bioluminescent-fjords-v1',
    windScale: 1.12,
    cloudBias: 0.12,
    precipScale: 1.16,
    mistScale: 1.32,
    flavor: 'Katabatic Fjord Drafts, Sea-Mist & Coastal Squalls',
  },
  'alpine-fjord-v1': {
    generatorId: 'alpine-fjord-v1',
    windScale: 1.16,
    cloudBias: 0.1,
    precipScale: 1.18,
    mistScale: 1.22,
    flavor: 'Brisk Sub-Alpine Fjord Winds & High Cirque Snow-Flurries',
  },
  'limestone-cenotes-v1': {
    generatorId: 'limestone-cenotes-v1',
    windScale: 0.88,
    cloudBias: 0.12,
    precipScale: 1.18,
    mistScale: 1.18,
    flavor: 'Warm Karst-Shelf Convection & Brief Subtropical Downpours',
  },
  'karst-towers-v1': {
    generatorId: 'karst-towers-v1',
    windScale: 0.86,
    cloudBias: 0.16,
    precipScale: 1.2,
    mistScale: 1.35,
    flavor: 'Valley-Weaving Karst Mist & Monsoon Cloud Ribbons',
  },
  'coral-atoll-v1': {
    generatorId: 'coral-atoll-v1',
    windScale: 1.06,
    cloudBias: 0.04,
    precipScale: 1.08,
    mistScale: 0.94,
    flavor: 'Clear Trade-Wind Lagoon Air & Passing Tropical Squalls',
  },
  'archipelago-v1': {
    generatorId: 'archipelago-v1',
    windScale: 1.14,
    cloudBias: 0.08,
    precipScale: 1.14,
    mistScale: 1.06,
    flavor: 'Open-Ocean Trade Winds & Fast-Moving Maritime Squalls',
  },
  'sea-stacks-v1': {
    generatorId: 'sea-stacks-v1',
    windScale: 1.24,
    cloudBias: 0.14,
    precipScale: 1.16,
    mistScale: 1.26,
    flavor: 'North-Maritime Headland Gales & Salt-Spray Mist',
  },
  'braided-delta-v1': {
    generatorId: 'braided-delta-v1',
    windScale: 0.92,
    cloudBias: 0.1,
    precipScale: 1.12,
    mistScale: 1.18,
    flavor: 'Temperate Floodplain Haze & Steady River-Basin Rain',
  },
  'terraced-garden-v1': {
    generatorId: 'terraced-garden-v1',
    windScale: 0.82,
    cloudBias: 0.06,
    precipScale: 1.05,
    mistScale: 1.1,
    flavor: 'Gentle Cultivated Highland Breezes & Morning Valley Mist',
  },
  'desert-dunes-v1': {
    generatorId: 'desert-dunes-v1',
    windScale: 1.28,
    cloudBias: -0.22,
    precipScale: 0.72,
    mistScale: 0.86,
    flavor: 'Crisp Arid Erg Skies & Dry Sirocco Dust Gusts',
  },
  'salt-flats-v1': {
    generatorId: 'salt-flats-v1',
    windScale: 1.18,
    cloudBias: -0.24,
    precipScale: 0.6,
    mistScale: 0.76,
    flavor: 'Ultra-Clear Evaporite Salar Air & High-Visibility Mirages',
  },
  'badlands-hoodoos-v1': {
    generatorId: 'badlands-hoodoos-v1',
    windScale: 1.16,
    cloudBias: -0.14,
    precipScale: 0.8,
    mistScale: 0.88,
    flavor: 'Dry Red-Rock Canyon Drafts & Sudden Desert Virga',
  },
  'canyon-rift-v1': {
    generatorId: 'canyon-rift-v1',
    windScale: 1.14,
    cloudBias: -0.12,
    precipScale: 0.82,
    mistScale: 0.9,
    flavor: 'Channelled Rift-Canyon Winds & Arid Rimrock Skies',
  },
  'mesa-buttes-v1': {
    generatorId: 'mesa-buttes-v1',
    windScale: 1.18,
    cloudBias: -0.14,
    precipScale: 0.82,
    mistScale: 0.86,
    flavor: 'High-Tableland Thermal Updrafts & Wide Desert Visibility',
  },
  'glacial-icecap-v1': {
    generatorId: 'glacial-icecap-v1',
    windScale: 1.32,
    cloudBias: 0.06,
    precipScale: 1.08,
    mistScale: 1.15,
    flavor: 'Polar Katabatic Ice-Sheet Winds & Diamond-Dust Snow',
  },
  'glacial-lagoons-v1': {
    generatorId: 'glacial-lagoons-v1',
    windScale: 1.18,
    cloudBias: 0.1,
    precipScale: 1.1,
    mistScale: 1.2,
    flavor: 'Crisp Proglacial Lagoon Drafts & Ice-Calving Sea Fog',
  },
  'volcanic-caldera-v1': {
    generatorId: 'volcanic-caldera-v1',
    windScale: 1.08,
    cloudBias: 0.08,
    precipScale: 0.96,
    mistScale: 1.32,
    flavor: 'Geothermal Vent Haze & Convective Caldera Plumes',
  },
  'basalt-columns-v1': {
    generatorId: 'basalt-columns-v1',
    windScale: 1.22,
    cloudBias: 0.12,
    precipScale: 1.14,
    mistScale: 1.18,
    flavor: 'North-Atlantic Basalt Gales & Fast Sea-Spray Showers',
  },
  'obsidian-steppes-v1': {
    generatorId: 'obsidian-steppes-v1',
    windScale: 1.34,
    cloudBias: -0.04,
    precipScale: 0.9,
    mistScale: 0.92,
    flavor: 'Windswept Basalt Plateau Gales & Crisp High-Altitude Flight Air',
  },
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    windScale: 1.26,
    cloudBias: 0.04,
    precipScale: 1.02,
    mistScale: 1.08,
    flavor: 'Orographic Impact-Peak Rotor Winds & Lenticular Cloud Caps',
  },
  'oneill-banded-v1': {
    generatorId: 'oneill-banded-v1',
    windScale: 0.7,
    cloudBias: -0.04,
    precipScale: 0.9,
    mistScale: 0.88,
    flavor: 'Engineered O’Neill Option B 3L+3W Calm Land-Strip Weather',
  },
  'oneill-habitat-v1': {
    generatorId: 'oneill-habitat-v1',
    windScale: 0.72,
    cloudBias: -0.02,
    precipScale: 0.92,
    mistScale: 0.9,
    flavor: 'Engineered Closed-Cylinder Gentle Convective Circulation',
  },
};

/**
 * Resolves the meteorological profile for any built-in or future world generator ID.
 * Always returns strictly neutral values (`windScale = 1`, `cloudBias = 0`, `precipScale = 1`,
 * `mistScale = 1`) for `'ring-v1'` / `undefined` / unknown future IDs so canonical `'ring-v1'`
 * golden hashes and WASM parity stay 100% bit-exact.
 */
export function resolveGeneratorWeatherProfile(generatorId?: string): GeneratorWeatherProfile {
  if (!generatorId || generatorId === 'ring-v1') return NEUTRAL_WEATHER_PROFILE;
  const known = GENERATOR_WEATHER_PROFILES[generatorId];
  if (known) return known;
  return {
    ...NEUTRAL_WEATHER_PROFILE,
    generatorId,
  };
}

/**
 * Resolves the meteorological profile for a `RingSpec`, automatically mapping closed O'Neill
 * cylinders with omitted `generator` to `'oneill-banded-v1'` (`bands >= 2`) or
 * `'oneill-habitat-v1'` while leaving open `'ring-v1'` strictly neutral.
 */
export function resolveWeatherProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorWeatherProfile {
  if (!spec) return NEUTRAL_WEATHER_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit) return resolveGeneratorWeatherProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_WEATHER_PROFILE;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 2) {
    return resolveGeneratorWeatherProfile('oneill-banded-v1');
  }
  return resolveGeneratorWeatherProfile('oneill-habitat-v1');
}

/**
 * Normalizes O'Neill Option B band-pair count (`even 6 -> 3 pairs`, `odd 3 -> 3 pairs`,
 * defaulted `oneill-banded-v1` -> `3 pairs`; `0` for open rings and Option A cylinders).
 */
export function oneillWeatherBandPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands) && rawBands >= 2) {
    const b = Math.floor(rawBands);
    return b % 2 === 0 ? b / 2 : b;
  }
  if (spec.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Returns `true` when normalized circumferential coordinate `sNorm` (plus optional `±marginFrac`)
 * sits inside an O'Neill Option B recessed `-8 m` glass window strip.
 */
export function isOneillOptionBWeatherWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  marginFrac = 0,
): boolean {
  const pairs = oneillWeatherBandPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  if (!(Number.isFinite(marginFrac) && marginFrac > 0)) {
    return check(sNorm);
  }
  const m = Math.min(0.2, marginFrac);
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/**
 * Multi-tile `RingPos` (`ts0 * TILE_BASE_M + s` + `floorMod`) Option B window-bay check.
 */
export function isWeatherPosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  marginFrac = 0,
): boolean {
  if (!spec || !pos || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return false;
  }
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  if (!Number.isFinite(absS)) return false;
  const sNorm = floorMod(absS / spec.circumferenceM, 1);
  return isOneillOptionBWeatherWindow(spec, sNorm, marginFrac);
}
