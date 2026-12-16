// Herd seasonal/ecological/weather/beckon steering (WASM fast path + 0-ULP pure-TS reference) and test hooks.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { ECOLOGY_Q_MAX } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { faunaAtan2, faunaHypot2, faunaSinCos, faunaWrapAnglePi } from './det-trig.ts';
import { getFaunaHerdWasmKernel } from './herd-wasm/runtime.ts';
import { isFaunaWindowStripS, resolveFaunaOptionBBandPairs } from './option-b.ts';
import {
  clampSigned,
  syncRingSeedCache,
  syncSpeciesEcoSlots,
  syncSpeciesSeedAngles,
} from './state-env.ts';
import { type FaunaRuntime, runtimes, TWO_PI } from './state-runtime.ts';
import { writeNormalizedTileS } from './steering.ts';
import { deltaPosSFast } from './steering-ts.ts';
import { type ActiveHerdBuffer, FAUNA_BECKON_STANDOFF_M } from './types.ts';
import { flushFaunaHerdsIfResident, markFaunaHerdsMutated } from './wasm-residency.ts';

const herdSteerSinCos = new Float64Array(2);
// Direct-mapped per-call ecology cell total-biomass cache for pure-TS `steerResidentHerdsSeasonalAndBeckonTs`.
const ECO_CELL_CACHE_MASK = 255;
const ecoCellCacheStamp = new Uint32Array(256);
const ecoCellCacheId = new Int32Array(256);
const ecoCellCacheTotalBio = new Float64Array(256);
const ecoCellCacheDmgMul = new Float64Array(256);
let ecoCellStampSeq = 0;

function scoreEcologyCellCached(
  current: Uint16Array,
  damageQ16: Uint16Array,
  speciesCount: number,
  cell: number,
  ecoSlot: number,
  stamp: number,
): number {
  const slot = Math.imul(cell, 2654435761) & ECO_CELL_CACHE_MASK;
  let totalBio: number;
  let dmgMul: number;
  if (ecoCellCacheStamp[slot] === stamp && ecoCellCacheId[slot] === cell) {
    totalBio = ecoCellCacheTotalBio[slot] as number;
    dmgMul = ecoCellCacheDmgMul[slot] as number;
  } else {
    const base = cell * speciesCount;
    let totalBioQ16 = 0;
    for (let s = 0; s < speciesCount; s++) {
      totalBioQ16 += current[base + s] ?? 0;
    }
    totalBio = totalBioQ16 / ECOLOGY_Q_MAX;
    const dmg = (damageQ16[cell] ?? 0) / 65_535;
    dmgMul = 1 - 0.75 * dmg;
    ecoCellCacheStamp[slot] = stamp;
    ecoCellCacheId[slot] = cell;
    ecoCellCacheTotalBio[slot] = totalBio;
    ecoCellCacheDmgMul[slot] = dmgMul;
  }
  const hasGuild = ecoSlot >= 0 && ecoSlot < speciesCount;
  const score = hasGuild
    ? ((current[cell * speciesCount + ecoSlot] ?? 0) / ECOLOGY_Q_MAX) * 0.7 + totalBio * 0.3
    : totalBio;
  return score * dmgMul;
}

/**
 * Pure-TS reference path for herd seasonal/ecology/weather/beckon steering (`0-ULP` parity
 * with `packages/sim/src/fauna/herd-wasm/herd-kernel.wat:steerHerds`).
 */
export function steerResidentHerdsSeasonalAndBeckonTs(
  rt: FaunaRuntime,
  ring: RingSpec,
  seasonPhase: number,
  dtS: number,
): void {
  const catalog = rt.catalog;
  const ctx = rt.ctx;
  if (!catalog || !ctx) return;
  flushFaunaHerdsIfResident(rt.residency);
  syncSpeciesEcoSlots(rt);

  const herds = rt.herds;
  const hCount = herds.count;
  if (hCount <= 0) return;

  const C = ring.circumferenceM;
  const halfC = C * 0.5;
  const tiles = C / TILE_BASE_M;
  const halfTiles = tiles * 0.5;
  const halfW = ctx.halfWidthM;
  const totalTs0 = ctx.tilesAround0;
  const safeHalfW = Number.isFinite(halfW) && halfW > 0 ? halfW : 1e6;
  const boundU = Math.max(8, safeHalfW - 16);
  const ringSeedU32 = syncRingSeedCache(rt, ring);
  const spSeedAngles = syncSpeciesSeedAngles(rt, ringSeedU32);

  const windMag = faunaHypot2(rt.lastWindS, rt.lastWindU);
  const hasWind = windMag > 0.25;
  const windDirS = hasWind ? rt.lastWindS / windMag : 0;
  const windDirU = hasWind ? rt.lastWindU / windMag : 0;
  const windWeight = hasWind ? Math.min(1, windMag / 10) : 0;
  const gliderWindS = hasWind ? windDirS * 0.85 * windWeight : 0;
  const gliderWindU = hasWind ? windDirU * 0.85 * windWeight : 0;
  const gliderWindMul = hasWind ? 1.0 + 0.25 * windWeight : 1.0;
  const stormActive = hasWind && (rt.lastStormIntensity > 0.35 || windMag > 8);
  const stormWeight = stormActive ? Math.max(rt.lastStormIntensity, windWeight) : 0;
  const stormPushS = stormActive ? windDirS * 0.55 * stormWeight : 0;
  const stormPushU = stormActive ? windDirU * 0.55 * stormWeight : 0;
  const stormMul = stormActive ? Math.max(0.45, 1.0 - 0.4 * stormWeight) : 1.0;
  const wetActive = rt.lastRainIntensity > 0.4 || rt.lastMistDensity > 0.4;
  const wetFactor = wetActive ? Math.max(rt.lastRainIntensity, rt.lastMistDensity) : 0;
  const burrowWetMul = wetActive ? Math.max(0.55, 1 - 0.35 * wetFactor) : 1.0;
  const gliderWetMul = wetActive ? Math.max(0.65, 1 - 0.3 * rt.lastMistDensity) : 1.0;

  const inTerminator =
    rt.lastPenumbra > 0.15 || Math.abs(rt.lastSunDotUp) < 0.32 || rt.lastTerminatorPhase !== 'none';
  const isNight = rt.lastSunDotUp < -0.05;
  const diurnalActMul = isNight ? 0.3 : inTerminator ? 1.05 : 1.1;
  const nocturnalActMul = isNight ? 1.38 : inTerminator ? 0.95 : 0.28;
  const crepuscularActMul = inTerminator ? 1.45 : isNight ? 0.55 : 0.45;
  const optBPairs = rt.lastRing === ring ? rt.cachedOptBPairs : resolveFaunaOptionBBandPairs(ring);
  const hasOptBWins = optBPairs > 0;
  const turnAlpha = Math.min(
    1,
    (0.25 + (rt.ecology ? 0.45 : 0) + (rt.weatherLinked ? 0.5 : 0)) * dtS,
  );
  const migBiasRad = rt.lastMigrationBiasRad;
  const lastBiomeTempC = rt.lastBiomeTempC;
  const lastBiomeWetness = rt.lastBiomeWetness;

  const eco = rt.ecology;
  const ecoCols = eco ? eco.layout.cols : 0;
  const ecoRows = eco ? eco.layout.rows : 0;
  const ecoSpCount = eco ? eco.layout.speciesCount : 0;
  const hasEco = eco !== null && ecoCols > 0 && ecoRows > 0 && ecoSpCount > 0;
  const ecoCurrent = eco ? eco.current : null;
  const ecoDmg = eco ? eco.damageQ16 : null;
  let ecoStamp = 0;
  if (hasEco) {
    ecoCellStampSeq = (ecoCellStampSeq + 1) >>> 0;
    if (ecoCellStampSeq === 0) {
      ecoCellCacheStamp.fill(0);
      ecoCellStampSeq = 1;
    }
    ecoStamp = ecoCellStampSeq;
  }

  const anchorTs0 = herds.anchorTs0;
  const anchorS = herds.anchorS;
  const anchorU = herds.anchorU;
  const headingRad = herds.headingRad;
  const fleeTimerS = herds.fleeTimerS;
  const beckonTimerS = herds.beckonTimerS;
  const speciesIdArr = herds.speciesId;
  const seedArr = herds.seed;
  const speciesList = catalog.species;
  const speciesEcoSlot = rt.speciesEcoSlot;
  const hasBeckonOrigin = rt.hasBeckonOrigin;
  const beckonOriginTs0 = rt.beckonOrigin.ts0;
  const beckonOriginS = rt.beckonOrigin.s;
  const beckonOriginU = rt.beckonOrigin.u;
  const ecoHalfW = Math.max(1, safeHalfW);

  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const spId = speciesIdArr[hIdx] as number;
    const sp = speciesList[spId];
    if (!sp) continue;

    const beckonT = beckonTimerS ? (beckonTimerS[hIdx] as number) : 0;
    if (beckonT > 0) {
      if (beckonTimerS) beckonTimerS[hIdx] = Math.max(0, beckonT - dtS);
      if (hasBeckonOrigin && (fleeTimerS[hIdx] as number) <= 0) {
        const hTs0 = anchorTs0[hIdx] as number;
        const hS = anchorS[hIdx] as number;
        const hU = anchorU[hIdx] as number;
        const ds = deltaPosSFast(
          hTs0,
          hS,
          beckonOriginTs0,
          beckonOriginS,
          C,
          halfC,
          tiles,
          halfTiles,
        );
        const du = beckonOriginU - hU;
        const dist = faunaHypot2(ds, du);
        if (dist > FAUNA_BECKON_STANDOFF_M + 0.5) {
          headingRad[hIdx] = faunaAtan2(du, ds);
          const stepM = Math.min(dist - FAUNA_BECKON_STANDOFF_M, sp.cruiseSpeedMps * 0.45 * dtS);
          const nextS = hS + (ds / dist) * stepM;
          const nextU = Math.max(-boundU, Math.min(boundU, hU + (du / dist) * stepM));
          const candAbsS = hTs0 * TILE_BASE_M + nextS;
          if (sp.bodyPlan === 'glider' || !hasOptBWins || !isFaunaWindowStripS(ring, candAbsS)) {
            writeNormalizedTileS(anchorTs0, anchorS, hIdx, hTs0, nextS, totalTs0);
            anchorU[hIdx] = nextU;
          }
        }
      }
      continue;
    }

    if ((fleeTimerS[hIdx] as number) > 0) continue;

    const curTs0 = anchorTs0[hIdx] as number;
    const curS = anchorS[hIdx] as number;
    const curU = anchorU[hIdx] as number;
    const curAbsS = curTs0 * TILE_BASE_M + curS;
    const uNorm = Math.max(-1, Math.min(1, curU / safeHalfW));

    // 1. Species seasonal peak + deterministic ring-seed & species azimuth corridor.
    const spSeedAngle = spSeedAngles[spId] as number;
    const herdMeander = ((((seedArr[hIdx] as number) & 0xff) / 255) * 2 - 1) * 0.22;
    const spPhaseAngle =
      (seasonPhase - sp.seasonPeak) * TWO_PI + migBiasRad + spSeedAngle + herdMeander;
    faunaSinCos(spPhaseAngle, herdSteerSinCos);
    let targetS = herdSteerSinCos[1] as number;
    let targetU = (herdSteerSinCos[0] as number) * 0.65 - uNorm * 0.45;

    // 2. Live EcologyGrid biomass/damage gradient seeking (cell-level deduplicated, 0-ULP).
    if (hasEco && ecoCurrent && ecoDmg) {
      const ecoSlot = speciesEcoSlot[spId] ?? -1;
      const rawSNorm = curAbsS / C;
      const sNorm =
        rawSNorm >= 0 && rawSNorm < 1 ? (rawSNorm === 0 ? 0 : rawSNorm) : floorMod(rawSNorm, 1);
      const uEcoNorm = Math.max(-1, Math.min(1, curU / ecoHalfW));
      const col = Math.max(0, Math.min(ecoCols - 1, Math.floor(sNorm * ecoCols)));
      const row = Math.max(0, Math.min(ecoRows - 1, Math.floor((uEcoNorm + 1) * 0.5 * ecoRows)));
      let rawS = 0;
      if (ecoCols > 1) {
        const cPlus = col + 1 >= ecoCols ? 0 : col + 1;
        const cMinus = col <= 0 ? ecoCols - 1 : col - 1;
        rawS =
          scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            cPlus * ecoRows + row,
            ecoSlot,
            ecoStamp,
          ) -
          scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            cMinus * ecoRows + row,
            ecoSlot,
            ecoStamp,
          );
      }
      const rPlus = row + 1 < ecoRows ? row + 1 : ecoRows - 1;
      const rMinus = row > 0 ? row - 1 : 0;
      const spanU = rPlus - rMinus;
      let rawU = 0;
      if (ecoRows > 1 && spanU > 0) {
        rawU =
          (scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            col * ecoRows + rPlus,
            ecoSlot,
            ecoStamp,
          ) -
            scoreEcologyCellCached(
              ecoCurrent,
              ecoDmg,
              ecoSpCount,
              col * ecoRows + rMinus,
              ecoSlot,
              ecoStamp,
            )) *
          (2 / spanU);
      }
      targetS += clampSigned(rawS) * 0.9;
      targetU += clampSigned(rawU) * 0.9;
    }

    // 3. Local biome thermal/moisture comfort + weather/terminator gusts.
    const tempDiff = lastBiomeTempC - sp.preferredTemp;
    if (tempDiff < -4) {
      targetU += -uNorm * Math.min(0.8, (-tempDiff - 4) * 0.08);
    }
    const plan = sp.bodyPlan;
    if (plan === 'burrower' || plan === 'shoaler') {
      if (lastBiomeWetness - sp.preferredMoisture < -0.25) targetU += -uNorm * 0.2;
    }

    let weatherSpeedMul: number;
    if (plan === 'glider') {
      targetS += gliderWindS;
      targetU += gliderWindU;
      weatherSpeedMul = gliderWindMul * gliderWetMul;
    } else {
      targetS -= stormPushS;
      targetU -= stormPushU;
      weatherSpeedMul = plan === 'burrower' ? stormMul * burrowWetMul : stormMul;
    }

    // 4. Shadow-square day-night terminator activity modulation.
    const act = sp.activityCycle;
    const activityMul =
      act === 'crepuscular'
        ? crepuscularActMul
        : act === 'diurnal'
          ? diurnalActMul
          : act === 'nocturnal'
            ? nocturnalActMul
            : 1.0;

    if (plan !== 'glider' && hasOptBWins) {
      const aheadAbsS = curAbsS + (targetS >= 0 ? 96 : -96);
      if (isFaunaWindowStripS(ring, aheadAbsS)) {
        targetS = -targetS;
      }
    }

    const rawCurH = headingRad[hIdx] as number;
    const curHeading = Number.isFinite(rawCurH) ? rawCurH : 0;
    const vecMag = faunaHypot2(targetS, targetU);
    const desiredHeading = vecMag > 1e-4 ? faunaAtan2(targetU, targetS) : curHeading;
    const delta = faunaWrapAnglePi(desiredHeading - curHeading);
    const nextHeading = faunaWrapAnglePi(curHeading + delta * turnAlpha);
    headingRad[hIdx] = nextHeading;

    // 5. Apply differential anchor speed modulation (keeps WASM `stepCreaturesInPlace` parity intact).
    const totalSpeedMul = Math.max(0.15, Math.min(1.65, activityMul * weatherSpeedMul));
    const extraStepM = (totalSpeedMul - 1) * sp.cruiseSpeedMps * 0.12 * dtS;
    if (Math.abs(extraStepM) > 1e-5) {
      faunaSinCos(nextHeading, herdSteerSinCos);
      const nextS = curS + (herdSteerSinCos[1] as number) * extraStepM;
      const nextU = Math.max(
        -boundU,
        Math.min(boundU, curU + (herdSteerSinCos[0] as number) * extraStepM),
      );
      const candAbsS = curTs0 * TILE_BASE_M + nextS;
      if (plan === 'glider' || !hasOptBWins || !isFaunaWindowStripS(ring, candAbsS)) {
        writeNormalizedTileS(anchorTs0, anchorS, hIdx, curTs0, nextS, totalTs0);
        anchorU[hIdx] = nextU;
      }
    }
  }
  markFaunaHerdsMutated(rt.residency);
}

/**
 * Aligns calm resident herds with deterministic seasonal, ecological, and microclimate routes and
 * gently steers beckoned herds toward the safe 12 m observation ring, respecting rim walls and
 * O'Neill Option B recessed glass window strips.
 */
export function steerResidentHerdsSeasonalAndBeckon(
  rt: FaunaRuntime,
  ring: RingSpec,
  seasonPhase: number,
  dtS: number,
  alsoAdvanceDtS?: number,
): boolean {
  const catalog = rt.catalog;
  const ctx = rt.ctx;
  if (!catalog || !ctx) return false;
  syncSpeciesEcoSlots(rt);

  const kernel = getFaunaHerdWasmKernel();
  if (kernel) {
    const safeHalfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1e6;
    const boundU = Math.max(8, safeHalfW - 16);
    const ringSeedU32 = syncRingSeedCache(rt, ring);
    const optBPairs =
      rt.lastRing === ring ? rt.cachedOptBPairs : resolveFaunaOptionBBandPairs(ring);
    if (
      kernel.steerHerds(
        rt.herds,
        catalog,
        ringSeedU32,
        ring.circumferenceM,
        safeHalfW,
        ctx.tilesAround0,
        boundU,
        seasonPhase,
        rt.lastMigrationBiasRad,
        dtS,
        optBPairs,
        rt.lastWindS,
        rt.lastWindU,
        rt.lastStormIntensity,
        rt.lastRainIntensity,
        rt.lastMistDensity,
        rt.lastPenumbra,
        rt.lastSunDotUp,
        rt.lastTerminatorPhase,
        rt.lastBiomeTempC,
        rt.lastBiomeWetness,
        rt.weatherLinked,
        rt.ecology,
        rt.speciesEcoSlot,
        rt.hasBeckonOrigin,
        rt.beckonOrigin.ts0,
        rt.beckonOrigin.s,
        rt.beckonOrigin.u,
        alsoAdvanceDtS,
        ctx.halfWidthM,
        rt.residency,
      )
    ) {
      return alsoAdvanceDtS !== undefined;
    }
  }

  steerResidentHerdsSeasonalAndBeckonTs(rt, ring, seasonPhase, dtS);
  return false;
}

/** Internal test helper returning active herd state buffer for differential tests (not re-exported publicly). */
export function getFaunaHerdsBufferForTest(world: World): ActiveHerdBuffer | null {
  const rt = runtimes.get(world);
  if (!rt) return null;
  flushFaunaHerdsIfResident(rt.residency);
  return rt.herds;
}

/** Internal test helper exercising WASM vs pure-TS herd steering directly on an initialized world. */
export function steerFaunaHerdsForTest(
  world: World,
  dtS: number,
  seasonPhase: number,
  useWasm: boolean,
): boolean {
  const rt = runtimes.get(world);
  const ring = world.ring;
  if (!rt || !ring) return false;
  flushFaunaHerdsIfResident(rt.residency);
  if (useWasm) {
    steerResidentHerdsSeasonalAndBeckon(rt, ring, seasonPhase, dtS);
  } else {
    steerResidentHerdsSeasonalAndBeckonTs(rt, ring, seasonPhase, dtS);
  }
  return true;
}
