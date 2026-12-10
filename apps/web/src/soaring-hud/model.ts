// Pure deterministic IEEE-754 Total-Energy variometer, thermal-core centering, O'Neill low-g
// glide-ratio boost, cross-country distance tracking, and hotkey guards for `?flags=soaring-hud`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** CustomEvent name emitted on `document` whenever the soaring HUD updates. */
export const SOARING_HUD_EVENT = 'arcward:soaring-hud';

/** Full-scale symmetric variometer range in m/s (`-6..+6 m/s`). */
export const SOARING_VARIO_RANGE_MPS = 6;
/** Conversion factor from meters per second to kilometers per hour. */
export const SOARING_MPS_TO_KMH = 3.6;
/** Closed O'Neill cylinder safe flight ceiling fraction (`<= 0.85 * R`). */
export const SOARING_CYLINDER_CEILING_FRAC = 0.85;
/** Effective-gravity threshold (in g) below which O'Neill flight enters the Zero-G Axis regime. */
export const SOARING_ZERO_G_AXIS_THRESHOLD_G = 0.25;
/** Nominal MV2 glider L/D glide ratio at 1.0 g surface gravity. */
export const SOARING_NOMINAL_LD = 10;
/** Maximum effective L/D glide ratio cap inside axial microgravity. */
export const SOARING_MAX_EFFECTIVE_LD = 120;
/** Single-tick horizontal displacement threshold above which movement is treated as a teleport. */
export const SOARING_TELEPORT_GUARD_M = 2_000;
/** Minimum elapsed window (seconds) before recomputing velocity (keeps 120 Hz frames steady). */
export const SOARING_MIN_DT_S = 0.01;
/** Maximum elapsed window (seconds) before re-anchoring after a tab pause. */
export const SOARING_MAX_DT_S = 5;
/** Earth standard gravity constant, m/s^2. */
export const SOARING_G0_MPS2 = 9.80665;

export type SoaringVarioRegime = 'climb' | 'neutral' | 'sink';
export type ThermalCenteringHint = 'left' | 'centered' | 'right' | 'search';
export type SoaringSpeedUnit = 'mps' | 'kmh';
export type SoaringFlightRegime = 'cruising' | 'climbing' | 'gliding' | 'zero-g-axis';
export type SoaringLiftAdvisorMode = 'thermal-lift' | 'ridge-glide' | 'descend';

export interface SoaringLiftAdvisor {
  readonly mode: SoaringLiftAdvisorMode;
  readonly label: string;
  readonly advice: string;
}

export interface SoaringOneillStripInfo {
  readonly supported: boolean;
  readonly bandPairs: number;
  readonly stripKind: 'land' | 'window' | 'open';
  readonly stripIndex: number;
  readonly stripLabel: string;
  readonly layoutLabel: string;
}

export interface SoaringOneillEnvelope {
  readonly supported: boolean;
  readonly effectiveGravityG: number;
  readonly effectiveGravityMps2: number;
  readonly ceilingM: number;
  readonly ceilingHeadroomM: number;
  readonly nearCeiling: boolean;
  readonly strip: SoaringOneillStripInfo;
}

export interface SoaringSnapshot {
  readonly ringName: string;
  readonly isCylinder: boolean;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly airborne: boolean;
  readonly speedMps: number;
  readonly verticalSpeedMps: number;
  readonly teClimbMps: number;
  /** Normalized bar deflection in `[-1, +1]` across `[-6, +6] m/s`. */
  readonly varioNorm: number;
  readonly regime: SoaringVarioRegime;
  readonly flightRegime: SoaringFlightRegime;
  readonly flightRegimeLabel: string;
  readonly centering: ThermalCenteringHint;
  readonly centeringLabel: string;
  readonly liftAdvisor: SoaringLiftAdvisor;
  readonly effectiveLD: number;
  readonly actualLD: number;
  readonly glideRangeM: number;
  readonly lowGBoostFactor: number;
  readonly effectiveGravityG: number;
  readonly oneill: SoaringOneillEnvelope;
  readonly currentXcDistM: number;
  readonly bestXcDistM: number;
  readonly maxAltitudeM: number;
}

export interface SoaringTrackerState {
  anchorPos: RingPos | null;
  anchorTimeMs: number;
  anchorYawRad: number;
  lastVel: { vs: number; vu: number; vh: number };
  lastSpeedMps: number;
  lastTeClimbMps: number;
  smoothedTeClimbMps: number;
  lastCentering: ThermalCenteringHint;
  currentXcDistM: number;
  bestXcDistM: number;
  maxAltitudeM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function shortestYawDeltaRad(prevRad: number, nextRad: number): number {
  if (!Number.isFinite(prevRad) || !Number.isFinite(nextRad)) return 0;
  let d = (nextRad - prevRad) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/** Computes local effective gravity (m/s^2), tapering linearly to 0 at O'Neill cylinder axis. */
export function computeEffectiveGravityMps2(
  spec: Pick<RingSpec, 'ends' | 'radiusM' | 'gravityG'> | null | undefined,
  altitudeM: number,
): number {
  const g0G = spec && Number.isFinite(spec.gravityG) && spec.gravityG >= 0 ? spec.gravityG : 1;
  const g0 = g0G * SOARING_G0_MPS2;
  if (spec?.ends !== 'caps' || !Number.isFinite(spec.radiusM) || spec.radiusM <= 0) {
    return g0;
  }
  const safeH = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const radialFrac = clamp(1 - safeH / spec.radiusM, 0, 1);
  return g0 * radialFrac;
}

/**
 * Computes effective glider L/D glide ratio including O'Neill cylinder low-g altitude boost
 * (`effectiveLD = min(120, nominalLD / gravityRatio)` -> `20:1` at `h = R / 2` in Island Three).
 */
export function computeEffectiveGlideRatio(
  spec: Pick<RingSpec, 'ends' | 'radiusM' | 'gravityG'> | null | undefined,
  altitudeM: number,
  nominalLD = SOARING_NOMINAL_LD,
): { readonly effectiveLD: number; readonly lowGBoostFactor: number } {
  const safeNom = Number.isFinite(nominalLD) && nominalLD > 0 ? nominalLD : SOARING_NOMINAL_LD;
  const surfaceG =
    (spec && Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1) *
    SOARING_G0_MPS2;
  const effG = computeEffectiveGravityMps2(spec, altitudeM);
  const ratio = clamp(effG / Math.max(0.1, surfaceG), safeNom / SOARING_MAX_EFFECTIVE_LD, 10);
  const effectiveLD = clamp(safeNom / ratio, 1, SOARING_MAX_EFFECTIVE_LD);
  return {
    effectiveLD: round1(effectiveLD),
    lowGBoostFactor: round2(effectiveLD / safeNom),
  };
}

/**
 * Computes MacCready Total-Energy climb rate:
 * `v_TE = v_h + (v_avg * (v_now - v_prev) / dtS) / max(0.5, g_eff)`.
 * Rejects stick-thermal zoom climbs where airspeed drops to gain temporary altitude.
 */
export function computeTotalEnergyClimbMps(
  vhMps: number,
  speedMps: number,
  prevSpeedMps: number,
  dtS: number,
  gEffMps2: number,
): number {
  const safeVh = Number.isFinite(vhMps) ? vhMps : 0;
  if (!Number.isFinite(dtS) || dtS <= 0 || !Number.isFinite(speedMps)) {
    return clamp(safeVh, -30, 30);
  }
  const prevV = Number.isFinite(prevSpeedMps) ? prevSpeedMps : speedMps;
  const vAvg = 0.5 * (speedMps + prevV);
  const dvDt = (speedMps - prevV) / dtS;
  const gFloor = Math.max(0.5, Number.isFinite(gEffMps2) ? gEffMps2 : SOARING_G0_MPS2);
  return clamp(safeVh + (vAvg * dvDt) / gFloor, -30, 30);
}

/** Classifies a Total-Energy climb rate into emerald climb, neutral, or amber sink. */
export function classifyVarioRegime(teClimbMps: number): SoaringVarioRegime {
  if (teClimbMps >= 0.35) return 'climb';
  if (teClimbMps <= -0.35) return 'sink';
  return 'neutral';
}

/**
 * Classifies active flight into `Zero-G Axis`, `Climbing`, `Gliding`, or `Cruising` for the
 * Soaring HUD live flight-regime badge.
 */
export function classifyFlightRegime(
  isCylinder: boolean,
  effectiveGravityG: number,
  teClimbMps: number,
  verticalSpeedMps: number,
): SoaringFlightRegime {
  if (
    isCylinder &&
    Number.isFinite(effectiveGravityG) &&
    effectiveGravityG <= SOARING_ZERO_G_AXIS_THRESHOLD_G
  ) {
    return 'zero-g-axis';
  }
  if (teClimbMps >= 0.35 || verticalSpeedMps >= 0.5) return 'climbing';
  if (teClimbMps <= -0.35 || verticalSpeedMps <= -0.5) return 'gliding';
  return 'cruising';
}

export function formatFlightRegimeLabel(regime: SoaringFlightRegime): string {
  switch (regime) {
    case 'zero-g-axis':
      return 'Zero-G Axis';
    case 'climbing':
      return 'Climbing';
    case 'gliding':
      return 'Gliding';
    case 'cruising':
      return 'Cruising';
  }
}

/** Formats horizontal airspeed in `m/s` or `km/h`. */
export function formatSoaringSpeed(speedMps: number, unit: SoaringSpeedUnit = 'mps'): string {
  const safe = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  if (unit === 'kmh') {
    return `${(safe * SOARING_MPS_TO_KMH).toFixed(1)} km/h`;
  }
  return `${safe.toFixed(1)} m/s`;
}

/** Formats signed Total-Energy variometer rate in `m/s` or `km/h`. */
export function formatSoaringVario(teClimbMps: number, unit: SoaringSpeedUnit = 'mps'): string {
  const safe = Number.isFinite(teClimbMps) ? teClimbMps : 0;
  const scaled = unit === 'kmh' ? safe * SOARING_MPS_TO_KMH : safe;
  const sign = scaled > 0.005 ? '+' : '';
  const suffix = unit === 'kmh' ? 'km/h' : 'm/s';
  return `${sign}${scaled.toFixed(1)} ${suffix}`;
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const m = Math.abs(mod);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  const sign = a < 0 !== b < 0 ? -1 : 1;
  const x = Math.abs(a) % m;
  const y = Math.abs(b) % m;
  if (x === 0 || y === 0) return 0;
  if (x * y < 9e15) {
    const r = (x * y) % m;
    return r === 0 ? 0 : sign * r;
  }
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

/** Overflow-safe multi-tile wrap of `pos` into `[0, circ)`, finite at `ts0 = 1e305`, `-0 -> 0`. */
export function wrapSoaringAbsS(pos: Readonly<RingPos> | null | undefined, circ: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return 0;
  }
  const safeTs0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  let wrapped: number;
  if (Math.abs(safeTs0) <= 1e10 && Math.abs(safeS) <= 1e12) {
    wrapped = floorMod(safeTs0 * TILE_BASE_M + safeS, circ);
  } else {
    const tileMod = floorMod(TILE_BASE_M, circ);
    const tsPart = mulModFinite(safeTs0 % circ, tileMod, circ);
    const sPart = safeS % circ;
    wrapped = floorMod(tsPart + sPart, circ);
  }
  return !Number.isFinite(wrapped) || wrapped === 0 ? 0 : wrapped;
}

/**
 * Overflow-safe shortest signed displacement along the ring circumference `(-circ/2, circ/2]`.
 * Remains finite even at extreme tile indices (`ts0 = 1e305`) where raw `deltaPosS` overflows.
 */
export function safeSoaringDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circ: number,
): number {
  if (
    !from ||
    !to ||
    typeof from !== 'object' ||
    typeof to !== 'object' ||
    Array.isArray(from) ||
    Array.isArray(to) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return 0;
  }
  const fromTs0 = typeof from.ts0 === 'number' && Number.isFinite(from.ts0) ? from.ts0 : 0;
  const toTs0 = typeof to.ts0 === 'number' && Number.isFinite(to.ts0) ? to.ts0 : 0;
  const fromS = typeof from.s === 'number' && Number.isFinite(from.s) ? from.s : 0;
  const toS = typeof to.s === 'number' && Number.isFinite(to.s) ? to.s : 0;
  const dTs = toTs0 - fromTs0;
  const dS = toS - fromS;
  let rem: number;
  if (
    Number.isFinite(dTs) &&
    Number.isFinite(dS) &&
    Math.abs(dTs) <= 1e10 &&
    Math.abs(dS) <= 1e12
  ) {
    rem = (dTs * TILE_BASE_M + dS) % circ;
  } else {
    const tileMod = floorMod(TILE_BASE_M, circ);
    const fTs = mulModFinite(fromTs0 % circ, tileMod, circ);
    const tTs = mulModFinite(toTs0 % circ, tileMod, circ);
    rem = (tTs - fTs + ((toS % circ) - (fromS % circ))) % circ;
  }
  const half = circ * 0.5;
  if (rem > half) rem -= circ;
  if (rem <= -half) rem += circ;
  return !Number.isFinite(rem) || rem === 0 ? 0 : rem;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`),
 * and defaulted/omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase
 * `generator === 'oneill-banded-v1'` map identically to `3` pairs (`3L+3W`), capped at 12
 * (`0` on explicit Option A `bands < 2` and open rings).
 */
export function resolveSoaringOneillBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  return isBandedGen ? 3 : 0;
}

/**
 * Computes the O'Neill Option B strip banner (`Land Strip k/N` vs `Glass Window Strip k/N`,
 * `3L+3W` normalized for even `6`, odd `3`, and defaulted `oneill-banded-v1`) at the given
 * wrap-safe multi-tile `RingPos`.
 */
export function resolveSoaringOneillStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
): SoaringOneillStripInfo {
  const bandPairs = resolveSoaringOneillBandPairs(spec);
  if (bandPairs <= 0 || !spec) {
    return {
      supported: false,
      bandPairs: 0,
      stripKind: 'open',
      stripIndex: 0,
      stripLabel: 'Open Ring',
      layoutLabel: 'Open',
    };
  }
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 64 ? spec.circumferenceM : 20_480;
  const f = wrapSoaringAbsS(pos, C) / C;
  const pairFloat = f * bandPairs;
  const pairIdx = Math.floor(pairFloat) % bandPairs;
  const phase = pairFloat - Math.floor(pairFloat);
  const stripKind: 'land' | 'window' = phase < 0.5 ? 'land' : 'window';
  const stripIndex = pairIdx + 1;
  return {
    supported: true,
    bandPairs,
    stripKind,
    stripIndex,
    stripLabel:
      stripKind === 'land'
        ? `Land Strip ${stripIndex}/${bandPairs}`
        : `Glass Window Strip ${stripIndex}/${bandPairs}`,
    layoutLabel: `${bandPairs}L+${bandPairs}W`,
  };
}

/**
 * Computes the closed O'Neill cylinder flight envelope: effective spin gravity `g(h)`,
 * axial-ceiling headroom (`<= 0.85 * R`), and Option B strip banner.
 */
export function computeOneillFlightEnvelope(
  spec:
    | Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'gravityG' | 'ends' | 'bands' | 'generator'>
    | null
    | undefined,
  pos: Readonly<RingPos>,
): SoaringOneillEnvelope {
  const safeH = Number.isFinite(pos.h) ? Math.max(0, pos.h) : 0;
  const gEff = computeEffectiveGravityMps2(spec, safeH);
  const gEffG = round2(gEff / SOARING_G0_MPS2);
  const isCylinder = spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0;
  if (!isCylinder || !spec) {
    return {
      supported: false,
      effectiveGravityG: gEffG,
      effectiveGravityMps2: round2(gEff),
      ceilingM: 0,
      ceilingHeadroomM: 0,
      nearCeiling: false,
      strip: resolveSoaringOneillStrip(null, pos),
    };
  }
  const ceilingM = Math.floor(spec.radiusM * SOARING_CYLINDER_CEILING_FRAC);
  const ceilingHeadroomM = Math.round(ceilingM - safeH);
  return {
    supported: true,
    effectiveGravityG: gEffG,
    effectiveGravityMps2: round2(gEff),
    ceilingM,
    ceilingHeadroomM,
    nearCeiling: ceilingHeadroomM <= Math.max(120, Math.round(spec.radiusM * 0.06)),
    strip: resolveSoaringOneillStrip(spec, pos),
  };
}

/** Computes a compact sailplane thermal-core centering cue from TE climb trend & turn direction. */
export function computeThermalCenteringHint(
  teClimbMps: number,
  prevTeClimbMps: number,
  yawDeltaRad: number,
): ThermalCenteringHint {
  if (!Number.isFinite(teClimbMps) || teClimbMps < 0.45) return 'search';
  const dTe = teClimbMps - (Number.isFinite(prevTeClimbMps) ? prevTeClimbMps : teClimbMps);
  if (Math.abs(dTe) <= 0.12) return 'centered';
  if (dTe > 0) {
    if (yawDeltaRad < -0.01) return 'left';
    if (yawDeltaRad > 0.01) return 'right';
    return 'centered';
  }
  return yawDeltaRad >= 0 ? 'left' : 'right';
}

export function formatCenteringLabel(hint: ThermalCenteringHint): string {
  switch (hint) {
    case 'left':
      return '◀ Bank Left';
    case 'centered':
      return '● Centered';
    case 'right':
      return 'Bank Right ▶';
    case 'search':
      return 'Search Lift';
  }
}

export function formatXcDistanceKm(distM: number): string {
  const safe = Number.isFinite(distM) && distM > 0 ? distM : 0;
  const km = safe / 1_000;
  return km >= 10 ? `${km.toFixed(1)} km` : `${km.toFixed(2)} km`;
}

/**
 * Classifies active soaring energy trend into `Thermal Lift`, `Ridge Glide`, or `Descend`
 * with concise glide-range / L/D coaching copy.
 */
export function classifyLiftAdvisor(
  teClimbMps: number,
  effectiveLD: number,
  glideRangeM: number,
): SoaringLiftAdvisor {
  const safeTe = Number.isFinite(teClimbMps) ? teClimbMps : 0;
  const safeLd = Number.isFinite(effectiveLD) && effectiveLD > 0 ? effectiveLD : SOARING_NOMINAL_LD;
  const rangeKm = formatXcDistanceKm(glideRangeM);
  if (safeTe >= 0.45) {
    return {
      mode: 'thermal-lift',
      label: 'Thermal Lift',
      advice: `Core climb +${safeTe.toFixed(1)} m/s · L/D ${safeLd.toFixed(0)}:1`,
    };
  }
  if (safeTe <= -0.65) {
    return {
      mode: 'descend',
      label: 'Descend',
      advice: `Push through sink · Range ${rangeKm}`,
    };
  }
  return {
    mode: 'ridge-glide',
    label: 'Ridge Glide',
    advice: `Range ${rangeKm} at ${safeLd.toFixed(0)}:1 L/D`,
  };
}

/** Formats a clean plain-text flight telemetry snapshot for 1-click clipboard copy. */
export function formatSoaringTelemetrySnapshot(
  snap: SoaringSnapshot,
  unit: SoaringSpeedUnit = 'mps',
): string {
  const parts: string[] = [
    `Arcward Soaring (${snap.ringName})`,
    `${snap.flightRegimeLabel} · ${snap.liftAdvisor.label}`,
    `TE ${formatSoaringVario(snap.teClimbMps, unit)}`,
    `Speed ${formatSoaringSpeed(snap.speedMps, unit)}`,
    `AGL ${Math.round(snap.aglM)} m`,
    `L/D ${snap.effectiveLD.toFixed(1)}:1 (Range ${formatXcDistanceKm(snap.glideRangeM)})`,
    `XC Best ${formatXcDistanceKm(snap.bestXcDistM)}`,
  ];
  if (snap.oneill.supported) {
    const headroom =
      snap.oneill.ceilingHeadroomM <= 0
        ? `At 0.85 R cap (${snap.oneill.ceilingM} m)`
        : `+${snap.oneill.ceilingHeadroomM} m to 0.85 R cap (${snap.oneill.ceilingM} m)`;
    parts.push(`O'Neill ${snap.oneill.effectiveGravityG.toFixed(2)} g · ${headroom}`);
    if (snap.oneill.strip.supported) {
      parts.push(`${snap.oneill.strip.stripLabel} (${snap.oneill.strip.layoutLabel})`);
    }
  }
  return parts.join(' | ');
}

export function createSoaringTracker(): SoaringTrackerState {
  return {
    anchorPos: null,
    anchorTimeMs: Number.NaN,
    anchorYawRad: 0,
    lastVel: { vs: 0, vu: 0, vh: 0 },
    lastSpeedMps: 0,
    lastTeClimbMps: 0,
    smoothedTeClimbMps: 0,
    lastCentering: 'search',
    currentXcDistM: 0,
    bestXcDistM: 0,
    maxAltitudeM: 0,
  };
}

export function resetSoaringTracker(state: SoaringTrackerState, clearBest = true): void {
  state.anchorPos = null;
  state.anchorTimeMs = Number.NaN;
  state.anchorYawRad = 0;
  state.lastVel = { vs: 0, vu: 0, vh: 0 };
  state.lastSpeedMps = 0;
  state.lastTeClimbMps = 0;
  state.smoothedTeClimbMps = 0;
  state.lastCentering = 'search';
  state.currentXcDistM = 0;
  if (clearBest) {
    state.bestXcDistM = 0;
    state.maxAltitudeM = 0;
  }
}

/**
 * Advances the soaring instrument tracker with 120 Hz-safe `>= 10 ms` velocity anchoring,
 * wrap-safe cross-country distance accumulation, and O'Neill low-g L/D calculation.
 */
export function stepSoaringTracker(
  state: SoaringTrackerState,
  spec: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  yawRad: number,
  nowMs: number,
  groundH?: number,
): SoaringSnapshot {
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const aglM =
    typeof groundH === 'number' && Number.isFinite(groundH)
      ? Math.max(0, safeH - groundH)
      : Math.max(0, safeH);
  const airborne = aglM > 2.5;
  const C =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const gEff = computeEffectiveGravityMps2(spec, safeH);

  if (!state.anchorPos || !Number.isFinite(state.anchorTimeMs)) {
    state.anchorPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    state.anchorTimeMs = nowMs;
    state.anchorYawRad = Number.isFinite(yawRad) ? yawRad : 0;
    state.lastVel = { vs: 0, vu: 0, vh: 0 };
    state.lastSpeedMps = 0;
    state.lastTeClimbMps = 0;
    state.smoothedTeClimbMps = 0;
    state.lastCentering = 'search';
  } else {
    const dtS = (nowMs - state.anchorTimeMs) / 1_000;
    if (dtS >= SOARING_MIN_DT_S && dtS <= SOARING_MAX_DT_S) {
      const ds = safeSoaringDeltaS(state.anchorPos, pos, C);
      const du = pos.u - state.anchorPos.u;
      const dh = safeH - state.anchorPos.h;
      const horizStepM = Math.hypot(ds, du);

      if (horizStepM > SOARING_TELEPORT_GUARD_M) {
        // Guard against teleports inflating cross-country distance or spiking TE climb.
        state.lastVel = { vs: 0, vu: 0, vh: 0 };
        state.lastSpeedMps = 0;
        state.lastTeClimbMps = 0;
        state.smoothedTeClimbMps = 0;
        state.lastCentering = 'search';
      } else {
        const vs = ds / dtS;
        const vu = du / dtS;
        const vh = dh / dtS;
        const speedMps = Math.hypot(vs, vu, vh);
        const rawTe = computeTotalEnergyClimbMps(vh, speedMps, state.lastSpeedMps, dtS, gEff);
        const alpha = clamp(dtS / 0.35, 0.15, 1);
        const smoothedTe = state.smoothedTeClimbMps + alpha * (rawTe - state.smoothedTeClimbMps);
        const dYaw = shortestYawDeltaRad(state.anchorYawRad, yawRad);

        state.lastCentering = computeThermalCenteringHint(smoothedTe, state.lastTeClimbMps, dYaw);
        state.lastTeClimbMps = smoothedTe;
        state.smoothedTeClimbMps = smoothedTe;
        state.lastVel = { vs, vu, vh };
        state.lastSpeedMps = speedMps;

        if (airborne) {
          state.currentXcDistM += horizStepM;
          if (state.currentXcDistM > state.bestXcDistM) {
            state.bestXcDistM = state.currentXcDistM;
          }
          if (safeH > state.maxAltitudeM) {
            state.maxAltitudeM = safeH;
          }
        } else {
          state.currentXcDistM = 0;
        }
      }

      state.anchorPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      state.anchorTimeMs = nowMs;
      state.anchorYawRad = Number.isFinite(yawRad) ? yawRad : state.anchorYawRad;
    } else if (dtS > SOARING_MAX_DT_S || dtS < 0) {
      state.anchorPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      state.anchorTimeMs = nowMs;
      state.anchorYawRad = Number.isFinite(yawRad) ? yawRad : 0;
      state.lastVel = { vs: 0, vu: 0, vh: 0 };
      state.lastSpeedMps = 0;
      state.lastTeClimbMps = 0;
      state.smoothedTeClimbMps = 0;
      state.lastCentering = 'search';
    }
    // For 0 <= dtS < 0.01 (e.g., 120 Hz frames or timer firing right after a view tick),
    // keep anchorPos/anchorTimeMs intact and reuse the steady velocity & TE estimate.
  }

  const te = round2(state.smoothedTeClimbMps);
  const { effectiveLD, lowGBoostFactor } = computeEffectiveGlideRatio(spec, safeH);
  const actualLD =
    state.lastVel.vh < -0.15 && state.lastSpeedMps > 1
      ? round1(
          clamp(state.lastSpeedMps / Math.abs(state.lastVel.vh), 0.5, SOARING_MAX_EFFECTIVE_LD),
        )
      : effectiveLD;
  const glideRangeM = Math.round(Math.max(0, aglM) * effectiveLD);
  const liftAdvisor = classifyLiftAdvisor(te, effectiveLD, glideRangeM);
  const oneill = computeOneillFlightEnvelope(spec, pos);
  const isCylinder = spec?.ends === 'caps';
  const flightRegime = classifyFlightRegime(
    isCylinder,
    oneill.effectiveGravityG,
    te,
    state.lastVel.vh,
  );
  const ringName =
    spec && typeof spec.name === 'string' && spec.name.trim().length > 0 ? spec.name : 'Ringworld';

  return {
    ringName,
    isCylinder,
    altitudeM: round1(safeH),
    aglM: round1(aglM),
    airborne,
    speedMps: round1(state.lastSpeedMps),
    verticalSpeedMps: round2(state.lastVel.vh),
    teClimbMps: te,
    varioNorm: round2(clamp(te / SOARING_VARIO_RANGE_MPS, -1, 1)),
    regime: classifyVarioRegime(te),
    flightRegime,
    flightRegimeLabel: formatFlightRegimeLabel(flightRegime),
    centering: state.lastCentering,
    centeringLabel: formatCenteringLabel(state.lastCentering),
    liftAdvisor,
    effectiveLD,
    actualLD,
    glideRangeM,
    lowGBoostFactor,
    effectiveGravityG: oneill.effectiveGravityG,
    oneill,
    currentXcDistM: round1(state.currentXcDistM),
    bestXcDistM: round1(state.bestXcDistM),
    maxAltitudeM: round1(state.maxAltitudeM),
  };
}

interface GuardKeyLike {
  readonly code?: string;
  readonly key?: string;
  readonly keyCode?: number;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly body?: { readonly classList?: { contains(c: string): boolean } } | null;
  readonly querySelector?: (selector: string) => unknown;
}

function isEditableTarget(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as {
    nodeType?: unknown;
    parentElement?: unknown;
    tagName?: unknown;
    isContentEditable?: unknown;
    contentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  if (node.nodeType === 3 && node.parentElement) {
    return isEditableTarget(node.parentElement);
  }
  if (node.isContentEditable === true) return true;
  if (typeof node.contentEditable === 'string') {
    const mode = node.contentEditable.trim().toLowerCase();
    if (mode === '' || mode === 'true' || mode === 'plaintext-only') return true;
  }
  if (typeof node.tagName === 'string') {
    const tag = node.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  if (typeof node.getAttribute === 'function') {
    try {
      const ce = node.getAttribute('contenteditable');
      if (ce !== null && ce.trim().toLowerCase() !== 'false') return true;
      const role = node.getAttribute('role')?.trim().toLowerCase();
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    } catch {
      // Tolerate minimal stub nodes.
    }
  }
  return false;
}

function isEditableEventTarget(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (isEditableTarget(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (isEditableTarget(path[0])) return true;
      for (let i = 1; i < path.length; i++) {
        if (isEditableTarget(path[i])) return true;
      }
    } catch {
      // Ignore composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isEditableTarget(doc.activeElement)) return true;
    } catch {
      // Ignore activeElement access failures.
    }
  }
  return false;
}

export function isSoaringCleanViewActive(doc?: GuardDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Tolerate minimal stub documents.
    }
  }
  return false;
}

export function hasSoaringBlockingModal(doc?: GuardDocLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return (
      doc.querySelector('dialog[open]') != null ||
      doc.querySelector('[aria-modal="true"]:not([hidden])') != null
    );
  } catch {
    return false;
  }
}

/**
 * Guards collision-free `Alt+Shift+6` (`Digit6`) against bare `Digit6` (ring class switch),
 * `Shift+6`, other modifiers, IME composition (`isComposing || keyCode === 229`), editable inputs,
 * open modals, and Clean View.
 */
export function shouldToggleSoaringHud(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit6') return false;
  if (isEditableEventTarget(ev, doc)) return false;
  if (isSoaringCleanViewActive(doc) || hasSoaringBlockingModal(doc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` dismissal of the soaring HUD against `defaultPrevented`, repeats,
 * modifiers, IME (`isComposing || keyCode === 229`), editable targets, open modals, and Clean View.
 */
export function shouldHandleSoaringHudEscape(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (isEditableEventTarget(ev, doc)) return false;
  if (isSoaringCleanViewActive(doc) || hasSoaringBlockingModal(doc)) return false;
  return true;
}

/** Passive event name emitted by `?flags=craft` flight-envelope bridge (`#3410`). */
export const SOARING_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

export type SoaringCraftRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface SoaringCraftEnvelopeSignal {
  readonly regime: SoaringCraftRegime;
  readonly aeroAuthority: number;
  readonly rcsAuthority: number;
  readonly orbitalHandoffReady: boolean;
  readonly ceilingExceeded: boolean;
  readonly overOptionBWindow: boolean;
  readonly landingSafe: boolean;
  readonly landingWarning: string | null;
  readonly lateralNudgeSM: number;
}

export interface SoaringCraftEnvelopeBadge {
  readonly mode: 'aero' | 'blend' | 'rcs' | 'orbital' | 'warn';
  readonly label: string;
  readonly detail: string;
}

function isValidCraftRegime(raw: unknown): raw is SoaringCraftRegime {
  return (
    raw === 'surface-aero' ||
    raw === 'stratosphere-blend' ||
    raw === 'exosphere-rcs' ||
    raw === 'orbital-handoff' ||
    raw === 'oneill-axial-lowg'
  );
}

/** Pure sanitizer for passive `arcward:craft-flight-envelope` CustomEvent details. */
export function parseCraftEnvelopeEventDetail(raw: unknown): SoaringCraftEnvelopeSignal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const regime = ownField(r, 'regime');
  if (!isValidCraftRegime(regime)) return null;
  const rawAero = ownField(r, 'aeroAuthority');
  const aeroAuthority = clamp(typeof rawAero === 'number' ? rawAero : 1, 0, 1);
  const rawRcs = ownField(r, 'rcsAuthority');
  const rcsAuthority = clamp(typeof rawRcs === 'number' ? rawRcs : 1 - aeroAuthority, 0, 1);
  const rawNudge = ownField(r, 'lateralNudgeSM');
  const lateralNudgeSM = typeof rawNudge === 'number' && Number.isFinite(rawNudge) ? rawNudge : 0;
  const rawWarn = ownField(r, 'landingWarning');
  const landingWarning =
    typeof rawWarn === 'string' && rawWarn.trim().length > 0 ? rawWarn.trim() : null;
  return {
    regime,
    aeroAuthority,
    rcsAuthority,
    orbitalHandoffReady: Boolean(ownField(r, 'orbitalHandoffReady')),
    ceilingExceeded: Boolean(ownField(r, 'ceilingExceeded')),
    overOptionBWindow: Boolean(ownField(r, 'overOptionBWindow')),
    landingSafe: ownField(r, 'landingSafe') !== false,
    landingWarning,
    lateralNudgeSM,
  };
}

/** Formats live Aero / Blend / RCS / Orbital Handoff / Option B Warning telemetry for the HUD card. */
export function formatCraftEnvelopeRegimeBadge(
  signal: SoaringCraftEnvelopeSignal,
): SoaringCraftEnvelopeBadge {
  const aeroPct = Math.round(clamp(signal.aeroAuthority, 0, 1) * 100);
  const rcsPct = Math.round(clamp(signal.rcsAuthority, 0, 1) * 100);

  if (signal.ceilingExceeded) {
    return {
      mode: 'warn',
      label: '0.85 R Ceiling',
      detail: signal.landingWarning ?? "Descend below O'Neill 0.85 R ceiling",
    };
  }
  if (signal.overOptionBWindow && !signal.landingSafe) {
    const dir = signal.lateralNudgeSM >= 0 ? 'spinward' : 'anti-spinward';
    const fallbackTip =
      Math.abs(signal.lateralNudgeSM) > 1
        ? `Shift ${Math.round(Math.abs(signal.lateralNudgeSM))} m ${dir} to Land Strip`
        : 'Shift to Option B Land Strip';
    return {
      mode: 'warn',
      label: 'Glass Bay Warning',
      detail: signal.landingWarning ?? fallbackTip,
    };
  }
  if (signal.orbitalHandoffReady || signal.regime === 'orbital-handoff') {
    return {
      mode: 'orbital',
      label: 'Orbital Handoff Ready',
      detail: `RCS ${rcsPct}% · M6 System Space`,
    };
  }
  if (signal.regime === 'exosphere-rcs') {
    return {
      mode: 'rcs',
      label: 'RCS Exosphere',
      detail: `Aero ${aeroPct}% · RCS ${rcsPct}%`,
    };
  }
  if (signal.regime === 'stratosphere-blend') {
    return {
      mode: 'blend',
      label: 'Aero/RCS Blend',
      detail: `Aero ${aeroPct}% · RCS ${rcsPct}%`,
    };
  }
  if (signal.regime === 'oneill-axial-lowg') {
    return {
      mode: 'orbital',
      label: 'Axial Low-G',
      detail: `Aero ${aeroPct}% · RCS ${rcsPct}%`,
    };
  }
  return {
    mode: 'aero',
    label: 'Aero Lift',
    detail: `Aero ${aeroPct}% · RCS ${rcsPct}%`,
  };
}

/** Passive event name emitted by `?flags=system-space` M6 orbital/jump-sequence bridge (`#3515`). */
export const SOARING_SYSTEM_SPACE_EVENT = 'arcward:system-space-render';

export interface SoaringSystemSpaceSignal {
  readonly active: boolean;
  readonly jumpPhase: string;
  readonly isOneillOptionB: boolean;
  readonly targetRingName: string | null;
  readonly orbitalAltitudeKm: number;
}

/** Pure sanitizer for passive `arcward:system-space-render` CustomEvent details (`#3515`). */
export function parseSystemSpaceRenderDetail(raw: unknown): SoaringSystemSpaceSignal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = ownField(r, 'active');
  if (typeof active !== 'boolean') return null;
  const rawPlumePhase = ownField(r, 'plumeClimbPhase');
  const rawJumpPhase = ownField(r, 'jumpPhase');
  const rawJumpStage = ownField(r, 'jumpStage');
  const jumpPhase =
    typeof rawPlumePhase === 'string' && rawPlumePhase.trim().length > 0
      ? rawPlumePhase.trim()
      : typeof rawJumpPhase === 'string' && rawJumpPhase.trim().length > 0
        ? rawJumpPhase.trim()
        : typeof rawJumpStage === 'string' && rawJumpStage.trim().length > 0
          ? rawJumpStage.trim()
          : 'idle';
  const rawTargetRing = ownField(r, 'targetRingName');
  const targetRingName =
    typeof rawTargetRing === 'string' && rawTargetRing.trim().length > 0
      ? rawTargetRing.trim()
      : null;
  const rawRingPos = ownField(r, 'ringPos');
  const ringPos =
    rawRingPos && typeof rawRingPos === 'object' && !Array.isArray(rawRingPos)
      ? (rawRingPos as Record<string, unknown>)
      : null;
  const rawRingPosH = ringPos ? ownField(ringPos, 'h') : undefined;
  const ringPosH =
    typeof rawRingPosH === 'number' && Number.isFinite(rawRingPosH) && rawRingPosH > 0
      ? rawRingPosH
      : 0;
  const rawOrbitalAltKm = ownField(r, 'orbitalAltitudeKm');
  const rawCameraDistKm = ownField(r, 'cameraDistanceKm');
  const orbitalAltitudeKm =
    typeof rawOrbitalAltKm === 'number' && Number.isFinite(rawOrbitalAltKm)
      ? Math.max(0, round1(rawOrbitalAltKm))
      : typeof rawCameraDistKm === 'number' && Number.isFinite(rawCameraDistKm)
        ? Math.max(0, round1(rawCameraDistKm))
        : ringPosH > 0
          ? Math.max(0, round1(ringPosH / 1000))
          : 0;
  const rawBandPairs = ownField(r, 'oneillBandPairs');
  const hasOneillBands =
    typeof rawBandPairs === 'number' && Number.isFinite(rawBandPairs) && rawBandPairs > 0;
  const rawMirrorDeploy = ownField(r, 'mirrorDeploy');
  const hasMirrorDeploy =
    typeof rawMirrorDeploy === 'number' && Number.isFinite(rawMirrorDeploy) && rawMirrorDeploy > 0;
  return {
    active,
    jumpPhase,
    isOneillOptionB: Boolean(
      hasOneillBands ||
        hasMirrorDeploy ||
        ownField(r, 'isOneillOptionB') ||
        ownField(r, 'optionBMirrorsActive'),
    ),
    targetRingName,
    orbitalAltitudeKm,
  };
}

/** Formats live M6 System Space / Jump Sequence status for the HUD banner. */
export function formatSystemSpaceBadge(
  signal: SoaringSystemSpaceSignal,
): SoaringCraftEnvelopeBadge {
  const phase = signal.jumpPhase.toLowerCase();
  if (phase !== 'idle' && phase !== 'none' && phase !== 'ground') {
    const dest = signal.targetRingName ? ` -> ${signal.targetRingName}` : '';
    return {
      mode: 'orbital',
      label: `M6 Jump · ${signal.jumpPhase}`,
      detail: signal.isOneillOptionB ? `3L+3W 45° Mirrors${dest}` : `System Space${dest}`,
    };
  }
  return {
    mode: 'orbital',
    label: 'M6 System Space',
    detail: signal.isOneillOptionB
      ? 'O’Neill 3L+3W · 45° Mirrors'
      : signal.orbitalAltitudeKm > 0
        ? `Orbital ${signal.orbitalAltitudeKm.toFixed(1)} km`
        : 'Orbital Exterior View',
  };
}
