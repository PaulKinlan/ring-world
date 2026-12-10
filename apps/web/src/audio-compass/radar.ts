// Pure habitat-aware spatial cue radar, O'Neill Option B acoustic indicator, and category
// filtering for Audio Compass v2 (`apps/web/src/audio-compass/`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  describeRelativeDirection,
  findNearestRingLandmark,
  type LandmarkTarget,
  normalizeAngleRad,
  yawRadToBearingDeg,
} from './synth.ts';

/** Atmospheric density at or below this threshold represents airless vacuum (silent environment). */
export const AUDIO_COMPASS_VACUUM_DENSITY = 0.02;

/** Filter categories for the accessible Spatial Cue Radar. */
export const AUDIO_COMPASS_CUE_CATEGORIES = [
  'all',
  'navigation',
  'nature',
  'weather',
  'habitat',
] as const;

export type AudioCompassCueCategory = (typeof AUDIO_COMPASS_CUE_CATEGORIES)[number];

export type AudioCompassConcreteCategory = Exclude<AudioCompassCueCategory, 'all'>;

/** Human-readable soundscape profile mapped across built-in world generators (26 curated + future-proof fallback). */
const GENERATOR_SOUNDSCAPE_CLASSES: Readonly<Record<string, string>> = {
  'ring-v1': 'Ring Habitat Temperate',
  'oneill-habitat-v1': "O'Neill Interior FDN",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Banded Interior",
  'volcanic-caldera-v1': 'Volcanic Geothermal',
  'glacial-icecap-v1': 'Glacial Icecap',
  'alpine-fjord-v1': 'Alpine Fjord & Calving',
  'braided-delta-v1': 'Braided Delta Rapids',
  'coral-atoll-v1': 'Coral Atoll Surf',
  'archipelago-v1': 'Archipelago Surf',
  'karst-towers-v1': 'Karst Falls & Echoes',
  'canyon-rift-v1': 'Canyon Rift Reverb',
  'cloud-forest-v1': 'Tepui Cloud Forest',
  'salt-flats-v1': 'Salar Salt-Flat Stillness',
  'desert-dunes-v1': 'Desert Dune Wind',
  'mesa-buttes-v1': 'Mesa Canyon Wind',
  'basalt-columns-v1': 'Basalt Sea-Stack Surf',
  'terraced-garden-v1': 'Terraced Garden Breeze',
  'fist-of-god-v1': 'High-Peak Alpine Wind',
  'badlands-hoodoos-v1': 'Painted Badlands · Aeolian Hoodoo Flutes',
  'glacial-lagoons-v1': 'Proglacial Lagoon · Calving Ice & Brash Slush',
  'sea-stacks-v1': 'Sea-Stack Headland · Booming Surf & Gulls',
  'limestone-cenotes-v1': 'Turquoise Cenote · Cavern Drip & Echoes',
  'mangrove-deltas-v1': 'Tidal Mangrove Delta · Estuarine Current & Chorus',
  'obsidian-steppes-v1': 'Obsidian Basalt Steppes · Scarp Wind & Rift Echo',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjord · Tidal Wash & Cliff Echo',
  'redwood-calderas-v1': 'Redwood Mist Caldera · Canopy Wind & Thermal Springs',
};

/** Returns all curated generator IDs mapped in Audio Compass soundscape profiles. */
export function listAudioCompassGeneratorIds(): readonly string[] {
  return Object.keys(GENERATOR_SOUNDSCAPE_CLASSES);
}

/** Returns true when `id` has a curated soundscape profile (prototype-key safe). */
export function hasCuratedAudioCompassGenerator(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (trimmed.length === 0) return false;
  return (
    Object.hasOwn(GENERATOR_SOUNDSCAPE_CLASSES, trimmed) ||
    Object.hasOwn(GENERATOR_SOUNDSCAPE_CLASSES, trimmed.toLowerCase())
  );
}

/**
 * Normalizes O'Neill Option B land/window pair count (`even 6 -> 3`, `odd 3 -> 3`,
 * omitted `bands` on `ends: 'caps'` + case-insensitive `generator: 'oneill-banded-v1'` -> `3`;
 * explicit `bands: 1` Option A or open `ends !== 'caps'` rings -> `0`).
 */
export function resolveAudioCompassOptionBBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const n = Math.floor(spec.bands);
    if (n < 2) return 0;
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe wrap of `pos` into `[0, circ)`, finite even at `ts0 = 1e305`, `-0 -> 0`. */
export function wrapAudioCompassAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circ: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circ);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circ);
  const tsPart = mulModFinite(ts0 % circ, tileMod, circ);
  const sPart = s % circ;
  const w = floorMod(tsPart + sPart, circ);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Resolves a concise acoustic soundscape class label for any pluggable generator ID. */
export function resolveAudioCompassSoundscapeClass(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): string {
  const rawGen = typeof spec?.generator === 'string' ? spec.generator.trim() : '';
  if (rawGen.length > 0 && Object.hasOwn(GENERATOR_SOUNDSCAPE_CLASSES, rawGen)) {
    return GENERATOR_SOUNDSCAPE_CLASSES[rawGen] as string;
  }
  const lowerGen = rawGen.toLowerCase();
  if (lowerGen.length > 0 && Object.hasOwn(GENERATOR_SOUNDSCAPE_CLASSES, lowerGen)) {
    return GENERATOR_SOUNDSCAPE_CLASSES[lowerGen] as string;
  }
  if (spec?.ends === 'caps') {
    return resolveAudioCompassOptionBBandPairs(spec) > 0
      ? "O'Neill Banded Interior"
      : "O'Neill Interior FDN";
  }
  return 'Ring Habitat Temperate';
}

/** Live acoustic habitat classification shown in the Audio Compass status strip. */
export interface AudioCompassHabitatStatus {
  readonly isAirless: boolean;
  readonly isWrecked: boolean;
  readonly isSilent: boolean;
  readonly airDensity: number;
  readonly isOneillOptionB: boolean;
  readonly stripKind: 'land' | 'window' | 'open';
  /** 1-based strip index within its type (e.g. `1..3` for 3L+3W), or `0` on non-banded worlds. */
  readonly stripNumber: number;
  /** Count of strips of this type (e.g. `3` for 3L+3W), or `0` on non-banded worlds. */
  readonly stripTotalOfKind: number;
  /** Primary acoustic mode label (`Atmospheric`, `Airless Vacuum — Silent`, or `Wrecked Hulk — Silent`). */
  readonly modeLabel: string;
  /** Secondary strip/topology label (e.g. `Land Strip 1/3`, `Glass Window Strip 2/3`, `Open Ring`). */
  readonly detailLabel: string;
  /** Concise Option B acoustic zone tag (`Glass Window · Muted` on window strips, else `detailLabel`). */
  readonly zoneStatusLabel: string;
  /** Active generator procedural soundscape class (across all 26+ built-in generators). */
  readonly soundscapeClass: string;
  /** Combined human-readable status text. */
  readonly summaryLabel: string;
}

/** One spatial cue entry rendered in the accessible Audio Compass cue radar. */
export interface SpatialRadarCue {
  readonly id: string;
  readonly category: AudioCompassConcreteCategory;
  readonly label: string;
  readonly distanceM: number | null;
  readonly bearingDeg: number | null;
  readonly relativePhrase: string;
  readonly panDirection: 'left' | 'center' | 'right';
  readonly intensity: number;
}

/** Minimal live weather snapshot parsed from `arcward:weather` / `arcward:weather-coupled`. */
export interface AudioCompassWeatherSnapshot {
  readonly windSpeedMps: number;
  readonly stormIntensity: number;
  readonly severity: string;
  readonly stormCellDistM: number | null;
  readonly stormBearingRad: number | null;
}

export const EMPTY_AUDIO_COMPASS_WEATHER: Readonly<AudioCompassWeatherSnapshot> = {
  windSpeedMps: 0,
  stormIntensity: 0,
  severity: 'clear',
  stormCellDistM: null,
  stormBearingRad: null,
};

/** Time-to-live (ms) for transient M3 wildlife call radar blips before auto-clearing. */
export const AUDIO_COMPASS_FAUNA_CALL_TTL_MS = 15_000;

/** Altitude threshold (m) above which M6 orbital relay & rim launch cues surface on the radar. */
export const AUDIO_COMPASS_ORBITAL_ALT_M = 20_000;

/** Live M5 modular shelter enclosure & hearth state parsed from `arcward:building-enclosure`. */
export interface AudioCompassShelterSignal {
  readonly enclosure: number;
  readonly hearthWarmth: number;
  readonly hearthLit: boolean;
  readonly material: 'timber' | 'stone' | 'composite';
  readonly pressurized: boolean;
}

/** Live M5 deployed shelter respawn beacon parsed from `arcward:gear-beacon-deployed`. */
export interface AudioCompassBeaconSignal {
  readonly active: boolean;
  readonly distanceM: number | null;
  readonly bearingRad: number | null;
}

/** Live M3 wildlife herd call parsed from `arcward:fauna-call`. */
export interface AudioCompassFaunaCallSignal {
  readonly kind: 'beckon' | 'soothe' | 'scatter';
  readonly responders: number;
  readonly distanceM: number | null;
  readonly bearingRad: number | null;
  readonly tsMs: number;
}

/** Live M4/M5 transit relay status parsed from `arcward:transit-relay-repaired`. */
export interface AudioCompassTransitRelaySignal {
  readonly stage: 'damaged' | 'salvaged' | 'online';
  readonly corridorKind: 'tube' | 'rim-wall';
  readonly distanceM: number | null;
  readonly bearingRad: number | null;
}

/** Aggregated live M3/M4/M5/M6 cross-feature signals displayed in Audio Compass v5 radar. */
export interface AudioCompassLiveSignals {
  readonly shelter: AudioCompassShelterSignal | null;
  readonly beacon: AudioCompassBeaconSignal | null;
  readonly faunaCall: AudioCompassFaunaCallSignal | null;
  readonly transitRelay: AudioCompassTransitRelaySignal | null;
}

export const EMPTY_AUDIO_COMPASS_LIVE_SIGNALS: Readonly<AudioCompassLiveSignals> = {
  shelter: null,
  beacon: null,
  faunaCall: null,
  transitRelay: null,
};

/** Parses `arcward:building-enclosure` detail safely into an `AudioCompassShelterSignal`. */
export function parseAudioCompassShelterDetail(
  detail: Record<string, unknown> | null | undefined,
): AudioCompassShelterSignal | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rawEnc = own(detail, 'enclosure');
  const rawWarmth = own(detail, 'hearthWarmth');
  const rawLit = own(detail, 'hearthLit');
  const enclosure =
    typeof rawEnc === 'number' && Number.isFinite(rawEnc) ? Math.max(0, Math.min(1, rawEnc)) : 0;
  const hearthWarmth =
    typeof rawWarmth === 'number' && Number.isFinite(rawWarmth)
      ? Math.max(0, Math.min(1, rawWarmth))
      : 0;
  const hearthLit = typeof rawLit === 'boolean' ? rawLit : enclosure > 0.02 && hearthWarmth > 0.05;
  if (enclosure <= 0.02 && !hearthLit) return null;
  const rawMat = own(detail, 'dominantMaterial') ?? own(detail, 'material');
  const material: 'timber' | 'stone' | 'composite' =
    rawMat === 'stone' || rawMat === 'composite' || rawMat === 'timber' ? rawMat : 'timber';
  return {
    enclosure,
    hearthWarmth,
    hearthLit,
    material,
    pressurized: Boolean(own(detail, 'pressurized')),
  };
}

/** Parses `arcward:gear-beacon-deployed` detail safely into an `AudioCompassBeaconSignal`. */
export function parseAudioCompassBeaconDetail(
  detail: Record<string, unknown> | null | undefined,
): AudioCompassBeaconSignal | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
    return { active: true, distanceM: null, bearingRad: null };
  }
  const rawActive = own(detail, 'active');
  const active = typeof rawActive === 'boolean' ? rawActive : true;
  if (!active) return null;
  const rawDist = own(detail, 'distanceM');
  const rawBearing = own(detail, 'bearingRad');
  const distanceM =
    typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 0
      ? Math.round(rawDist)
      : null;
  const bearingRad =
    typeof rawBearing === 'number' && Number.isFinite(rawBearing)
      ? normalizeAngleRad(rawBearing)
      : null;
  return { active: true, distanceM, bearingRad };
}

/** Parses `arcward:fauna-call` detail safely into an `AudioCompassFaunaCallSignal`. */
export function parseAudioCompassFaunaCallDetail(
  detail: Record<string, unknown> | null | undefined,
  nowMs = 0,
): AudioCompassFaunaCallSignal | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rawKind = own(detail, 'kind');
  const kind: 'beckon' | 'soothe' | 'scatter' | null =
    rawKind === 'beckon' || rawKind === 'soothe' || rawKind === 'scatter' ? rawKind : null;
  if (!kind) return null;
  const rawResp = own(detail, 'responders');
  const rawAffected = own(detail, 'affectedCount');
  const responders =
    typeof rawResp === 'number' && Number.isFinite(rawResp) && rawResp >= 0
      ? Math.floor(rawResp)
      : typeof rawAffected === 'number' && Number.isFinite(rawAffected) && rawAffected >= 0
        ? Math.floor(rawAffected)
        : 0;
  const rawDist = own(detail, 'distanceM');
  const distanceM =
    typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 0
      ? Math.round(rawDist)
      : null;
  const rawBearing = own(detail, 'bearingRad');
  const bearingRad =
    typeof rawBearing === 'number' && Number.isFinite(rawBearing)
      ? normalizeAngleRad(rawBearing)
      : null;
  const rawTs = own(detail, 'tsMs');
  const tsMs =
    typeof rawTs === 'number' && Number.isFinite(rawTs)
      ? rawTs
      : Number.isFinite(nowMs)
        ? nowMs
        : 0;
  return { kind, responders, distanceM, bearingRad, tsMs };
}

/** Parses `arcward:transit-relay-repaired` detail safely into an `AudioCompassTransitRelaySignal`. */
export function parseAudioCompassTransitRelayDetail(
  detail: Record<string, unknown> | null | undefined,
): AudioCompassTransitRelaySignal | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rawStage = own(detail, 'stage');
  const stage: 'damaged' | 'salvaged' | 'online' =
    rawStage === 'online' || rawStage === 'salvaged' || rawStage === 'damaged'
      ? rawStage
      : 'online';
  const corridorKind: 'tube' | 'rim-wall' =
    own(detail, 'corridorKind') === 'rim-wall' ? 'rim-wall' : 'tube';
  const rawDist = own(detail, 'distanceM');
  const distanceM =
    typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 0
      ? Math.round(rawDist)
      : null;
  const rawBearing = own(detail, 'bearingRad');
  const bearingRad =
    typeof rawBearing === 'number' && Number.isFinite(rawBearing)
      ? normalizeAngleRad(rawBearing)
      : null;
  return { stage, corridorKind, distanceM, bearingRad };
}

export function isAudioCompassCueCategory(value: unknown): value is AudioCompassCueCategory {
  return (
    typeof value === 'string' && (AUDIO_COMPASS_CUE_CATEGORIES as readonly string[]).includes(value)
  );
}

/**
 * Resolves live habitat acoustic mode (`Atmospheric` vs `Airless Vacuum — Silent`) and
 * O'Neill Option B strip status (`Land Strip k/N` vs `Glass Window Strip k/N`), normalizing
 * both even (`6`) and odd (`3`) Option B band counts identically to `packages/render/src/sky/oneill.ts`.
 */
export function resolveAudioCompassHabitatStatus(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'oceanFraction'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  pos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'> | null | undefined,
): AudioCompassHabitatStatus {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const safePos = pos && typeof pos === 'object' && !Array.isArray(pos) ? pos : undefined;
  const rawDensity = safeSpec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const isAirless = airDensity <= AUDIO_COMPASS_VACUUM_DENSITY;
  const isWrecked =
    typeof safeSpec?.condition === 'string' &&
    safeSpec.condition.trim().toLowerCase() === 'wrecked';
  const isSilent = isAirless || isWrecked;
  const modeLabel = isAirless
    ? 'Airless Vacuum — Silent'
    : isWrecked
      ? 'Wrecked Hulk — Silent'
      : 'Atmospheric';
  const soundscapeClass = resolveAudioCompassSoundscapeClass(safeSpec);

  const isCaps = safeSpec?.ends === 'caps';
  const bandPairs = resolveAudioCompassOptionBBandPairs(safeSpec);
  const hasBands =
    bandPairs > 0 &&
    typeof safeSpec?.circumferenceM === 'number' &&
    Number.isFinite(safeSpec.circumferenceM) &&
    safeSpec.circumferenceM > 0;

  if (hasBands && safePos) {
    const circ = safeSpec.circumferenceM as number;
    const wrappedS = wrapAudioCompassAbsS(safePos, circ);
    const stripCount = bandPairs * 2;
    const stripIdx = Math.floor((wrappedS / circ) * stripCount) % stripCount;
    const isWindow = stripIdx % 2 === 1;
    const stripNumber = Math.floor(stripIdx / 2) + 1;
    const stripTotalOfKind = bandPairs;
    const detailLabel = isWindow
      ? `Glass Window Strip ${stripNumber}/${stripTotalOfKind}`
      : `Land Strip ${stripNumber}/${stripTotalOfKind}`;
    const zoneStatusLabel = isWindow ? 'Glass Window · Muted' : detailLabel;
    return {
      isAirless,
      isWrecked,
      isSilent,
      airDensity,
      isOneillOptionB: true,
      stripKind: isWindow ? 'window' : 'land',
      stripNumber,
      stripTotalOfKind,
      modeLabel,
      detailLabel,
      zoneStatusLabel,
      soundscapeClass,
      summaryLabel: `${modeLabel} · ${detailLabel} · ${soundscapeClass}`,
    };
  }

  const detailLabel = isCaps ? 'Enclosed Cylinder' : 'Open Ring';
  return {
    isAirless,
    isWrecked,
    isSilent,
    airDensity,
    isOneillOptionB: false,
    stripKind: 'open',
    stripNumber: 0,
    stripTotalOfKind: 0,
    modeLabel,
    detailLabel,
    zoneStatusLabel: detailLabel,
    soundscapeClass,
    summaryLabel: `${modeLabel} · ${detailLabel} · ${soundscapeClass}`,
  };
}

/** Parses optional `arcward:weather` or `arcward:weather-coupled` detail payloads safely. */
export function parseAudioCompassWeatherDetail(
  detail: Record<string, unknown> | null | undefined,
): AudioCompassWeatherSnapshot {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
    return { ...EMPTY_AUDIO_COMPASS_WEATHER };
  }
  const rawWind = own(detail, 'windSpeedMps');
  const windSpeedMps =
    typeof rawWind === 'number' && Number.isFinite(rawWind) ? Math.max(0, rawWind) : 0;
  let stormIntensity = 0;
  const rawStorm = own(detail, 'stormIntensity');
  const rawInt = own(detail, 'intensity');
  const rawSev = own(detail, 'severity');
  if (typeof rawStorm === 'number' && Number.isFinite(rawStorm)) {
    stormIntensity = Math.max(0, Math.min(1, rawStorm));
  } else if (typeof rawInt === 'number' && Number.isFinite(rawInt)) {
    stormIntensity = Math.max(0, Math.min(1, rawInt));
  } else if (typeof rawSev === 'string') {
    const s = rawSev.trim().toLowerCase();
    if (s === 'storm' || s === 'warning' || s === 'severe') stormIntensity = 0.85;
    else if (s === 'gale' || s === 'watch') stormIntensity = 0.5;
    else if (s === 'rain' || s === 'squall' || s === 'breeze') stormIntensity = 0.25;
  }
  const severity =
    typeof rawSev === 'string' && rawSev.trim().length > 0
      ? rawSev.trim().toLowerCase()
      : stormIntensity >= 0.65
        ? 'storm'
        : stormIntensity >= 0.3
          ? 'squall'
          : windSpeedMps >= 12
            ? 'breeze'
            : 'clear';
  const rawDist = own(detail, 'stormCellDistM');
  const stormCellDistM =
    typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 0
      ? Math.round(rawDist)
      : null;
  const rawStormAz = own(detail, 'stormAzRad');
  const rawWindDir = own(detail, 'windDirectionRad');
  const stormBearingRad =
    typeof rawStormAz === 'number' && Number.isFinite(rawStormAz)
      ? normalizeAngleRad(rawStormAz)
      : typeof rawWindDir === 'number' && Number.isFinite(rawWindDir)
        ? normalizeAngleRad(rawWindDir)
        : null;

  return {
    windSpeedMps,
    stormIntensity,
    severity,
    stormCellDistM,
    stormBearingRad,
  };
}

export interface BuildSpatialCueRadarInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly mono: boolean;
  readonly habitat: AudioCompassHabitatStatus;
  readonly weather: Readonly<AudioCompassWeatherSnapshot>;
  readonly landmark?: LandmarkTarget | null;
  /** Optional live M3/M4/M5/M6 cross-feature signals (shelter, beacon, fauna call, transit relay). */
  readonly signals?: Readonly<AudioCompassLiveSignals> | null;
  /** Optional current timestamp (ms) used to expire transient wildlife call blips cleanly. */
  readonly nowMs?: number;
}

/**
 * Builds deterministic, habitat-aware spatial cues across `navigation`, `nature`, and `weather`.
 * Suppresses atmospheric `nature` and `weather` audio cues cleanly when `habitat.isAirless === true`.
 */
export function buildSpatialCueRadar(input: BuildSpatialCueRadarInput): SpatialRadarCue[] {
  const cues: SpatialRadarCue[] = [];
  const target = input.landmark ?? findNearestRingLandmark(input.spec, input.pos);
  const relAz = normalizeAngleRad(target.bearingRad - input.yawRad);
  const dir = describeRelativeDirection(relAz);

  // 1. Navigation cue: nearest deterministic landmark (available even in silent vacuum/wrecked worlds as visual bearing).
  cues.push({
    id: 'nav-nearest-landmark',
    category: 'navigation',
    label: input.habitat.isSilent ? `${target.label} (visual bearing)` : target.label,
    distanceM: Math.round(target.distanceM),
    bearingDeg: yawRadToBearingDeg(target.bearingRad),
    relativePhrase: dir.phrase,
    panDirection: input.mono ? 'center' : dir.panDirection,
    intensity: 0.8,
  });

  const signals = input.signals ?? null;
  const h = Number.isFinite(input.pos.h) ? input.pos.h : 0;

  // 1b. M5 Deployed Shelter Respawn Beacon (visual/radio homing bearing even in airless vacuum).
  if (signals?.beacon?.active) {
    const b = signals.beacon;
    const bDir =
      b.bearingRad !== null
        ? describeRelativeDirection(normalizeAngleRad(b.bearingRad - input.yawRad))
        : { phrase: 'nearby', panDirection: 'center' as const };
    cues.push({
      id: 'nav-shelter-beacon',
      category: 'navigation',
      label: input.habitat.isSilent
        ? 'Shelter Respawn Beacon (radio bearing)'
        : 'Shelter Respawn Beacon',
      distanceM: b.distanceM,
      bearingDeg: b.bearingRad !== null ? yawRadToBearingDeg(b.bearingRad) : null,
      relativePhrase: bDir.phrase,
      panDirection: input.mono ? 'center' : bDir.panDirection,
      intensity: 0.76,
    });
  }

  // 1c. M4/M5 Repaired Transit Relay (tube / rim-wall corridor homing cue).
  if (signals?.transitRelay && signals.transitRelay.stage !== 'damaged') {
    const tr = signals.transitRelay;
    const trDir =
      tr.bearingRad !== null
        ? describeRelativeDirection(normalizeAngleRad(tr.bearingRad - input.yawRad))
        : { phrase: 'corridor', panDirection: 'center' as const };
    const stageLabel = tr.stage === 'online' ? 'Online' : 'Salvaged';
    const lineLabel = tr.corridorKind === 'rim-wall' ? 'Rim-Wall' : 'Under-Floor Tube';
    cues.push({
      id: 'nav-transit-relay',
      category: 'navigation',
      label: `Transit Relay · ${stageLabel} (${lineLabel})`,
      distanceM: tr.distanceM,
      bearingDeg: tr.bearingRad !== null ? yawRadToBearingDeg(tr.bearingRad) : null,
      relativePhrase: trDir.phrase,
      panDirection: input.mono ? 'center' : trDir.panDirection,
      intensity: tr.stage === 'online' ? 0.72 : 0.56,
    });
  }

  // 1d. M6 Orbital Relay & Rim Launch Corridor cue when flying at orbital / high-rim altitude.
  if (h >= AUDIO_COMPASS_ORBITAL_ALT_M) {
    cues.push({
      id: 'nav-orbital-relay',
      category: 'navigation',
      label:
        input.spec?.ends === 'caps'
          ? 'Orbital Relay & Axial Docking Corridor'
          : 'Orbital Relay & Rim Launch Corridor',
      distanceM: Math.round(h),
      bearingDeg: null,
      relativePhrase: 'orbital',
      panDirection: 'center',
      intensity: 0.68,
    });
  }

  // 1e. M5 Pressurized Shelter Dome hearth cue remains audible inside pressurized vacuum domes.
  if (input.habitat.isSilent) {
    if (signals?.shelter?.pressurized && signals.shelter.enclosure > 0.02) {
      const encPct = Math.round(signals.shelter.enclosure * 100);
      cues.push({
        id: 'habitat-shelter-hearth',
        category: 'habitat',
        label: signals.shelter.hearthLit
          ? `Pressurized Shelter Dome · Hearth Lit (${encPct}%)`
          : `Pressurized Shelter Dome (${encPct}%)`,
        distanceM: null,
        bearingDeg: null,
        relativePhrase: 'enclosed',
        panDirection: 'center',
        intensity: signals.shelter.hearthLit ? 0.68 : 0.45,
      });
    }
    return cues;
  }

  // 2. Nature / Habitat cue: reflects O'Neill Option B glass strips, axial zero-G cavern,
  // volcanic geothermal vents, glacial/alpine ice shelves, sea stacks, cenotes, deltas, or canopy.
  const genId =
    typeof (input.spec as { generator?: unknown } | null | undefined)?.generator === 'string'
      ? ((input.spec as { generator?: string }).generator as string)
      : '';
  const isCaps = input.spec?.ends === 'caps';
  const radiusM =
    typeof input.spec?.radiusM === 'number' &&
    Number.isFinite(input.spec.radiusM) &&
    input.spec.radiusM > 0
      ? input.spec.radiusM
      : 3_200;
  const oceanFraction =
    typeof input.spec?.oceanFraction === 'number' && Number.isFinite(input.spec.oceanFraction)
      ? input.spec.oceanFraction
      : 0.4;

  if (input.habitat.stripKind === 'window') {
    cues.push({
      id: 'nature-optionb-window',
      category: 'nature',
      label: 'Glass Window Shimmer (Surface Muted)',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'overhead',
      panDirection: 'center',
      intensity: 0.55,
    });
  } else if (isCaps && h >= radiusM * 0.35) {
    cues.push({
      id: 'nature-axial-air',
      category: 'nature',
      label: 'Axial-Hub Cavern Air',
      distanceM: Math.max(0, Math.round(radiusM - h)),
      bearingDeg: null,
      relativePhrase: 'overhead',
      panDirection: 'center',
      intensity: 0.6,
    });
  } else if (oceanFraction > 0.05 && h < -0.25) {
    cues.push({
      id: 'nature-submerged',
      category: 'nature',
      label: 'Underwater Hydrophone',
      distanceM: Math.round(Math.abs(h)),
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.7,
    });
  } else if (genId === 'volcanic-caldera-v1' && h <= 320) {
    cues.push({
      id: 'nature-volcanic-geothermal',
      category: 'nature',
      label: 'Geothermal Steam Vents & Sub-Tremor',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.68,
    });
  } else if (genId === 'glacial-lagoons-v1') {
    cues.push({
      id: 'nature-glacial-lagoon',
      category: 'nature',
      label: 'Proglacial Calving Ice & Brash Slush',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.66,
    });
  } else if (genId === 'glacial-icecap-v1' || genId === 'alpine-fjord-v1') {
    cues.push({
      id: 'nature-glacial-ice',
      category: 'nature',
      label: 'Glacial Ice-Shelf & Spindrift',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.64,
    });
  } else if (genId === 'badlands-hoodoos-v1') {
    cues.push({
      id: 'nature-badlands-flutes',
      category: 'nature',
      label: 'Aeolian Hoodoo Flutes & Arroyos',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.58,
    });
  } else if (genId === 'sea-stacks-v1') {
    cues.push({
      id: 'nature-sea-stacks',
      category: 'nature',
      label: 'Sea-Stack Headland Surf & Gulls',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'nearby',
      panDirection: 'center',
      intensity: 0.62,
    });
  } else if (genId === 'limestone-cenotes-v1') {
    cues.push({
      id: 'nature-cenote-karst',
      category: 'nature',
      label: 'Turquoise Cenote · Cavern Drip & Echoes',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.62,
    });
  } else if (genId === 'mangrove-deltas-v1') {
    cues.push({
      id: 'nature-mangrove-delta',
      category: 'nature',
      label: 'Tidal Mangrove Current & Chorus',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.6,
    });
  } else if (genId === 'obsidian-steppes-v1') {
    cues.push({
      id: 'nature-obsidian-steppes',
      category: 'nature',
      label: 'Obsidian Scarp Wind & Rift Echo',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.58,
    });
  } else if (genId === 'bioluminescent-fjords-v1') {
    cues.push({
      id: 'nature-bioluminescent-fjord',
      category: 'nature',
      label: 'Bioluminescent Fjord Tidal Wash & Cliff Echo',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.62,
    });
  } else if (genId === 'redwood-calderas-v1') {
    cues.push({
      id: 'nature-redwood-caldera',
      category: 'nature',
      label: 'Redwood Caldera Canopy Wind & Thermal Springs',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.6,
    });
  } else if (
    genId === 'braided-delta-v1' ||
    genId === 'karst-towers-v1' ||
    genId === 'cloud-forest-v1'
  ) {
    cues.push({
      id: 'nature-river-rapids',
      category: 'nature',
      label: 'River Rapids & Cascades',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'nearby',
      panDirection: 'center',
      intensity: 0.6,
    });
  } else if (oceanFraction > 0.05 && h <= 18) {
    cues.push({
      id: 'nature-coastal-surf',
      category: 'nature',
      label: 'Coastal Surf',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'nearby',
      panDirection: 'center',
      intensity: 0.55,
    });
  } else if (h >= 450 || genId === 'fist-of-god-v1') {
    cues.push({
      id: 'nature-alpine-wind',
      category: 'nature',
      label: 'Alpine Ridge Wind',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.6,
    });
  } else if (
    genId === 'desert-dunes-v1' ||
    genId === 'mesa-buttes-v1' ||
    genId === 'salt-flats-v1'
  ) {
    cues.push({
      id: 'nature-arid-basin',
      category: 'nature',
      label: 'Arid Basin Wind',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.48,
    });
  } else {
    cues.push({
      id: 'nature-canopy-breeze',
      category: 'nature',
      label: 'Woodland Canopy Breeze',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.45,
    });
  }

  // 2b. Live M3 Wildlife Herd Call cue (active within 15 s TTL, non-combat beckon/soothe/scatter).
  if (signals?.faunaCall) {
    const fc = signals.faunaCall;
    const now =
      typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : fc.tsMs;
    const ageMs = now - fc.tsMs;
    if (ageMs >= 0 && ageMs <= AUDIO_COMPASS_FAUNA_CALL_TTL_MS) {
      const fcDir =
        fc.bearingRad !== null
          ? describeRelativeDirection(normalizeAngleRad(fc.bearingRad - input.yawRad))
          : { phrase: 'nearby', panDirection: 'center' as const };
      const kindLabel =
        fc.kind === 'beckon' ? 'Beckon' : fc.kind === 'soothe' ? 'Soothe' : 'Scatter';
      const respPart = fc.responders > 0 ? ` (${fc.responders} responding)` : '';
      cues.push({
        id: 'nature-fauna-call',
        category: 'nature',
        label: `Wildlife Call · ${kindLabel}${respPart}`,
        distanceM: fc.distanceM,
        bearingDeg: fc.bearingRad !== null ? yawRadToBearingDeg(fc.bearingRad) : null,
        relativePhrase: fcDir.phrase,
        panDirection: input.mono ? 'center' : fcDir.panDirection,
        intensity: 0.72,
      });
    }
  }

  // 3. Weather cue: live storm front / wind direction when active, else calm air readout.
  const w = input.weather;
  if (w.stormIntensity >= 0.25 || w.windSpeedMps >= 12) {
    const stormRel =
      w.stormBearingRad !== null ? normalizeAngleRad(w.stormBearingRad - input.yawRad) : 0;
    const stormDir =
      w.stormBearingRad !== null
        ? describeRelativeDirection(stormRel)
        : { phrase: 'around', panDirection: 'center' as const };
    const weatherLabel =
      w.stormIntensity >= 0.65
        ? `Storm Front (${Math.round(w.windSpeedMps)} m/s)`
        : w.stormIntensity >= 0.25
          ? `Rain Squall (${Math.round(w.windSpeedMps)} m/s)`
          : `Wind Gusts (${Math.round(w.windSpeedMps)} m/s)`;
    cues.push({
      id: 'weather-active',
      category: 'weather',
      label: weatherLabel,
      distanceM: w.stormCellDistM,
      bearingDeg: w.stormBearingRad !== null ? yawRadToBearingDeg(w.stormBearingRad) : null,
      relativePhrase: stormDir.phrase,
      panDirection: input.mono ? 'center' : stormDir.panDirection,
      intensity: Math.max(0.4, w.stormIntensity),
    });
  } else {
    cues.push({
      id: 'weather-calm',
      category: 'weather',
      label: 'Calm Air',
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'around',
      panDirection: 'center',
      intensity: 0.2,
    });
  }

  // 4. Habitat acoustic cue: live O'Neill interior FDN / Coriolis hull resonance vs Open Ring attenuation.
  const habitatCueLabel =
    input.habitat.stripKind === 'window'
      ? `O'Neill ${input.habitat.detailLabel} · Coriolis Hull Bed`
      : input.habitat.stripKind === 'land'
        ? `O'Neill ${input.habitat.detailLabel} · Interior FDN Hall`
        : isCaps
          ? "O'Neill Enclosed Cylinder · Interior FDN Hall"
          : `Open Ring · ${input.habitat.soundscapeClass}`;
  cues.push({
    id: 'habitat-acoustics',
    category: 'habitat',
    label: habitatCueLabel,
    distanceM: null,
    bearingDeg: null,
    relativePhrase: isCaps ? 'enclosed' : 'horizon',
    panDirection: 'center',
    intensity: isCaps ? 0.62 : 0.4,
  });

  // 4b. M5 Modular Shelter Hearth cue when inside a player-built shelter (`enclosure > 0.02`).
  if (signals?.shelter && signals.shelter.enclosure > 0.02) {
    const sh = signals.shelter;
    const encPct = Math.round(sh.enclosure * 100);
    const matLabel =
      sh.material === 'stone' ? 'Stone' : sh.material === 'composite' ? 'Composite' : 'Timber';
    cues.push({
      id: 'habitat-shelter-hearth',
      category: 'habitat',
      label: sh.hearthLit
        ? `Shelter Hearth · ${matLabel} (${encPct}% enclosed)`
        : `Modular Shelter · ${matLabel} (${encPct}% enclosed)`,
      distanceM: null,
      bearingDeg: null,
      relativePhrase: 'enclosed',
      panDirection: 'center',
      intensity: sh.hearthLit ? 0.72 : 0.48,
    });
  }

  return cues;
}

/** Filters radar cues by category (`'all'` returns all cues). */
export function filterSpatialCueRadar(
  cues: readonly SpatialRadarCue[],
  category: AudioCompassCueCategory,
): SpatialRadarCue[] {
  if (category === 'all') return [...cues];
  return cues.filter((c) => c.category === category);
}

/** Formats distance cleanly in metres (`420 m`) or kilometres (`1.4 km`). */
export function formatRadarDistance(distanceM: number | null): string {
  if (distanceM === null || !Number.isFinite(distanceM)) return '';
  const rounded = Math.max(0, Math.round(distanceM));
  if (rounded >= 1_000) return `${(rounded / 1_000).toFixed(1)} km`;
  return `${rounded} m`;
}

/** Produces a concise screen-reader-friendly `aria-live="polite"` summary for the active cue filter. */
export function formatSpatialRadarSummary(
  filteredCues: readonly SpatialRadarCue[],
  category: AudioCompassCueCategory,
  habitat: AudioCompassHabitatStatus,
): string {
  const catLabel =
    category === 'all' ? 'All cues' : `${category[0]?.toUpperCase()}${category.slice(1)}`;
  if (filteredCues.length === 0) {
    return `${habitat.summaryLabel}. ${catLabel}: none active.`;
  }
  const first = filteredCues[0] as SpatialRadarCue;
  const distPart = first.distanceM !== null ? ` ${formatRadarDistance(first.distanceM)}` : '';
  const extra = filteredCues.length > 1 ? ` (+${filteredCues.length - 1} more)` : '';
  return `${habitat.summaryLabel}. ${catLabel}: ${first.label}${distPart} ${first.relativePhrase}${extra}.`;
}

export interface AcousticSnapshotInput {
  readonly habitat: AudioCompassHabitatStatus;
  readonly bearingDeg: number;
  readonly cardinal: string;
  readonly aglM: number;
  readonly mono: boolean;
  readonly cues: readonly SpatialRadarCue[];
}

/** Formats a clean, shareable multi-line Acoustic Snapshot for 1-click clipboard export. */
export function formatAcousticSnapshotText(input: AcousticSnapshotInput): string {
  const degStr = String(Math.round(input.bearingDeg)).padStart(3, '0');
  const lines: string[] = [
    `Arcward Acoustic Snapshot — ${input.habitat.soundscapeClass}`,
    `Environment: ${input.habitat.modeLabel} | Zone: ${input.habitat.zoneStatusLabel}`,
    `Heading: ${input.cardinal} (${degStr}°) | AGL: ${Math.round(input.aglM)} m | Mix: ${input.mono ? 'Mono' : 'Stereo'}`,
  ];
  if (input.cues.length === 0) {
    lines.push('Cues: None active');
  } else {
    lines.push('Active Spatial Cues:');
    for (const cue of input.cues) {
      const parts: string[] = [];
      if (cue.distanceM !== null) parts.push(formatRadarDistance(cue.distanceM));
      if (cue.bearingDeg !== null) parts.push(`${String(cue.bearingDeg).padStart(3, '0')}°`);
      parts.push(cue.relativePhrase);
      lines.push(`- [${cue.category}] ${cue.label}: ${parts.join(' · ')}`);
    }
  }
  return lines.join('\n');
}
