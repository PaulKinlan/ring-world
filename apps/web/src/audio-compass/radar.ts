// Pure habitat-aware spatial cue radar, O'Neill Option B acoustic indicator, and category
// filtering for Audio Compass v2 (`apps/web/src/audio-compass/`).
import { absS, type RingPos, type RingSpec } from '@arcward/core';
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

/** Human-readable soundscape profile mapped across all 20 built-in world generators. */
const GENERATOR_SOUNDSCAPE_CLASSES: Readonly<Record<string, string>> = {
  'ring-v1': 'Ring Habitat Temperate',
  'oneill-habitat-v1': "O'Neill Interior FDN",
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
};

/** Returns all built-in generator IDs mapped in Audio Compass soundscape profiles (20/20). */
export function listAudioCompassGeneratorIds(): readonly string[] {
  return Object.keys(GENERATOR_SOUNDSCAPE_CLASSES);
}

/** Resolves a concise acoustic soundscape class label for any pluggable generator ID. */
export function resolveAudioCompassSoundscapeClass(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): string {
  const gen = typeof spec?.generator === 'string' ? spec.generator : '';
  if (gen && Object.hasOwn(GENERATOR_SOUNDSCAPE_CLASSES, gen)) {
    return GENERATOR_SOUNDSCAPE_CLASSES[gen] as string;
  }
  if (spec?.ends === 'caps') {
    return typeof spec.bands === 'number' && spec.bands >= 2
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
  /** Active generator procedural soundscape class (across all 18 built-in generators). */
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
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const isAirless = airDensity <= AUDIO_COMPASS_VACUUM_DENSITY;
  const isWrecked = spec?.condition === 'wrecked';
  const isSilent = isAirless || isWrecked;
  const modeLabel = isAirless
    ? 'Airless Vacuum — Silent'
    : isWrecked
      ? 'Wrecked Hulk — Silent'
      : 'Atmospheric';
  const soundscapeClass = resolveAudioCompassSoundscapeClass(spec);

  const isCaps = spec?.ends === 'caps';
  const hasBands =
    isCaps &&
    typeof spec?.bands === 'number' &&
    Number.isFinite(spec.bands) &&
    spec.bands >= 2 &&
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0;

  if (hasBands && pos) {
    const circ = spec.circumferenceM as number;
    const rawS = absS(pos);
    const wrappedS = ((rawS % circ) + circ) % circ;
    const n = Math.floor(spec.bands as number);
    const stripCount = n % 2 === 0 ? n : n * 2;
    const stripIdx = Math.floor((wrappedS / circ) * stripCount) % stripCount;
    const isWindow = stripIdx % 2 === 1;
    const stripNumber = Math.floor(stripIdx / 2) + 1;
    const stripTotalOfKind = Math.max(1, Math.floor(stripCount / 2));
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
  const windSpeedMps =
    typeof detail.windSpeedMps === 'number' && Number.isFinite(detail.windSpeedMps)
      ? Math.max(0, detail.windSpeedMps)
      : 0;
  let stormIntensity = 0;
  if (typeof detail.stormIntensity === 'number' && Number.isFinite(detail.stormIntensity)) {
    stormIntensity = Math.max(0, Math.min(1, detail.stormIntensity));
  } else if (typeof detail.intensity === 'number' && Number.isFinite(detail.intensity)) {
    stormIntensity = Math.max(0, Math.min(1, detail.intensity));
  } else if (typeof detail.severity === 'string') {
    const s = detail.severity.toLowerCase();
    if (s === 'storm' || s === 'warning' || s === 'severe') stormIntensity = 0.85;
    else if (s === 'gale' || s === 'watch') stormIntensity = 0.5;
    else if (s === 'rain' || s === 'squall' || s === 'breeze') stormIntensity = 0.25;
  }
  const severity =
    typeof detail.severity === 'string' && detail.severity.trim().length > 0
      ? detail.severity.trim().toLowerCase()
      : stormIntensity >= 0.65
        ? 'storm'
        : stormIntensity >= 0.3
          ? 'squall'
          : windSpeedMps >= 12
            ? 'breeze'
            : 'clear';
  const stormCellDistM =
    typeof detail.stormCellDistM === 'number' &&
    Number.isFinite(detail.stormCellDistM) &&
    detail.stormCellDistM >= 0
      ? Math.round(detail.stormCellDistM)
      : null;
  const stormBearingRad =
    typeof detail.stormAzRad === 'number' && Number.isFinite(detail.stormAzRad)
      ? normalizeAngleRad(detail.stormAzRad)
      : typeof detail.windDirectionRad === 'number' && Number.isFinite(detail.windDirectionRad)
        ? normalizeAngleRad(detail.windDirectionRad)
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

  if (input.habitat.isSilent) {
    return cues;
  }

  // 2. Nature / Habitat cue: reflects O'Neill Option B glass strips, axial zero-G cavern,
  // volcanic geothermal vents, glacial/alpine ice shelves, braided river rapids, coast, or canopy.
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
  const h = Number.isFinite(input.pos.h) ? input.pos.h : 0;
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
