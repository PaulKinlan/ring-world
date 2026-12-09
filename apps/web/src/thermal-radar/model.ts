// Deterministic pilot thermal & weather radar sampler (`?flags=thermal-radar`, Refs #331, #736).
// Zero banned `Math.*`/`Date`/`**` calls (`@arcward/detmath` only), seam-safe across great rings
// via `deltaPosS` & `normalisePos`, combining `@arcward/sim` thermals, `@arcward/worldgen` weather
// cells, and `@arcward/light` shadow-square / terminator irradiance bands.
import {
  absS,
  deltaPosS,
  type Feature,
  type LightSample,
  normalisePos,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin, floorMod } from '@arcward/detmath';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';
import { ringKey } from '@arcward/ringspec';
import {
  collectThermalColumns,
  createThermalSample,
  DEFAULT_THERMAL_TUNING,
  evaluateThermalField,
  type ThermalColumn,
  type ThermalSample,
  type ThermalTuning,
} from '@arcward/sim';
import {
  createWeatherSample,
  type PrecipKind,
  type RingContext,
  type WeatherSample,
  weatherInto,
} from '@arcward/worldgen';

export const THERMAL_RADAR_FLAG = 'thermal-radar';
export const THERMAL_RADAR_EVENT = 'arcward:thermal-radar';
export const THERMAL_RADAR_TOGGLE_KEY = 'KeyT';
export const THERMAL_RADAR_DEFAULT_INTERVAL_MS = 100;

export const THERMAL_RADAR_RANGES_M = [2_000, 8_000, 25_000] as const;
export type RadarRangeM = (typeof THERMAL_RADAR_RANGES_M)[number];
export type RadarOrientation = 'heading-up' | 'spinward-up';

const RAD_TO_DEG = 180 / Math.PI;
const WEATHER_GRID_STEPS = [-0.72, -0.36, 0, 0.36, 0.72] as const;

export interface ThermalRadarBlip {
  readonly id: string;
  readonly kind: 'spire' | 'cascade' | 'waterfall' | 'terminator';
  readonly dsM: number;
  readonly duM: number;
  readonly altM: number;
  readonly radiusM: number;
  readonly liftMps: number;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly screenNormX: number;
  readonly screenNormY: number;
}

export interface WeatherRadarCell {
  readonly id: string;
  readonly precipKind: PrecipKind;
  readonly precipRate: number;
  readonly cloudCover: number;
  readonly dsM: number;
  readonly duM: number;
  readonly radiusM: number;
  readonly distanceM: number;
  readonly screenNormX: number;
  readonly screenNormY: number;
}

export interface TerminatorBandSample {
  readonly active: boolean;
  readonly phase: 'dawn' | 'dusk' | 'none';
  readonly sunVisible: number;
  readonly daylight: number;
  readonly gradientPerKm: number;
  readonly liftMps: number;
  readonly bandOffsetS_M: number;
  readonly screenNormX: number;
  readonly screenNormY: number;
  readonly bandAxisAngleRad: number;
}

export interface ThermalRadarSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly timeS: number;
  readonly rangeM: RadarRangeM;
  readonly orientation: RadarOrientation;
  readonly observerPos: RingPos;
  readonly yawRad: number;
  readonly aglM: number;
  readonly localThermal: ThermalSample;
  readonly localWeather: WeatherSample | null;
  readonly thermals: readonly ThermalRadarBlip[];
  readonly weatherCells: readonly WeatherRadarCell[];
  readonly terminator: TerminatorBandSample;
  readonly nearestThermal: ThermalRadarBlip | null;
  readonly strongestThermal: ThermalRadarBlip | null;
  readonly nearestStormM: number;
}

export interface ThermalRadarState {
  readonly columns: ThermalColumn[];
  readonly localThermal: ThermalSample;
  readonly weatherScratch: WeatherSample;
  readonly lightCenter: LightSample;
  readonly lightMinus: LightSample;
  readonly lightPlus: LightSample;
  readonly thermals: ThermalRadarBlip[];
  readonly weatherCells: WeatherRadarCell[];
}

export interface SampleThermalRadarInput {
  readonly spec: RingSpec;
  readonly observerPos: RingPos;
  readonly yawRad: number;
  readonly timeS: number;
  readonly rangeM: RadarRangeM;
  readonly orientation: RadarOrientation;
  readonly groundElevationM?: number;
  readonly ctx?: RingContext | null;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly thermalTuning?: Readonly<ThermalTuning>;
  readonly repairedMask?: number;
  readonly sampleWeatherAt?: (
    pos: RingPos,
    timeS: number,
    out: WeatherSample,
  ) => WeatherSample | null;
}

function isValidSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    !!spec &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeNormalise(pos: RingPos, circumferenceM: number): RingPos {
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) {
    return { ts0: 0, s: 0, u: pos.u, h: pos.h };
  }
  const wrappedTs0 = floorMod(Math.floor(pos.ts0), tiles);
  const subTs0S = (pos.ts0 - Math.floor(pos.ts0)) * TILE_BASE_M;
  return normalisePos(
    {
      ts0: wrappedTs0,
      s: pos.s + subTs0S,
      u: pos.u,
      h: pos.h,
    },
    circumferenceM,
  );
}

function safeRingKey(spec: RingSpec): RingKey {
  try {
    return ringKey(spec);
  } catch {
    return `${spec.name ?? 'ring'}:fallback` as RingKey;
  }
}

/**
 * Projects `(dsM, duM)` into normalized scope coordinates `[-1, 1]` where `-Y` is up on screen
 * and `+X` is right on screen.
 */
export function projectRadarOffset(
  dsM: number,
  duM: number,
  rangeM: number,
  orientation: RadarOrientation,
  yawRad: number,
): readonly [number, number] {
  if (!Number.isFinite(dsM) || !Number.isFinite(duM) || !Number.isFinite(rangeM) || rangeM <= 0) {
    return [0, 0];
  }
  if (orientation === 'spinward-up') {
    return [duM / rangeM, -dsM / rangeM];
  }
  const cy = dcos(yawRad);
  const sy = dsin(yawRad);
  // Forward in local tangent frame: (+cos(yaw), +sin(yaw)); Right: (-sin(yaw), +cos(yaw)).
  const fwdM = dsM * cy + duM * sy;
  const rightM = -dsM * sy + duM * cy;
  return [rightM / rangeM, -fwdM / rangeM];
}

/** Ring-frame bearing in `[0, 360)` where `0° = +S (Spinward)`, `90° = +U`. */
export function bearingDegFromOffset(dsM: number, duM: number): number {
  if (!Number.isFinite(dsM) || !Number.isFinite(duM) || (dsM === 0 && duM === 0)) return 0;
  const deg = datan2(duM, dsM) * RAD_TO_DEG;
  const mod = floorMod(deg, 360);
  return mod === 0 ? 0 : mod;
}

/** Allocates reusable scratch containers for 10 Hz pilot scope polling. */
export function createThermalRadarState(): ThermalRadarState {
  return {
    columns: [],
    localThermal: createThermalSample(),
    weatherScratch: createWeatherSample(),
    lightCenter: createLightSample(),
    lightMinus: createLightSample(),
    lightPlus: createLightSample(),
    thermals: [],
    weatherCells: [],
  };
}

/** Cycles cleanly across `2 km -> 8 km -> 25 km -> 2 km` radar zoom rings. */
export function nextRadarRangeM(current: RadarRangeM): RadarRangeM {
  const idx = THERMAL_RADAR_RANGES_M.indexOf(current);
  const next = THERMAL_RADAR_RANGES_M[(idx + 1) % THERMAL_RADAR_RANGES_M.length];
  return next ?? THERMAL_RADAR_RANGES_M[0];
}

/**
 * Samples local thermal updraft columns, `@arcward/worldgen` weather/precipitation cells, and
 * `@arcward/light` shadow-square/terminator bands across `rangeM` around `observerPos`.
 */
export function sampleThermalRadar(
  state: ThermalRadarState,
  input: SampleThermalRadarInput,
): ThermalRadarSnapshot | null {
  const { spec } = input;
  if (!isValidSpec(spec) || !isFinitePos(input.observerPos)) {
    return null;
  }

  const obsPos = safeNormalise(input.observerPos, spec.circumferenceM);
  const yawRad = Number.isFinite(input.yawRad) ? input.yawRad : 0;
  const timeS = Number.isFinite(input.timeS) ? input.timeS : 0;
  const rangeM: RadarRangeM = THERMAL_RADAR_RANGES_M.includes(input.rangeM)
    ? input.rangeM
    : THERMAL_RADAR_RANGES_M[1];
  const orientation: RadarOrientation =
    input.orientation === 'spinward-up' ? 'spinward-up' : 'heading-up';
  const tuning = input.thermalTuning ?? DEFAULT_THERMAL_TUNING;
  const repairedMask =
    input.repairedMask !== undefined && Number.isFinite(input.repairedMask)
      ? input.repairedMask
      : 0;
  const groundM =
    input.groundElevationM !== undefined && Number.isFinite(input.groundElevationM)
      ? Math.max(0, input.groundElevationM)
      : 0;
  const aglM = Math.max(0, obsPos.h - groundM);

  const rk = safeRingKey(spec);
  const queryRadiusM = Math.max(rangeM * 1.1, tuning.spireQueryRadiusM);

  state.columns.length = 0;
  try {
    collectThermalColumns(
      spec,
      input.ctx ?? null,
      obsPos,
      queryRadiusM,
      state.columns,
      tuning,
      input.featuresOverride,
    );
  } catch {
    state.columns.length = 0;
  }

  try {
    evaluateThermalField(
      spec,
      obsPos,
      aglM,
      timeS,
      state.columns,
      repairedMask,
      state.localThermal,
      tuning,
    );
  } catch {
    // Preserve previous/zeroed thermal sample on invalid tuning.
  }

  // Evaluate shadow-square / orbital terminator band using `@arcward/light`.
  const obsAbsS = absS(obsPos);
  const safeAbsS = Number.isFinite(obsAbsS) ? obsAbsS : obsPos.ts0 * TILE_BASE_M + obsPos.s;
  const probeStepM = Math.min(spec.circumferenceM * 0.01, Math.max(300, rangeM * 0.15));
  lightAtInto(spec, safeAbsS, obsPos.u, timeS, state.lightCenter, repairedMask);
  lightAtInto(spec, safeAbsS - probeStepM, obsPos.u, timeS, state.lightMinus, repairedMask);
  lightAtInto(spec, safeAbsS + probeStepM, obsPos.u, timeS, state.lightPlus, repairedMask);
  const daylight = dayFractionAt(spec, safeAbsS, timeS);

  const dSunDs =
    probeStepM > 0
      ? (clamp(state.lightPlus.sunVisible, 0, 1) - clamp(state.lightMinus.sunVisible, 0, 1)) /
        (2 * probeStepM)
      : 0;
  const gradientPerKm = dSunDs * 1_000;
  const penumbra =
    4 * clamp(state.lightCenter.sunVisible, 0, 1) * (1 - clamp(state.lightCenter.sunVisible, 0, 1));
  const termActive =
    state.localThermal.terminatorPhase !== 'none' ||
    (penumbra > 0.05 && Math.abs(gradientPerKm) > 0.0005);
  const bandOffsetS_M =
    Math.abs(dSunDs) > 1e-7
      ? clamp((0.5 - state.lightCenter.sunVisible) / dSunDs, -rangeM * 0.9, rangeM * 0.9)
      : 0;
  const [termX, termY] = projectRadarOffset(bandOffsetS_M, 0, rangeM, orientation, yawRad);
  const bandAxisAngleRad = orientation === 'spinward-up' ? 0 : -yawRad;

  const terminator: TerminatorBandSample = {
    active: termActive,
    phase: state.localThermal.terminatorPhase,
    sunVisible: clamp(state.lightCenter.sunVisible, 0, 1),
    daylight,
    gradientPerKm,
    liftMps: state.localThermal.terminatorLiftMps,
    bandOffsetS_M,
    screenNormX: termX,
    screenNormY: termY,
    bandAxisAngleRad,
  };

  // Populate thermal updraft radar blips within `rangeM`.
  state.thermals.length = 0;
  for (let i = 0; i < state.columns.length; i++) {
    const col = state.columns[i];
    if (!col || !isFinitePos(col.pos)) continue;
    const dsM = deltaPosS(obsPos, col.pos, spec.circumferenceM);
    const duM = col.pos.u - obsPos.u;
    const distM = dhypot(dsM, duM);
    if (!Number.isFinite(distM) || distM > rangeM + col.radiusM) continue;
    const [sx, sy] = projectRadarOffset(dsM, duM, rangeM, orientation, yawRad);
    const effectiveLift =
      col.peakLiftMps * (Number.isFinite(col.conditionScale) ? col.conditionScale : 1);
    state.thermals.push({
      id: col.id,
      kind: col.kind,
      dsM,
      duM,
      altM: col.pos.h,
      radiusM: col.radiusM,
      liftMps: effectiveLift,
      distanceM: distM,
      bearingDeg: bearingDegFromOffset(dsM, duM),
      screenNormX: sx,
      screenNormY: sy,
    });
  }

  state.thermals.sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : 1));
  const nearestThermal = state.thermals[0] ?? null;
  let strongestThermal: ThermalRadarBlip | null = null;
  for (const blip of state.thermals) {
    if (!strongestThermal || blip.liftMps > strongestThermal.liftMps) {
      strongestThermal = blip;
    }
  }

  // Sample local weather + 5x5 coarse radar grid if worldgen RingContext or custom sampler is supplied.
  state.weatherCells.length = 0;
  let localWeather: WeatherSample | null = null;
  let nearestStormM = Number.POSITIVE_INFINITY;

  const evalWeather = (pos: RingPos, lightLit: number, litGradS: number): WeatherSample | null => {
    try {
      if (input.sampleWeatherAt) {
        return input.sampleWeatherAt(pos, timeS, state.weatherScratch);
      }
      if (input.ctx) {
        return weatherInto(input.ctx, pos, timeS, state.weatherScratch, {
          lit: lightLit,
          litGradS,
        });
      }
    } catch {
      return null;
    }
    return null;
  };

  const wLocal = evalWeather(obsPos, state.lightCenter.sunVisible, dSunDs);
  if (wLocal) {
    localWeather = { ...wLocal };
    if (Number.isFinite(wLocal.stormCellDistM)) {
      nearestStormM = wLocal.stormCellDistM;
    }
  }

  if (input.ctx || input.sampleWeatherAt) {
    const cellRadiusM = rangeM * 0.36 * 0.65;
    const halfWidthM = spec.widthM * 0.49;
    let cellIdx = 0;
    for (const fs of WEATHER_GRID_STEPS) {
      const dsM = fs * rangeM;
      for (const fu of WEATHER_GRID_STEPS) {
        const duM = fu * rangeM;
        const distM = dhypot(dsM, duM);
        if (distM > rangeM * 0.95) continue;
        const targetU = obsPos.u + duM;
        if (targetU < -halfWidthM || targetU > halfWidthM) continue;
        const probePos = safeNormalise(
          {
            ts0: obsPos.ts0,
            s: obsPos.s + dsM,
            u: targetU,
            h: obsPos.h,
          },
          spec.circumferenceM,
        );
        const wCell = evalWeather(probePos, state.lightCenter.sunVisible, dSunDs);
        cellIdx++;
        if (!wCell) continue;
        if (Number.isFinite(wCell.stormCellDistM)) {
          const approxDist = Math.max(0, distM + wCell.stormCellDistM);
          if (approxDist < nearestStormM) nearestStormM = approxDist;
        }
        if (wCell.precipKind !== 'none' || wCell.cloudCover >= 0.58) {
          const [sx, sy] = projectRadarOffset(dsM, duM, rangeM, orientation, yawRad);
          state.weatherCells.push({
            id: `wx-${cellIdx}`,
            precipKind: wCell.precipKind,
            precipRate: clamp(wCell.precipRate, 0, 1),
            cloudCover: clamp(wCell.cloudCover, 0, 1),
            dsM,
            duM,
            radiusM: cellRadiusM,
            distanceM: distM,
            screenNormX: sx,
            screenNormY: sy,
          });
        }
      }
    }
  }

  return {
    active: true,
    ringKey: rk,
    timeS,
    rangeM,
    orientation,
    observerPos: obsPos,
    yawRad,
    aglM,
    localThermal: { ...state.localThermal },
    localWeather,
    thermals: state.thermals.slice(),
    weatherCells: state.weatherCells.slice(),
    terminator,
    nearestThermal,
    strongestThermal,
    nearestStormM,
  };
}
