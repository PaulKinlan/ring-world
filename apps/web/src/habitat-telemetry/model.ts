// Pure physics & habitat telemetry model for `?flags=habitat-telemetry`:
// - O'Neill Cylinder (`ends === 'caps'`): live effective gravity `g(h, v_s)`, Coriolis Δg, axial
//   microgravity zone (`surface` / `low-g` / `micro-g` / `zero-g`), end-cap distance, and exact
//   `#3109` Option B Land vs. Window strip classification (`bands: 6` -> 3 land + 3 window strips).
// - Open Ringworld (`ends !== 'caps'`): AGL altitude, ground/air speed, wrap-safe Level-5 `2,048 m`
//   multiplayer region `(rs, ru)`, and rim-wall distance.
// - v2: active generator/habitat badge, live `tAt()` local solar clock (`HH:MM LT` + phase),
//   live `arcward:weather` wind/precip/storm extraction, and 1-click Markdown astrophysics card.
// - v3 (#4132, Refs #2219): readable generator profile (18+ built-in generators), surface `g0` vs
//   effective `g(h)`, atmospheric state (`Breathable | Thin | Airless Vacuum`), Option B strip
//   seam proximity (`m`/`km`, normalizing even `6` & odd `3` bands), and 1-click telemetry snapshot.
// - v4: full 26/26 live generator parity (`Object.hasOwn`-safe + 27+ fallback), defaulted Option B
//   `3L+3W` (`ends === 'caps'` + `oneill-banded-v1` with omitted/non-finite `bands`, honoring
//   explicit Option A `bands: 1`), and `html.aw-clean`/`body.aw-clean` hotkey guards.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Canonical query flag enabling Live Habitat & Microgravity Flight Telemetry. */
export const HABITAT_TELEMETRY_FLAG = 'habitat-telemetry';

/** Collision-free keyboard shortcut (`Alt+Shift+Y`) toggling the expanded telemetry strip. */
export const HABITAT_TELEMETRY_TOGGLE_KEY = 'KeyY';

/** CustomEvent dispatched on `document` whenever telemetry updates or expands/collapses. */
export const HABITAT_TELEMETRY_EVENT = 'arcward:habitat-telemetry';

/** CustomEvent listened on `window` (+ `document` fallback) from `?flags=weather`. */
export const HABITAT_WEATHER_EVENT = 'arcward:weather';

/** Level-5 multiplayer region tile edge in metres (`2,048 m`). */
export const LEVEL5_REGION_EDGE_M = 2_048;

const STANDARD_G_MPS2 = 9.80665;
const DEFAULT_SOLAR_DAY_FRACTION = 0.38;
export const MAX_HABITAT_LABEL_CHARS = 96;

function sanitizeHabitatText(
  raw: unknown,
  fallback: string,
  maxLen = MAX_HABITAT_LABEL_CHARS,
): string {
  if (typeof raw !== 'string') return fallback;
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i];
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : fallback;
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

/**
 * Overflow-safe circumferential position wrap in `[0, circumferenceM)` using `TILE_BASE_M`
 * modular tile reduction so extreme `ts0 = 1e305` never overflows `ts0 * TILE_BASE_M` to `NaN`.
 */
export function wrapHabitatAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const wrapped = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(wrapped) || wrapped === 0 ? 0 : wrapped;
}

export type MicrogravityZone = 'surface' | 'low-g' | 'micro-g' | 'zero-g';

export type AtmosphereState = 'Breathable' | 'Thin' | 'Airless Vacuum';

export type SolarPhase = 'Dawn' | 'Day' | 'Twilight' | 'Night';

export interface SolarClockSnapshot {
  readonly dayFraction: number;
  readonly localTimeLabel: string;
  readonly phase: SolarPhase;
}

export interface HabitatWeatherSummary {
  readonly windSpeedMps: number;
  readonly precipKind: string;
  readonly precipRate: number;
  readonly stormSeverity: string;
  readonly summaryLabel: string;
}

export interface StripBadge {
  readonly kind: 'continuous' | 'land' | 'window';
  readonly index: number;
  readonly total: number;
  readonly label: string;
}

export interface HabitatTelemetrySnapshot {
  readonly isCylinder: boolean;
  readonly ringName: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly habitatModeLabel: string;
  readonly radiusM: number;
  readonly circumferenceM: number;
  readonly absSM: number;
  readonly uM: number;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly speedMps: number;
  readonly spinwardSpeedMps: number;
  /** Distance to nearest end-cap (`ends === 'caps'`) or rim wall (`ends !== 'caps'`), metres. */
  readonly boundaryDistM: number;
  readonly surfaceGravityG: number;
  readonly effectiveGravityG: number;
  readonly coriolisG: number;
  readonly zeroGFactor: number;
  readonly microgravityZone: MicrogravityZone;
  readonly atmosphereDensity: number;
  readonly atmosphereState: AtmosphereState;
  readonly stripBadge: StripBadge;
  /** Distance in metres to the nearest Option B Land/Window seam, or `null` on Open Rings & Option A. */
  readonly stripSeamProximityM: number | null;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly solarClock: SolarClockSnapshot;
  readonly weather: HabitatWeatherSummary | null;
}

export interface HabitatTelemetryExtras {
  readonly dayFraction?: number | null;
  readonly weather?: HabitatWeatherSummary | null;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

/** True iff `spec` describes a closed O'Neill cylinder (`ends === 'caps'`). */
export function isCylinderSpec(spec: Pick<RingSpec, 'ends'> | null | undefined): boolean {
  return Boolean(spec && typeof spec === 'object' && !Array.isArray(spec) && spec.ends === 'caps');
}

/** Curated display labels across all 26+ live registered world generators (plus legacy aliases). */
export const HABITAT_GENERATOR_LABELS: Readonly<Record<string, string>> = {
  'ring-v1': 'Ring Continents',
  'archipelago-v1': 'Archipelago',
  'canyon-rift-v1': 'Canyon Rift',
  'alpine-fjord-v1': 'Alpine Fjord',
  'terraced-garden-v1': 'Terraced Garden',
  'volcanic-caldera-v1': 'Volcanic Caldera',
  'coral-atoll-v1': 'Coral Atoll',
  'desert-dunes-v1': 'Desert Dunes',
  'glacial-icecap-v1': 'Glacial Icecap',
  'karst-towers-v1': 'Karst Towers',
  'braided-delta-v1': 'Braided Delta',
  'mesa-buttes-v1': 'Mesa Buttes',
  'basalt-columns-v1': 'Basalt Columns',
  'salt-flats-v1': 'Salar Salt Flats',
  'cloud-forest-v1': 'Tepui Cloud Forest',
  'fist-of-god-v1': 'Fist of God',
  'oneill-habitat-v1': "O'Neill Habitat",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Banded 3+3",
  'badlands-hoodoos-v1': 'Badlands Hoodoos',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjords',
  'glacial-lagoons-v1': 'Glacial Lagoons',
  'limestone-cenotes-v1': 'Limestone Cenotes',
  'mangrove-deltas-v1': 'Mangrove Deltas',
  'obsidian-steppes-v1': 'Obsidian Steppes',
  'redwood-calderas-v1': 'Redwood Calderas',
  'sea-stacks-v1': 'Sea Stacks',
  'oneill-valley-v1': "O'Neill Valley",
  'rama-sea-v1': 'Rama Sea',
};

/** Prototype-safe check for whether `raw` matches a curated habitat telemetry generator label. */
export function hasCuratedHabitatGenerator(raw: string | undefined): boolean {
  const clean = (raw ?? '').trim().toLowerCase();
  return clean.length > 0 && Object.hasOwn(HABITAT_GENERATOR_LABELS, clean);
}

/** Resolves the active world generator ID cleanly (`spec.generator ?? 'ring-v1'`). */
export function resolveGeneratorId(spec: Pick<RingSpec, 'generator'> | null | undefined): string {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const raw = safeSpec?.generator;
  if (typeof raw === 'string') {
    const clean = raw.trim();
    if (clean.length > 0) return clean;
  }
  return 'ring-v1';
}

/** Formats a readable world generator label across all 26+ built-in generators with prototype-safe 27+ fallback. */
export function formatGeneratorLabel(raw: string | undefined): string {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return 'Ring Continents';
  if (Object.hasOwn(HABITAT_GENERATOR_LABELS, clean)) {
    return HABITAT_GENERATOR_LABELS[clean] as string;
  }
  return clean
    .replace(/-v\d+$/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}

/** Classifies atmospheric density into `'Breathable' | 'Thin' | 'Airless Vacuum'`. */
export function classifyAtmosphereState(spec: Pick<RingSpec, 'atmosphere'> | null | undefined): {
  readonly density: number;
  readonly state: AtmosphereState;
} {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const raw = safeSpec?.atmosphere?.density;
  const density =
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw * 100) / 100) : 1;
  if (density <= 0.02) return { density, state: 'Airless Vacuum' };
  if (density < 0.45) return { density, state: 'Thin' };
  return { density, state: 'Breathable' };
}

/**
 * Resolves the alternating Land/Window pair count using `#3109`/`#3112` convention:
 * - open ring (`ends !== 'caps'`) or explicit finite `bands <= 1` -> `0` (Option A continuous land)
 * - even `bands >= 2` (e.g. `bands = 6`) -> `bands / 2` (`3` land + `3` window strips)
 * - defensive odd `bands >= 3` -> `bands`
 * - omitted or non-finite `bands` on `ends === 'caps'` with `generator === 'oneill-banded-v1'` -> `3` (`3L+3W`)
 */
export function cylinderBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 1) return 0;
    const n = Math.floor(raw);
    if (n % 2 === 0) return Math.min(12, n / 2);
    return Math.min(12, n);
  }
  return resolveGeneratorId(spec).toLowerCase() === 'oneill-banded-v1' ? 3 : 0;
}

/** Formats a concise habitat mode label (`O'Neill Option B (3L+3W)`, `O'Neill Option A`, or `Open Ring`). */
export function resolveHabitatModeLabel(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'ringClass' | 'generator'> | null | undefined,
): string {
  if (isCylinderSpec(spec)) {
    const pairs = cylinderBandPairs(spec);
    if (pairs > 0) return `O'Neill Option B (${pairs}L+${pairs}W)`;
    return "O'Neill Option A (Solid)";
  }
  const cls = sanitizeHabitatText(spec?.ringClass, 'orbital', 48);
  return `Open Ring (${cls})`;
}

/** Classifies the current circumferential position `absSM` into Land Strip / Window Strip `k/N`. */
export function resolveStripBadge(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  absSM: number,
): StripBadge {
  const pairs = cylinderBandPairs(spec);
  if (pairs <= 0 || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return { kind: 'continuous', index: 0, total: 0, label: 'Continuous Land' };
  }
  const f = floorMod(Number.isFinite(absSM) ? absSM : 0, spec.circumferenceM) / spec.circumferenceM;
  const scaled = f * pairs;
  const pairIdx = Math.min(pairs - 1, Math.max(0, Math.floor(scaled)));
  const phase = scaled - Math.floor(scaled);
  const k = pairIdx + 1;
  if (phase < 0.5) {
    return { kind: 'land', index: k, total: pairs, label: `Land Strip ${k}/${pairs}` };
  }
  return { kind: 'window', index: k, total: pairs, label: `Window Strip ${k}/${pairs}` };
}

/**
 * Computes distance in metres to the nearest Option B Land/Window seam (normalizing even `bands: 6`,
 * odd `bands: 3`, and defaulted `oneill-banded-v1` to `3L+3W`), or `null` on Open Rings & Option A cylinders.
 */
export function computeStripSeamProximityM(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  absSM: number,
): number | null {
  const pairs = cylinderBandPairs(spec);
  if (pairs <= 0 || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return null;
  }
  const totalBands = pairs * 2;
  const bandWidthM = spec.circumferenceM / totalBands;
  const wrappedS = floorMod(Number.isFinite(absSM) ? absSM : 0, spec.circumferenceM);
  const offsetInBand = floorMod(wrappedS, bandWidthM);
  const distM = Math.min(offsetInBand, bandWidthM - offsetInBand);
  return Math.max(0, Math.round(distM));
}

/**
 * Computes effective centrifugal gravity in standard `g`:
 * `g(h, v_s) = g_0 * clamp(1 - h / R, 0, 1) * max(0, 1 + v_s / v_rim)^2` on cylinders,
 * and constant `g_0` on open rings.
 */
export function computeEffectiveGravityG(
  spec: Pick<RingSpec, 'ends' | 'gravityG' | 'radiusM' | 'spinMps'> | null | undefined,
  altitudeM: number,
  spinwardSpeedMps = 0,
): { readonly effectiveGravityG: number; readonly zeroGFactor: number } {
  const g0 =
    spec &&
    typeof spec.gravityG === 'number' &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG >= 0
      ? spec.gravityG
      : 1;
  if (!isCylinderSpec(spec) || !spec) {
    return { effectiveGravityG: g0, zeroGFactor: 0 };
  }
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 3_200;
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const radialFrac = clamp01(1 - h / R);
  const zeroGFactor = clamp01(1 - radialFrac);
  const vRim =
    typeof spec.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0
      ? spec.spinMps
      : Math.sqrt(Math.max(1e-6, g0 * STANDARD_G_MPS2 * R));
  const vs = Number.isFinite(spinwardSpeedMps) ? spinwardSpeedMps : 0;
  const spinFactor = Math.max(0, 1 + vs / vRim);
  const effG = g0 * radialFrac * spinFactor * spinFactor;
  return {
    effectiveGravityG: Math.round(effG * 1_000) / 1_000,
    zeroGFactor: Math.round(zeroGFactor * 1_000) / 1_000,
  };
}

/** Computes linear spinward Coriolis weight shift `Δg = (2 * ω * v_s) / g_0` in standard `g`. */
export function computeCoriolisShiftG(
  spec: Pick<RingSpec, 'ends' | 'gravityG' | 'radiusM' | 'spinMps'> | null | undefined,
  spinwardSpeedMps = 0,
): number {
  const vs = Number.isFinite(spinwardSpeedMps) ? spinwardSpeedMps : 0;
  if (vs === 0 || !spec) return 0;
  const R =
    typeof spec.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : isCylinderSpec(spec)
        ? 3_200
        : 3e9;
  const g0 =
    typeof spec.gravityG === 'number' && Number.isFinite(spec.gravityG) && spec.gravityG >= 0
      ? spec.gravityG
      : 1;
  const vRim =
    typeof spec.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0
      ? spec.spinMps
      : Math.sqrt(Math.max(1e-6, g0 * STANDARD_G_MPS2 * R));
  const omega = vRim / R;
  const deltaG = (2 * omega * vs) / STANDARD_G_MPS2;
  const rounded = Math.round(deltaG * 1_000) / 1_000;
  return rounded === 0 ? 0 : rounded;
}

/** Classifies normalized `zeroGFactor` (`0` ground -> `1` axis) into readable microgravity zones. */
export function classifyMicrogravityZone(zeroGFactor: number): MicrogravityZone {
  const z = clamp01(zeroGFactor);
  if (z >= 0.96) return 'zero-g';
  if (z >= 0.75) return 'micro-g';
  if (z >= 0.25) return 'low-g';
  return 'surface';
}

/** Formats local solar day fraction (`0` = midnight, `0.5` = noon) into `HH:MM LT` and phase. */
export function computeSolarClock(dayFraction?: number | null): SolarClockSnapshot {
  const raw =
    typeof dayFraction === 'number' && Number.isFinite(dayFraction)
      ? dayFraction
      : DEFAULT_SOLAR_DAY_FRACTION;
  const f = floorMod(raw, 1);
  const totalMinutes = Math.floor(f * 1_440) % 1_440;
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  let phase: SolarPhase;
  if (f >= 0.21 && f < 0.3) {
    phase = 'Dawn';
  } else if (f >= 0.3 && f < 0.72) {
    phase = 'Day';
  } else if (f >= 0.72 && f < 0.82) {
    phase = 'Twilight';
  } else {
    phase = 'Night';
  }
  return {
    dayFraction: Math.round(f * 10_000) / 10_000,
    localTimeLabel: `${hh}:${mm} LT`,
    phase,
  };
}

function titleCaseToken(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 'Calm';
  return `${clean.slice(0, 1).toUpperCase()}${clean.slice(1)}`;
}

/** Extracts a concise live weather summary from an `arcward:weather` event detail (`WeatherHudSnapshot`). */
export function extractHabitatWeather(detail: unknown): HabitatWeatherSummary | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rec = detail as Record<string, unknown>;
  const rawWind = Object.hasOwn(rec, 'windSpeedMps') ? rec.windSpeedMps : undefined;
  const rawPrecipRate = Object.hasOwn(rec, 'precipRate') ? rec.precipRate : undefined;
  const rawPrecipKind = Object.hasOwn(rec, 'precipKind') ? rec.precipKind : undefined;
  const rawSeverity = Object.hasOwn(rec, 'severity') ? rec.severity : undefined;
  const rawStormDist = Object.hasOwn(rec, 'stormCellDistM') ? rec.stormCellDistM : undefined;
  const hasAnyMetric =
    typeof rawWind === 'number' ||
    typeof rawPrecipRate === 'number' ||
    typeof rawPrecipKind === 'string' ||
    typeof rawSeverity === 'string' ||
    typeof rawStormDist === 'number';
  if (!hasAnyMetric) return null;

  const windSpeedMps =
    typeof rawWind === 'number' && Number.isFinite(rawWind) && rawWind >= 0
      ? Math.round(rawWind * 10) / 10
      : 0;
  const precipRate =
    typeof rawPrecipRate === 'number' && Number.isFinite(rawPrecipRate) && rawPrecipRate >= 0
      ? Math.round(rawPrecipRate * 100) / 100
      : 0;
  const precipKind = sanitizeHabitatText(rawPrecipKind, 'none', 32).toLowerCase();
  let stormSeverity = sanitizeHabitatText(rawSeverity, 'calm', 32).toLowerCase();
  if (
    stormSeverity === 'calm' &&
    typeof rawStormDist === 'number' &&
    Number.isFinite(rawStormDist)
  ) {
    if (rawStormDist <= 12_000 || windSpeedMps >= 18 || precipRate >= 0.6) {
      stormSeverity = 'storm';
    } else if (rawStormDist <= 28_000 || windSpeedMps >= 11 || precipRate >= 0.25) {
      stormSeverity = 'advisory';
    }
  }

  const precipLabel =
    precipKind !== 'none' && precipRate > 0.02
      ? titleCaseToken(precipKind)
      : stormSeverity !== 'calm'
        ? titleCaseToken(stormSeverity)
        : 'Clear';
  const severitySuffix =
    stormSeverity !== 'calm' && precipLabel.toLowerCase() !== stormSeverity
      ? ` · ${titleCaseToken(stormSeverity)}`
      : '';
  const summaryLabel = `${precipLabel} · ${windSpeedMps.toFixed(1)} m/s${severitySuffix}`;
  return {
    windSpeedMps,
    precipKind,
    precipRate,
    stormSeverity,
    summaryLabel,
  };
}

/** Computes exact wrap-safe Level-5 (`2,048 m`) multiplayer region coordinates `(rs, ru)`. */
export function computeLevel5Region(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { readonly rs: number; readonly ru: number } {
  if (!pos || typeof pos !== 'object' || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { rs: 0, ru: 0 };
  }
  const wrappedS = wrapHabitatAbsS(pos, circumferenceM);
  const regionsAround = Math.max(1, Math.round(circumferenceM / LEVEL5_REGION_EDGE_M));
  const rs = floorMod(Math.floor(wrappedS / LEVEL5_REGION_EDGE_M), regionsAround);
  const ru = Math.floor((Number.isFinite(pos.u) ? pos.u : 0) / LEVEL5_REGION_EDGE_M);
  return { rs: rs === 0 ? 0 : rs, ru: ru === 0 ? 0 : ru };
}

/** Computes a complete habitat & flight telemetry snapshot for the current ring and pose. */
export function computeHabitatTelemetry(
  spec: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  velocity: { readonly vs: number; readonly vu: number; readonly vh: number },
  groundH?: number,
  extras?: HabitatTelemetryExtras,
): HabitatTelemetrySnapshot {
  const isCyl = isCylinderSpec(spec);
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const aglM =
    typeof groundH === 'number' && Number.isFinite(groundH)
      ? Math.max(0, h - groundH)
      : Math.max(0, h);
  const vs = Number.isFinite(velocity.vs) ? velocity.vs : 0;
  const vu = Number.isFinite(velocity.vu) ? velocity.vu : 0;
  const vh = Number.isFinite(velocity.vh) ? velocity.vh : 0;
  const speedMps = Math.round(Math.hypot(vs, vu, vh) * 10) / 10;

  const halfW = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const uVal = Number.isFinite(pos.u) ? pos.u : 0;
  const boundaryDistM = Math.max(0, Math.round(halfW - Math.abs(uVal)));

  const { effectiveGravityG, zeroGFactor } = computeEffectiveGravityG(spec, h, vs);
  const coriolisG = computeCoriolisShiftG(spec, vs);
  const microgravityZone = classifyMicrogravityZone(zeroGFactor);
  const circ =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const radiusM =
    spec && typeof spec.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : isCyl
        ? 3_200
        : 3e9;
  const absSM = wrapHabitatAbsS(pos, circ);
  const generatorId = sanitizeHabitatText(resolveGeneratorId(spec), 'ring-v1', 64);
  const generatorLabel = formatGeneratorLabel(generatorId);
  const surfaceGravityG =
    spec &&
    typeof spec.gravityG === 'number' &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG >= 0
      ? Math.round(spec.gravityG * 1_000) / 1_000
      : 1;
  const { density: atmosphereDensity, state: atmosphereState } = classifyAtmosphereState(spec);
  const stripBadge = resolveStripBadge(spec, absSM);
  const stripSeamProximityM = computeStripSeamProximityM(spec, absSM);
  const region = computeLevel5Region(pos, circ);
  const solarClock = computeSolarClock(extras?.dayFraction);
  const weather = extras?.weather ?? null;

  return {
    isCylinder: isCyl,
    ringName: sanitizeHabitatText(spec?.name, 'ring'),
    generatorId,
    generatorLabel,
    habitatModeLabel: resolveHabitatModeLabel(spec),
    radiusM,
    circumferenceM: circ,
    absSM: Math.round(absSM * 10) / 10,
    uM: Math.round(uVal * 10) / 10,
    altitudeM: Math.round(h * 10) / 10,
    aglM: Math.round(aglM * 10) / 10,
    speedMps,
    spinwardSpeedMps: Math.round(vs * 10) / 10,
    boundaryDistM,
    surfaceGravityG,
    effectiveGravityG,
    coriolisG,
    zeroGFactor,
    microgravityZone,
    atmosphereDensity,
    atmosphereState,
    stripBadge,
    stripSeamProximityM,
    region,
    solarClock,
    weather,
  };
}

/** Formats distances compactly (`850 m` / `14.2 km` / `3.00e6 km`). */
export function formatDistanceM(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return '0 m';
  if (metres >= 1_000_000_000) return `${(metres / 1_000_000_000).toFixed(2)} Gm`;
  if (metres >= 10_000) return `${(metres / 1_000).toFixed(1)} km`;
  if (metres >= 1_000) return `${(metres / 1_000).toFixed(2)} km`;
  return `${Math.round(metres)} m`;
}

/** Builds a concise, copy-ready Markdown astrophysics summary card from a telemetry snapshot. */
export function buildAstrophysicsMarkdownCard(snap: HabitatTelemetrySnapshot): string {
  const coriolisSign = snap.coriolisG > 0 ? '+' : '';
  const locationLine = snap.isCylinder
    ? `s = ${Math.round(snap.absSM)} m, u = ${Math.round(snap.uM)} m, h = ${snap.altitudeM.toFixed(1)} m (${snap.stripBadge.label}, End-Cap ${formatDistanceM(snap.boundaryDistM)})`
    : `s = ${Math.round(snap.absSM)} m, u = ${Math.round(snap.uM)} m, AGL = ${snap.aglM.toFixed(1)} m (Region (${snap.region.rs}, ${snap.region.ru}), Rim ${formatDistanceM(snap.boundaryDistM)})`;
  const weatherLine = snap.weather ? snap.weather.summaryLabel : 'Standby (enable ?flags=weather)';
  return [
    `### Arcward Habitat Astrophysics — ${snap.ringName}`,
    `- **Habitat:** ${snap.habitatModeLabel} · **Generator:** \`${snap.generatorId}\` (${snap.generatorLabel})`,
    `- **Geometry:** R = ${formatDistanceM(snap.radiusM)} · C = ${formatDistanceM(snap.circumferenceM)}`,
    `- **Gravity & Coriolis:** g₀ = ${snap.surfaceGravityG.toFixed(2)} g · g(h) = ${snap.effectiveGravityG.toFixed(2)} g (${snap.microgravityZone}) · Coriolis Δg = ${coriolisSign}${snap.coriolisG.toFixed(3)} g`,
    `- **Atmosphere:** ${snap.atmosphereState} (${snap.atmosphereDensity.toFixed(2)} atm)`,
    ...(snap.stripSeamProximityM !== null
      ? [
          `- **Option B Seam Proximity:** ${formatDistanceM(snap.stripSeamProximityM)} to nearest Land/Window seam`,
        ]
      : []),
    `- **Coordinates:** ${locationLine}`,
    `- **Solar Clock:** ${snap.solarClock.localTimeLabel} (${snap.solarClock.phase}) · **Weather:** ${weatherLine}`,
  ].join('\n');
}

/** Formats a compact plain-text Telemetry Snapshot for 1-click clipboard copy. */
export function buildTelemetrySnapshotText(snap: HabitatTelemetrySnapshot): string {
  const coriolisSign = snap.coriolisG > 0 ? '+' : '';
  const seamLine =
    snap.stripSeamProximityM !== null
      ? `Option B Strip: ${snap.stripBadge.label} (${formatDistanceM(snap.stripSeamProximityM)} to nearest seam)`
      : snap.isCylinder
        ? `Cylinder Strip: ${snap.stripBadge.label}`
        : `Region: (${snap.region.rs}, ${snap.region.ru}) · Rim ${formatDistanceM(snap.boundaryDistM)}`;
  const weatherLine = snap.weather ? snap.weather.summaryLabel : 'Standby';
  return [
    `Arcward Telemetry Snapshot — ${snap.ringName}`,
    `World: ${snap.generatorLabel} (${snap.generatorId}) · ${snap.habitatModeLabel}`,
    `Physics: g0=${snap.surfaceGravityG.toFixed(2)}g -> g(h)=${snap.effectiveGravityG.toFixed(2)}g (${snap.microgravityZone}, Δg=${coriolisSign}${snap.coriolisG.toFixed(3)}g) · Atmosphere: ${snap.atmosphereState} (${snap.atmosphereDensity.toFixed(2)} atm)`,
    `Pose: s=${Math.round(snap.absSM)} m, u=${Math.round(snap.uM)} m, h=${snap.altitudeM.toFixed(1)} m (AGL ${snap.aglM.toFixed(1)} m) · Speed ${snap.speedMps.toFixed(1)} m/s`,
    seamLine,
    `Solar: ${snap.solarClock.localTimeLabel} (${snap.solarClock.phase}) · Weather: ${weatherLine}`,
  ].join('\n');
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role');
      if (typeof role === 'string') {
        const normRole = role.trim().toLowerCase();
        if (normRole === 'textbox' || normRole === 'searchbox' || normRole === 'combobox') {
          return true;
        }
      }
      const ce = el.getAttribute('contenteditable');
      if (typeof ce === 'string' && ce.trim().toLowerCase() !== 'false') return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+Y` toggle against bare `KeyY` (`artifacts`), `Shift+Y`
 * (`sky-patrol`), Ctrl/Meta combos, IME composition, repeat, editable controls (including Shadow DOM),
 * open modal dialogs, and Clean View (`.aw-ui.aw-clean`).
 */
export function shouldToggleHabitatTelemetry(
  ev: KeyLikeEvent,
  doc?:
    | (Pick<Document, 'querySelector'> & {
        readonly documentElement?: { readonly classList?: { contains(t: string): boolean } } | null;
        readonly body?: { readonly classList?: { contains(t: string): boolean } } | null;
      })
    | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== HABITAT_TELEMETRY_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;

  if (isEditableNode(ev.target)) return false;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return false;
      }
    } catch {
      // Ignore synthetic path errors.
    }
  }

  if (doc) {
    try {
      if (doc.documentElement?.classList?.contains('aw-clean')) return false;
      if (doc.body?.classList?.contains('aw-clean')) return false;
    } catch {
      // Ignore synthetic document errors.
    }
    if (typeof doc.querySelector === 'function') {
      try {
        if (doc.querySelector('.aw-ui.aw-clean') !== null) return false;
        if (doc.querySelector('.aw-clean') !== null) return false;
        if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null) {
          return false;
        }
      } catch {
        return false;
      }
    }
  }
  return true;
}
