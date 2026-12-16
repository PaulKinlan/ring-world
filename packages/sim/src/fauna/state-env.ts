// Ring seed caches, ecology species slot mapping, and local climate/weather sync for fauna.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { climateInto } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/ring-ground.ts';
import { getTerminatorWeatherState } from '../weather-terminator/store.ts';
import { hashSeedU32, mixSeed } from './materialize.ts';
import { type FaunaRuntime, TWO_PI } from './state-runtime.ts';
import type { FaunaWeatherSample } from './types.ts';

function clampUnit(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

/** Clamps a finite scalar to `[-1, 1]`, substituting `0` for non-finite inputs. */
export function clampSigned(v: number): number {
  return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
}

/** Synchronises cached 32-bit ring seed and seasonal migration bias coefficients. */
export function syncRingSeedCache(rt: FaunaRuntime, ring: RingSpec): number {
  if (rt.cachedRingSeedValue !== ring.seed) {
    rt.cachedRingSeedValue = ring.seed;
    const seedU32 = hashSeedU32(ring.seed);
    rt.cachedRingSeedU32 = seedU32;
    const baseUnit = (seedU32 & 0xffff) / 65_535;
    const phaseUnit = ((seedU32 >>> 16) & 0xffff) / 65_535;
    rt.cachedRingSeedBaseBias = (baseUnit * 2 - 1) * 0.42;
    rt.cachedRingSeedPhaseRad = phaseUnit * TWO_PI;
  }
  return rt.cachedRingSeedU32;
}

/** Returns deterministic seasonal corridor migration bias (rad) for the ring seed and season. */
export function ringSeedMigrationBias(
  rt: FaunaRuntime,
  ring: RingSpec,
  seasonPhase: number,
): number {
  syncRingSeedCache(rt, ring);
  return (
    rt.cachedRingSeedBaseBias + Math.sin(seasonPhase * TWO_PI + rt.cachedRingSeedPhaseRad) * 0.13
  );
}

/** Maps fauna catalog species IDs onto live `EcologyGrid` food-web slot indices. */
export function syncSpeciesEcoSlots(rt: FaunaRuntime): void {
  const eco = rt.ecology;
  const catalog = rt.catalog;
  if (!eco || !catalog) return;
  if (rt.ecoSlotGrid === eco && rt.ecoSlotCatalog === catalog) return;
  const spCount = catalog.species.length;
  if (rt.speciesEcoSlot.length < spCount) {
    rt.speciesEcoSlot = new Int16Array(Math.max(64, spCount));
  }
  const foodSpecies = eco.foodWeb.species;
  for (let i = 0; i < spCount; i++) {
    const sp = catalog.species[i];
    let matched = -1;
    if (sp?.ecologySpeciesId) {
      for (let j = 0; j < foodSpecies.length; j++) {
        if (foodSpecies[j]?.id === sp.ecologySpeciesId) {
          matched = j;
          break;
        }
      }
    }
    rt.speciesEcoSlot[i] = matched;
  }
  rt.ecoSlotGrid = eco;
  rt.ecoSlotCatalog = catalog;
}

/** Computes cached deterministic per-species azimuthal offset angles from `ringSeedU32`. */
export function syncSpeciesSeedAngles(rt: FaunaRuntime, ringSeedU32: number): Float64Array {
  const catalog = rt.catalog;
  if (!catalog) return rt.speciesSeedAngle;
  const spCount = catalog.species.length;
  if (rt.seedAngleCatalog === catalog && rt.seedAngleRingSeedU32 === ringSeedU32) {
    return rt.speciesSeedAngle;
  }
  if (rt.speciesSeedAngle.length < spCount) {
    rt.speciesSeedAngle = new Float64Array(Math.max(64, spCount));
  }
  const out = rt.speciesSeedAngle;
  for (let i = 0; i < spCount; i++) {
    const sp = catalog.species[i];
    if (!sp) {
      out[i] = 0;
      continue;
    }
    const spSeedHash = mixSeed(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
    out[i] = (((spSeedHash & 0xffff) / 65_535) * 2 - 1) * 0.52;
  }
  rt.seedAngleCatalog = catalog;
  rt.seedAngleRingSeedU32 = ringSeedU32;
  return out;
}

function resetWeatherScratch(sample: FaunaWeatherSample): void {
  sample.tempC = undefined;
  sample.wetness = undefined;
  sample.rainIntensity = undefined;
  sample.stormIntensity = undefined;
  sample.windS = undefined;
  sample.windU = undefined;
  sample.terminatorPhase = undefined;
  sample.penumbra = undefined;
  sample.mistDensity = undefined;
  sample.gustS = undefined;
  sample.gustU = undefined;
  sample.gustMps = undefined;
}

/** Samples biome climate and optional weather-terminator / custom microclimate state around `pos`. */
export function syncClimateAndWeather(
  world: World,
  rt: FaunaRuntime,
  ring: RingSpec,
  pos: Readonly<RingPos>,
  movedCells: boolean,
): void {
  const C = ring.circumferenceM;
  if (!rt.hasClimateSample || movedCells || (world.tick & 15) === 0) {
    if (isFullRingSpec(ring) && rt.ctx) {
      try {
        const sNorm = floorMod((pos.ts0 * TILE_BASE_M + pos.s) / C, 1);
        const uNorm = Math.max(-1, Math.min(1, pos.u / Math.max(1, rt.ctx.halfWidthM)));
        climateInto(rt.ctx, sNorm, uNorm, rt.climateSample);
      } catch {
        rt.climateSample.tempC = 14;
        rt.climateSample.wetness = 0.45;
        rt.climateSample.rainMm = 900;
      }
    } else {
      rt.climateSample.tempC = 14;
      rt.climateSample.wetness = 0.45;
      rt.climateSample.rainMm = 900;
    }
    rt.hasClimateSample = true;
  }

  const seasonTempDelta = rt.seasonCycle ? rt.seasonForcing.tempDeltaC * 0.1 : 0;
  const seasonWetScale = rt.seasonCycle ? rt.seasonForcing.wetnessScaleQ16 / 65_536 : 1;
  const baseTemp = Number.isFinite(rt.climateSample.tempC) ? rt.climateSample.tempC : 14;
  const baseWet = Number.isFinite(rt.climateSample.wetness) ? rt.climateSample.wetness : 0.45;
  let biomeTempC = baseTemp + seasonTempDelta;
  let biomeWetness = clampUnit(baseWet * seasonWetScale);

  if (rt.weatherProvider) {
    resetWeatherScratch(rt.weatherSample);
    try {
      rt.weatherProvider(world, pos, rt.weatherSample);
    } catch {
      resetWeatherScratch(rt.weatherSample);
    }
    const ws = rt.weatherSample;
    rt.weatherLinked = true;
    if (Number.isFinite(ws.tempC)) biomeTempC = ws.tempC as number;
    if (Number.isFinite(ws.wetness)) biomeWetness = clampUnit(ws.wetness as number);
    const windS = Number.isFinite(ws.windS)
      ? (ws.windS as number)
      : Number.isFinite(ws.gustS)
        ? (ws.gustS as number)
        : 0;
    const windU = Number.isFinite(ws.windU)
      ? (ws.windU as number)
      : Number.isFinite(ws.gustU)
        ? (ws.gustU as number)
        : 0;
    const gustMps = Number.isFinite(ws.gustMps)
      ? Math.max(0, ws.gustMps as number)
      : Math.hypot(windS, windU);
    rt.lastWindS = windS;
    rt.lastWindU = windU;
    rt.lastTerminatorPhase = ws.terminatorPhase ?? 'none';
    rt.lastPenumbra = clampUnit(ws.penumbra ?? (rt.lastTerminatorPhase !== 'none' ? 0.6 : 0));
    rt.lastMistDensity = clampUnit(ws.mistDensity ?? 0);
    rt.lastRainIntensity = clampUnit(ws.rainIntensity ?? rt.lastMistDensity * 0.5);
    rt.lastStormIntensity = Number.isFinite(ws.stormIntensity)
      ? clampUnit(ws.stormIntensity as number)
      : clampUnit(gustMps / 18);
  } else {
    const term = getTerminatorWeatherState(world);
    if (term) {
      rt.weatherLinked = true;
      rt.lastTerminatorPhase = term.phase;
      rt.lastPenumbra = clampUnit(term.penumbra);
      rt.lastMistDensity = clampUnit(term.mistDensity);
      rt.lastWindS = Number.isFinite(term.gustS) ? term.gustS : 0;
      rt.lastWindU = Number.isFinite(term.gustU) ? term.gustU : 0;
      const gustMps = Number.isFinite(term.gustMps) ? Math.max(0, term.gustMps) : 0;
      rt.lastStormIntensity = clampUnit(gustMps / 18);
      rt.lastRainIntensity = clampUnit(rt.lastMistDensity * 0.6);
    } else {
      rt.weatherLinked = false;
      rt.lastTerminatorPhase = 'none';
      rt.lastPenumbra = 0;
      rt.lastMistDensity = 0;
      rt.lastRainIntensity = 0;
      rt.lastStormIntensity = 0;
      rt.lastWindS = 0;
      rt.lastWindU = 0;
    }
  }

  rt.lastBiomeTempC = Number.isFinite(biomeTempC) ? biomeTempC : 14;
  rt.lastBiomeWetness = clampUnit(biomeWetness);
}
