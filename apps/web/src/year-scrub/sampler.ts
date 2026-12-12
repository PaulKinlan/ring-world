// Works out the season state of 24 days round the year for where the player stands
// (#4950). Main thread; loaded only when the year dial is first used. Reads worldgen as a
// function of place and time: nothing here moves a clock or tells the sim anything.
import { createSeasonLook, type RingPos, type RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import {
  createSeasonForcing,
  createSeasonPlace,
  createWeatherSample,
  deriveSeasonCycle,
  evalSeasonForcing,
  seasonLookInto,
  seasonPlaceInto,
  weatherInto,
} from '@arcward/worldgen';
import { ringPosToSeasonCoords } from '../season-look/sampler.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { keyframeOffsets, timeAtOffset, type YearInfo, yearInfo } from './model.ts';
import type { YearKeyframe } from './render-bridge.ts';

const Q16_INV = 1 / 65_536;

export interface YearSample {
  readonly info: YearInfo;
  /** Phase of the year now, in turns (0 = mid spring). */
  readonly todayTurns: number;
  readonly frames: readonly YearKeyframe[];
}

export type YearSampler = (spec: RingSpec, pos: RingPos, nowS: number) => YearSample;

export const sampleYear: YearSampler = (spec, pos, nowS) => {
  const cycle = deriveSeasonCycle(spec);
  const info = yearInfo(cycle.periodGameS, dayLengthS(spec));
  const forcing = createSeasonForcing();
  const weather = createWeatherSample();
  const place = createSeasonPlace();
  const look = createSeasonLook();
  const ctx = sharedMainRingContext(spec);
  let hasPlace = false;
  try {
    const [sNorm, uNorm, groundM] = ringPosToSeasonCoords(spec, pos);
    seasonPlaceInto(ctx, sNorm, uNorm, groundM, place);
    hasPlace = true;
  } catch {
    hasPlace = false;
  }
  const frames: YearKeyframe[] = [];
  let todayTurns = 0;
  for (const offsetDeg of keyframeOffsets()) {
    const timeS = timeAtOffset(info, nowS, offsetDeg);
    // One step of one game second: the forcing at game time `timeS`.
    evalSeasonForcing(cycle, timeS, 1, forcing);
    const phaseTurns = forcing.phaseQ16 * Q16_INV;
    if (offsetDeg === 0) todayTurns = phaseTurns;
    let sample: YearKeyframe['weather'] = null;
    try {
      weatherInto(ctx, pos, timeS, weather);
      sample = {
        precipKind: weather.precipKind,
        precipRate: weather.precipRate,
        windS_mps: weather.windS_mps,
        windU_mps: weather.windU_mps,
        cloudCover: weather.cloudCover,
        visibilityM: weather.visibilityM,
        stormCellDistM: weather.stormCellDistM,
        seasonPhase: weather.seasonPhase,
        tempC: weather.tempC,
        airDensity: weather.airDensity,
      };
    } catch {
      sample = null;
    }
    let seasonLook: YearKeyframe['seasonLook'] = null;
    if (hasPlace) {
      try {
        seasonLookInto(cycle, timeS, place, look);
        seasonLook = { ...look };
      } catch {
        seasonLook = null;
      }
    }
    frames.push({
      offsetDeg,
      phaseDeg: phaseTurns * 360,
      growthScale: forcing.growthScaleQ16 * Q16_INV,
      wetnessScale: forcing.wetnessScaleQ16 * Q16_INV,
      weather: sample,
      seasonLook,
    });
  }
  return { info, todayTurns, frames };
};
