// Pure deterministic 2D polar/chord sweep model for Builder Spires, Waterfall Mist,
// and Rim-Cascade uplifts around the viewer (`?flags=thermal-radar`, Refs #2330).
// Uses `@arcward/sim` thermal fields + `@arcward/detmath` transcendental helpers with
// zero banned Math.*/Date/** calls, seam-safe wrap (`ts0 = 1e308`, `s = 0`), and `-0 -> +0`.
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin, floorMod } from '@arcward/detmath';
import {
  collectThermalColumns,
  createThermalSample,
  DEFAULT_THERMAL_TUNING,
  evaluateThermalField,
  isThermalPosInOneillWindow,
  type TerminatorPhase,
  type ThermalColumn,
  type ThermalColumnKind,
  type ThermalSample,
  type ThermalSourceKind,
  type ThermalTuning,
  wrapThermalDeltaS,
} from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';

export const THERMAL_RADAR_FLAG = 'thermal-radar';
/** Collision-free toggle shortcut verified across `apps/web/src` and `packages/ui/src`. */
export const THERMAL_RADAR_HOTKEY_CODE = 'Period';
export const THERMAL_RADAR_HOTKEY_LABEL = 'Alt+Shift+.';

export const RADAR_RANGE_OPTIONS_M = [1_500, 3_000, 6_000] as const;
export const DEFAULT_RADAR_RANGE_M = 3_000;
export const MAX_RADAR_BLIPS = 18;

const RAD_TO_DEG = 180 / Math.PI;
const CARDINALS = ['+S', '+S/+U', '+U', '-S/+U', '-S', '-S/-U', '-U', '+S/-U'] as const;

export type ThermalRadarSweepFilter = 'all' | ThermalColumnKind;
export type ThermalRadarSweepMode = 'heading-up' | 'spinward-up';

export interface ThermalRadarBlip {
  readonly id: string;
  readonly kind: ThermalColumnKind;
  readonly pos: RingPos;
  readonly dsM: number;
  readonly duM: number;
  readonly dhM: number;
  readonly horizontalDistM: number;
  readonly forwardM: number;
  readonly rightM: number;
  readonly normX: number;
  readonly normY: number;
  readonly bearingDeg: number;
  readonly relativeBearingDeg: number;
  readonly radiusM: number;
  readonly heightM: number;
  readonly peakLiftMps: number;
  readonly effectivePeakLiftMps: number;
  readonly inAltitudeBand: boolean;
  readonly strength01: number;
}

export interface ThermalRadarSnapshot {
  readonly valid: boolean;
  readonly ringName: string;
  readonly ringClass: string;
  readonly vacuum: boolean;
  readonly inOptionBWindow: boolean;
  readonly rangeM: number;
  readonly filterKind: ThermalRadarSweepFilter;
  readonly sweepMode: ThermalRadarSweepMode;
  readonly headingDeg: number;
  readonly yawRad: number;
  readonly liftMps: number;
  readonly terminatorLiftMps: number;
  readonly spireLiftMps: number;
  readonly cascadeLiftMps: number;
  readonly surgeS: number;
  readonly surgeU: number;
  readonly dominantSource: ThermalSourceKind;
  readonly terminatorPhase: TerminatorPhase;
  readonly airDensity: number;
  readonly effectiveG: number;
  readonly intensity: number;
  readonly spireCount: number;
  readonly waterfallCount: number;
  readonly cascadeCount: number;
  readonly totalCount: number;
  readonly blips: readonly ThermalRadarBlip[];
  readonly nearest: ThermalRadarBlip | null;
  readonly strongest: ThermalRadarBlip | null;
  readonly statusLabel: string;
}

export interface ComputeThermalRadarParams {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly yawRad?: number;
  readonly aglM?: number;
  readonly timeS?: number;
  readonly ctx?: RingContext | null;
  readonly columns?: ThermalColumn[];
  readonly collectColumns?: boolean;
  readonly sampleScratch?: ThermalSample;
  readonly rangeM?: number;
  readonly filterKind?: ThermalRadarSweepFilter;
  readonly sweepMode?: ThermalRadarSweepMode;
  readonly repairedMask?: number;
  readonly tuning?: Readonly<ThermalTuning>;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly maxBlips?: number;
}

export function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

export function isValidRadarRingSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

export function isFiniteRadarPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function clampRadarRangeM(rangeM: number | undefined): number {
  if (typeof rangeM !== 'number' || !Number.isFinite(rangeM) || rangeM <= 0) {
    return DEFAULT_RADAR_RANGE_M;
  }
  return clamp(rangeM, 250, 50_000);
}

export function nextRadarRangeM(currentRangeM: number): number {
  const cur = clampRadarRangeM(currentRangeM);
  for (let i = 0; i < RADAR_RANGE_OPTIONS_M.length; i++) {
    const opt = RADAR_RANGE_OPTIONS_M[i];
    if (opt !== undefined && opt > cur + 1) return opt;
  }
  return RADAR_RANGE_OPTIONS_M[0];
}

export function nextRadarFilterKind(current: ThermalRadarSweepFilter): ThermalRadarSweepFilter {
  switch (current) {
    case 'all':
      return 'spire';
    case 'spire':
      return 'cascade';
    case 'cascade':
      return 'waterfall';
    default:
      return 'all';
  }
}

export function radarFilterLabel(filter: ThermalRadarSweepFilter): string {
  switch (filter) {
    case 'spire':
      return 'Spires';
    case 'cascade':
      return 'Cascades';
    case 'waterfall':
      return 'Mist';
    default:
      return 'All';
  }
}

export function radarSourceLabel(
  source: ThermalSourceKind,
  vacuum: boolean,
  inOptionBWindow: boolean,
): string {
  if (vacuum) return 'Vacuum';
  if (inOptionBWindow) return 'Skylight Bay';
  switch (source) {
    case 'spire':
      return 'Spire';
    case 'cascade':
      return 'Rim Cascade';
    case 'waterfall':
      return 'Waterfall Mist';
    case 'terminator':
      return 'Terminator';
    default:
      return 'Calm';
  }
}

/** Shortest signed circumferential arc `from -> to` in `[-C/2, C/2)`, safe at `ts0 = 1e308`. */
export function safeRadarDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  const delta = wrapThermalDeltaS(from, to, circumferenceM);
  return normZero(delta);
}

export function cardinalForBearingDeg(deg: number): string {
  if (!Number.isFinite(deg)) return '+S';
  const wrapped = floorMod(deg, 360);
  const idx = Math.round(wrapped / 45) % CARDINALS.length;
  return CARDINALS[idx] ?? '+S';
}

export function formatBearingDeg(deg: number): string {
  if (!Number.isFinite(deg)) return '000°';
  const rounded = Math.round(normZero(floorMod(deg, 360))) % 360;
  return `${String(rounded).padStart(3, '0')}°`;
}

export function formatDistanceM(distM: number): string {
  if (!Number.isFinite(distM) || distM < 0) return '--';
  const clean = normZero(distM);
  if (clean >= 1000) {
    return `${(clean / 1000).toFixed(2)} km`;
  }
  return `${Math.round(clean)} m`;
}

export function formatLiftMps(liftMps: number): string {
  if (!Number.isFinite(liftMps)) return '+0.0 m/s';
  const clean = normZero(liftMps);
  const rounded = normZero(Math.round(clean * 10) / 10);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)} m/s`;
}

function makeInvalidSnapshot(
  spec: RingSpec | null | undefined,
  rangeM: number,
  filterKind: ThermalRadarSweepFilter,
  sweepMode: ThermalRadarSweepMode,
): ThermalRadarSnapshot {
  const ringName = spec && typeof spec.name === 'string' && spec.name ? spec.name : 'Unbound ring';
  const ringClass = spec && typeof spec.ringClass === 'string' ? spec.ringClass : '--';
  return {
    valid: false,
    ringName,
    ringClass,
    vacuum: false,
    inOptionBWindow: false,
    rangeM,
    filterKind,
    sweepMode,
    headingDeg: 0,
    yawRad: 0,
    liftMps: 0,
    terminatorLiftMps: 0,
    spireLiftMps: 0,
    cascadeLiftMps: 0,
    surgeS: 0,
    surgeU: 0,
    dominantSource: 'none',
    terminatorPhase: 'none',
    airDensity: 0,
    effectiveG: 1,
    intensity: 0,
    spireCount: 0,
    waterfallCount: 0,
    cascadeCount: 0,
    totalCount: 0,
    blips: [],
    nearest: null,
    strongest: null,
    statusLabel: 'Awaiting valid ring pose for thermal radar sweep.',
  };
}

function compareBlips(a: ThermalRadarBlip, b: ThermalRadarBlip): number {
  if (a.horizontalDistM !== b.horizontalDistM) {
    return a.horizontalDistM - b.horizontalDistM;
  }
  if (a.effectivePeakLiftMps !== b.effectivePeakLiftMps) {
    return b.effectivePeakLiftMps - a.effectivePeakLiftMps;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Evaluates thermal field telemetry and projects nearby Builder Spire, Waterfall Mist,
 * and Rim-Cascade uplift columns into a deterministic 2D polar/chord sweep snapshot.
 */
export function computeThermalRadarSnapshot(
  params: ComputeThermalRadarParams,
): ThermalRadarSnapshot {
  const rangeM = clampRadarRangeM(params.rangeM);
  const filterKind: ThermalRadarSweepFilter = params.filterKind ?? 'all';
  const sweepMode: ThermalRadarSweepMode = params.sweepMode ?? 'heading-up';
  const spec = params.spec;
  const pos = params.pos;

  if (!isValidRadarRingSpec(spec) || !isFiniteRadarPos(pos)) {
    return makeInvalidSnapshot(spec, rangeM, filterKind, sweepMode);
  }

  const tuning = params.tuning ?? DEFAULT_THERMAL_TUNING;
  const columns = Array.isArray(params.columns) ? params.columns : [];
  if (params.collectColumns !== false) {
    collectThermalColumns(
      spec,
      params.ctx ?? null,
      pos,
      rangeM,
      columns,
      tuning,
      params.featuresOverride,
    );
  }

  const aglM =
    typeof params.aglM === 'number' && Number.isFinite(params.aglM) ? Math.max(0, params.aglM) : 0;
  const timeS =
    typeof params.timeS === 'number' && Number.isFinite(params.timeS) ? params.timeS : 0;
  const repairedMask =
    typeof params.repairedMask === 'number' && Number.isFinite(params.repairedMask)
      ? params.repairedMask >>> 0
      : 0;

  const sample = params.sampleScratch ?? createThermalSample();
  evaluateThermalField(spec, pos, aglM, timeS, columns, repairedMask, sample, tuning);

  const yawRad =
    typeof params.yawRad === 'number' && Number.isFinite(params.yawRad)
      ? normZero(params.yawRad)
      : 0;
  const headingDeg = normZero(floorMod(yawRad * RAD_TO_DEG, 360));
  const projectionYaw = sweepMode === 'heading-up' ? yawRad : 0;
  const cosYaw = dcos(projectionYaw);
  const sinYaw = dsin(projectionYaw);

  const circumM = spec.circumferenceM;
  const vacuum = !(sample.airDensity > 0);
  const inOptionBWindow = !vacuum && isThermalPosInOneillWindow(spec, pos);
  const maxBlips =
    typeof params.maxBlips === 'number' && Number.isFinite(params.maxBlips) && params.maxBlips >= 0
      ? Math.floor(params.maxBlips)
      : MAX_RADAR_BLIPS;

  let spireCount = 0;
  let waterfallCount = 0;
  let cascadeCount = 0;
  const allBlips: ThermalRadarBlip[] = [];

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (
      !col ||
      !isFiniteRadarPos(col.pos) ||
      !Number.isFinite(col.radiusM) ||
      !(col.radiusM > 0) ||
      !Number.isFinite(col.heightM) ||
      !(col.heightM > 0) ||
      !Number.isFinite(col.peakLiftMps) ||
      !(col.peakLiftMps > 0) ||
      !Number.isFinite(col.conditionScale) ||
      !(col.conditionScale > 0)
    ) {
      continue;
    }

    const dsM = safeRadarDeltaS(pos, col.pos, circumM);
    const duM = normZero(col.pos.u - pos.u);
    if (!Number.isFinite(dsM) || !Number.isFinite(duM)) continue;

    const horizontalDistM = normZero(dhypot(dsM, duM));
    if (!Number.isFinite(horizontalDistM) || horizontalDistM > rangeM) continue;

    if (col.kind === 'spire') spireCount++;
    else if (col.kind === 'waterfall') waterfallCount++;
    else cascadeCount++;

    if (filterKind !== 'all' && col.kind !== filterKind) continue;

    // Bearing convention matches `apps/web/src/waypoints/model.ts`:
    // 0 deg = +s (spinward), 90 deg = +u (starboard), 180 deg = -s, 270 deg = -u.
    const bearingRad = horizontalDistM > 1e-3 ? datan2(duM, dsM) : 0;
    const bearingDeg = normZero(floorMod(bearingRad * RAD_TO_DEG, 360));
    const forwardM = normZero(dsM * cosYaw + duM * sinYaw);
    const rightM = normZero(-dsM * sinYaw + duM * cosYaw);
    const relRad = horizontalDistM > 1e-3 ? datan2(rightM, forwardM) : 0;
    const relativeBearingDeg = normZero(relRad * RAD_TO_DEG);

    const zAbove = pos.h - col.pos.h;
    const inAltitudeBand = zAbove >= -40 && zAbove < col.heightM;
    const effectivePeakLiftMps = normZero(col.peakLiftMps * col.conditionScale);
    const strength01 = clamp(effectivePeakLiftMps / 16.0, 0.15, 1.0);

    allBlips.push({
      id: col.id,
      kind: col.kind,
      pos: col.pos,
      dsM,
      duM,
      dhM: normZero(col.pos.h - pos.h),
      horizontalDistM,
      forwardM,
      rightM,
      normX: normZero(rightM / rangeM),
      normY: normZero(-forwardM / rangeM),
      bearingDeg,
      relativeBearingDeg,
      radiusM: col.radiusM,
      heightM: col.heightM,
      peakLiftMps: col.peakLiftMps,
      effectivePeakLiftMps,
      inAltitudeBand,
      strength01,
    });
  }

  allBlips.sort(compareBlips);
  const nearest = allBlips[0] ?? null;
  let strongest: ThermalRadarBlip | null = null;
  for (let i = 0; i < allBlips.length; i++) {
    const b = allBlips[i];
    if (!b) continue;
    if (
      !strongest ||
      b.effectivePeakLiftMps > strongest.effectivePeakLiftMps ||
      (b.effectivePeakLiftMps === strongest.effectivePeakLiftMps &&
        b.horizontalDistM < strongest.horizontalDistM)
    ) {
      strongest = b;
    }
  }
  const blips = allBlips.length > maxBlips ? allBlips.slice(0, maxBlips) : allBlips;
  const totalCount = spireCount + waterfallCount + cascadeCount;

  const liftMps = normZero(sample.liftMps);
  const sourceLabel = radarSourceLabel(sample.dominantSource, vacuum, inOptionBWindow);
  let statusLabel: string;
  if (vacuum) {
    statusLabel = `Vacuum ring · no aerodynamic lift (${totalCount} columns charted within ${formatDistanceM(rangeM)}).`;
  } else if (inOptionBWindow) {
    statusLabel = `Skylight bay · boundary layer calm (${totalCount} columns charted).`;
  } else if (nearest) {
    statusLabel = `${sourceLabel} ${formatLiftMps(liftMps)} · Nearest ${radarFilterLabel(nearest.kind === 'waterfall' ? 'waterfall' : nearest.kind)} ${formatDistanceM(nearest.horizontalDistM)} at ${formatBearingDeg(nearest.bearingDeg)} (${cardinalForBearingDeg(nearest.bearingDeg)}).`;
  } else {
    statusLabel = `${sourceLabel} ${formatLiftMps(liftMps)} · 0 uplift columns within ${formatDistanceM(rangeM)}.`;
  }

  return {
    valid: true,
    ringName: typeof spec.name === 'string' && spec.name ? spec.name : 'Ring',
    ringClass: typeof spec.ringClass === 'string' ? spec.ringClass : '--',
    vacuum,
    inOptionBWindow,
    rangeM,
    filterKind,
    sweepMode,
    headingDeg,
    yawRad,
    liftMps,
    terminatorLiftMps: normZero(sample.terminatorLiftMps),
    spireLiftMps: normZero(sample.spireLiftMps),
    cascadeLiftMps: normZero(sample.cascadeLiftMps),
    surgeS: normZero(sample.surgeS),
    surgeU: normZero(sample.surgeU),
    dominantSource: sample.dominantSource,
    terminatorPhase: sample.terminatorPhase,
    airDensity: normZero(sample.airDensity),
    effectiveG: Number.isFinite(sample.effectiveG) ? normZero(sample.effectiveG) : 1,
    intensity: normZero(sample.intensity),
    spireCount,
    waterfallCount,
    cascadeCount,
    totalCount,
    blips,
    nearest,
    strongest,
    statusLabel,
  };
}
