// Zero-import synchronous WAT/WASM herd steering, ecology-gradient dedup (`mapEcoCells`),
// and herd drift kernel wrapper (`packages/sim/src/fauna/herd-wasm/`).
// Strictly <= 4,096 B, 0 imports, 0 steady-state allocations, 0-ULP parity vs pure TS.
import { floorMod } from '@arcward/core';
import {
  ECOLOGY_Q_MAX,
  type EcologyGrid,
  type FaunaCatalog,
  type FaunaSpecies,
} from '@arcward/worldgen';
import { faunaHypot2 } from '../det-trig.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_BECKON_STANDOFF_M,
  FAUNA_MAX_ACTIVE_HERDS,
} from '../types.ts';
import { HERD_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_HERDS = FAUNA_MAX_ACTIVE_HERDS; // 72
const MAX_SPECIES = 64;
const MAX_UNIQUE_CELLS = MAX_HERDS * 4; // 288

const OFF_HERD_ANCHOR_TS0 = 0;
const OFF_HERD_ANCHOR_S = 576;
const OFF_HERD_ANCHOR_U = 864;
const OFF_HERD_HEADING = 1440;
const OFF_HERD_FLEE_TIMER = 1728;
const OFF_HERD_BECKON_TIMER = 2016;
const OFF_HERD_SPECIES_ID = 2304;
const OFF_HERD_SEED = 2464;
const OFF_SP_CRUISE = 2816;
const OFF_SP_SEASON_PEAK = 3328;
const OFF_SP_PREF_TEMP = 3840;
const OFF_SP_PREF_MOIST = 4352;
const OFF_SP_SEED_ANGLE = 4864;
const OFF_SP_BODY_PLAN = 5376;
const OFF_SP_ACTIVITY = 5440;
const OFF_SP_ECO_SLOT = 5504;
const OFF_UNIQUE_CELL_ID = 5632;
const OFF_HERD_NBR_U_IDX = 6784;
const OFF_HERD_GUILD_Q16 = 7360;
const OFF_ECO_CELL_TOTAL_BIO = 8704;
const OFF_ECO_CELL_DMG_Q16 = 11008;
const OFF_PARAMS = 11776;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

/** Pure-TS `atob`/`Buffer`-free Base64 decoder safe in browsers, Workers, Node, and workerd. */
export function decodeHerdWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61 /* '=' */) end--;
  if (end <= 0) return new Uint8Array(0);
  const out = new Uint8Array((end * 3) >> 2);
  let p = 0;
  for (let i = 0; i < end; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i) & 127] ?? -1;
    const c1 = i + 1 < end ? (B64_LUT[b64.charCodeAt(i + 1) & 127] ?? -1) : 0;
    const c2 = i + 2 < end ? (B64_LUT[b64.charCodeAt(i + 2) & 127] ?? -1) : 0;
    const c3 = i + 3 < end ? (B64_LUT[b64.charCodeAt(i + 3) & 127] ?? -1) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return new Uint8Array(0);
    out[p++] = (c0 << 2) | (c1 >> 4);
    if (i + 2 < end) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (i + 3 < end) out[p++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

function encodeBodyPlan(plan: FaunaSpecies['bodyPlan']): number {
  switch (plan) {
    case 'grazer':
      return 0;
    case 'burrower':
      return 1;
    case 'shoaler':
      return 2;
    case 'glider':
      return 3;
    case 'construct':
      return 4;
  }
}

function encodeActivityCycle(cycle: FaunaSpecies['activityCycle']): number {
  if (cycle === 'diurnal') return 0;
  if (cycle === 'nocturnal') return 1;
  if (cycle === 'crepuscular') return 2;
  return 3;
}

function mixSeedU32(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}

export interface FaunaHerdWasmKernel {
  readonly herdCountLimit: number;
  readonly speciesCountLimit: number;
  advanceHerds(
    herds: ActiveHerdBuffer,
    catalog: FaunaCatalog,
    halfWidthM: number,
    tilesAround0: number,
    dtS: number,
  ): boolean;
  steerHerds(
    herds: ActiveHerdBuffer,
    catalog: FaunaCatalog,
    ringSeedU32: number,
    circumferenceM: number,
    safeHalfW: number,
    tilesAround0: number,
    boundU: number,
    seasonPhase: number,
    migBiasRad: number,
    dtS: number,
    optBPairs: number,
    lastWindS: number,
    lastWindU: number,
    lastStormIntensity: number,
    lastRainIntensity: number,
    lastMistDensity: number,
    lastPenumbra: number,
    lastSunDotUp: number,
    terminatorPhase: string,
    lastBiomeTempC: number,
    lastBiomeWetness: number,
    weatherLinked: boolean,
    ecology: EcologyGrid | null,
    speciesEcoSlot: Int16Array,
    hasBeckonOrigin: boolean,
    beckonTs0: number,
    beckonS: number,
    beckonU: number,
    alsoAdvanceDtS?: number,
    halfWidthM?: number,
  ): boolean;
}

function initHerdWasmKernel(): FaunaHerdWasmKernel | null {
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeHerdWasmBase64(HERD_KERNEL_WASM_B64);
    if (bytes.byteLength === 0) return null;
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as {
      mem: WebAssembly.Memory;
      advanceHerds: (hCount: number, spCount: number) => void;
      mapEcoCells: (hCount: number) => number;
      steerHerds: (hCount: number, spCount: number, hasEco: number) => void;
      steerAndAdvance: (hCount: number, spCount: number, hasEco: number) => void;
    };

    const mem = exports.mem.buffer;
    const herdAnchorTs0 = new Float64Array(mem, OFF_HERD_ANCHOR_TS0, MAX_HERDS);
    const herdAnchorS = new Float32Array(mem, OFF_HERD_ANCHOR_S, MAX_HERDS);
    const herdAnchorU = new Float64Array(mem, OFF_HERD_ANCHOR_U, MAX_HERDS);
    const herdHeading = new Float32Array(mem, OFF_HERD_HEADING, MAX_HERDS);
    const herdFleeTimer = new Float32Array(mem, OFF_HERD_FLEE_TIMER, MAX_HERDS);
    const herdBeckonTimer = new Float32Array(mem, OFF_HERD_BECKON_TIMER, MAX_HERDS);
    const herdSpeciesId = new Uint16Array(mem, OFF_HERD_SPECIES_ID, MAX_HERDS);
    const herdSeed = new Uint32Array(mem, OFF_HERD_SEED, MAX_HERDS);

    const spCruise = new Float64Array(mem, OFF_SP_CRUISE, MAX_SPECIES);
    const spSeasonPeak = new Float64Array(mem, OFF_SP_SEASON_PEAK, MAX_SPECIES);
    const spPrefTemp = new Float64Array(mem, OFF_SP_PREF_TEMP, MAX_SPECIES);
    const spPrefMoist = new Float64Array(mem, OFF_SP_PREF_MOIST, MAX_SPECIES);
    const spSeedAngle = new Float64Array(mem, OFF_SP_SEED_ANGLE, MAX_SPECIES);
    const spBodyPlan = new Uint8Array(mem, OFF_SP_BODY_PLAN, MAX_SPECIES);
    const spActivity = new Uint8Array(mem, OFF_SP_ACTIVITY, MAX_SPECIES);
    const spEcoSlot = new Int16Array(mem, OFF_SP_ECO_SLOT, MAX_SPECIES);

    const uniqueCellId = new Int32Array(mem, OFF_UNIQUE_CELL_ID, MAX_UNIQUE_CELLS);
    const herdNbrUIdx = new Uint16Array(mem, OFF_HERD_NBR_U_IDX, MAX_UNIQUE_CELLS);
    const herdGuildQ16 = new Uint16Array(mem, OFF_HERD_GUILD_Q16, MAX_UNIQUE_CELLS);
    const ecoCellTotalBio = new Float64Array(mem, OFF_ECO_CELL_TOTAL_BIO, MAX_UNIQUE_CELLS);
    const ecoCellDmgQ16 = new Uint16Array(mem, OFF_ECO_CELL_DMG_Q16, MAX_UNIQUE_CELLS);
    const params = new Float64Array(mem, OFF_PARAMS, 34);

    let lastCatalog: FaunaCatalog | null = null;
    let lastSpeciesCount = 0;
    let lastCatalogValid = false;
    let lastSteerCatalogValid = false;
    let lastRingSeedU32 = Number.NaN;

    let cachedSliceH = MAX_HERDS;
    let slTs0 = herdAnchorTs0;
    let slS = herdAnchorS;
    let slU = herdAnchorU;
    let slHeading = herdHeading;
    let slFlee = herdFleeTimer;
    let slBeckon = herdBeckonTimer;

    function ensureSliceViews(hCount: number): void {
      if (hCount === cachedSliceH) return;
      cachedSliceH = hCount;
      if (hCount === MAX_HERDS) {
        slTs0 = herdAnchorTs0;
        slS = herdAnchorS;
        slU = herdAnchorU;
        slHeading = herdHeading;
        slFlee = herdFleeTimer;
        slBeckon = herdBeckonTimer;
      } else {
        slTs0 = herdAnchorTs0.subarray(0, hCount);
        slS = herdAnchorS.subarray(0, hCount);
        slU = herdAnchorU.subarray(0, hCount);
        slHeading = herdHeading.subarray(0, hCount);
        slFlee = herdFleeTimer.subarray(0, hCount);
        slBeckon = herdBeckonTimer.subarray(0, hCount);
      }
    }

    function syncSpeciesTable(
      catalog: FaunaCatalog,
      spLen: number,
      ringSeedU32: number,
      needSteerFields: boolean,
    ): boolean {
      if (catalog !== lastCatalog || spLen !== lastSpeciesCount) {
        lastCatalog = catalog;
        lastSpeciesCount = spLen;
        lastCatalogValid = true;
        lastSteerCatalogValid = true;
        lastRingSeedU32 = Number.NaN;
        for (let s = 0; s < spLen; s++) {
          const sp = catalog.species[s];
          if (!sp) {
            lastCatalogValid = false;
            lastSteerCatalogValid = false;
            break;
          }
          spCruise[s] = sp.cruiseSpeedMps;
          spSeasonPeak[s] = sp.seasonPeak;
          spPrefTemp[s] = sp.preferredTemp;
          spPrefMoist[s] = sp.preferredMoisture;
          spBodyPlan[s] = encodeBodyPlan(sp.bodyPlan);
          spActivity[s] = encodeActivityCycle(sp.activityCycle);
          if (
            !Number.isFinite(sp.cruiseSpeedMps) ||
            !Number.isFinite(sp.seasonPeak) ||
            !Number.isFinite(sp.preferredTemp) ||
            !Number.isFinite(sp.preferredMoisture)
          ) {
            lastSteerCatalogValid = false;
          }
        }
      }
      if (!lastCatalogValid) return false;
      if (!needSteerFields) return true;
      if (!lastSteerCatalogValid) return false;
      if (ringSeedU32 !== lastRingSeedU32) {
        lastRingSeedU32 = ringSeedU32;
        for (let s = 0; s < spLen; s++) {
          const sp = catalog.species[s];
          if (!sp) return false;
          const spSeedHash = mixSeedU32(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
          spSeedAngle[s] = (((spSeedHash & 0xffff) / 65_535) * 2 - 1) * 0.52;
        }
      }
      return true;
    }

    function syncHerdsIn(herds: ActiveHerdBuffer, hCount: number, copyBeckon: boolean): boolean {
      const std =
        herds.anchorTs0.length === MAX_HERDS &&
        herds.anchorS.length === MAX_HERDS &&
        herds.anchorU.length === MAX_HERDS &&
        herds.headingRad.length === MAX_HERDS &&
        herds.fleeTimerS.length === MAX_HERDS &&
        herds.speciesId.length === MAX_HERDS &&
        herds.seed.length === MAX_HERDS &&
        (!copyBeckon ||
          (herds.beckonTimerS !== undefined && herds.beckonTimerS.length === MAX_HERDS));
      if (std) {
        herdAnchorTs0.set(herds.anchorTs0);
        herdAnchorS.set(herds.anchorS);
        herdAnchorU.set(herds.anchorU);
        herdHeading.set(herds.headingRad);
        herdFleeTimer.set(herds.fleeTimerS);
        herdSpeciesId.set(herds.speciesId);
        herdSeed.set(herds.seed);
        if (copyBeckon && herds.beckonTimerS) {
          herdBeckonTimer.set(herds.beckonTimerS);
        }
        return true;
      }
      for (let h = 0; h < hCount; h++) {
        herdAnchorTs0[h] = herds.anchorTs0[h] ?? 0;
        herdAnchorS[h] = herds.anchorS[h] ?? 0;
        herdAnchorU[h] = herds.anchorU[h] ?? 0;
        herdHeading[h] = herds.headingRad[h] ?? 0;
        herdFleeTimer[h] = herds.fleeTimerS[h] ?? 0;
        herdSpeciesId[h] = herds.speciesId[h] ?? 0;
        herdSeed[h] = herds.seed[h] ?? 0;
        if (copyBeckon && herds.beckonTimerS) {
          herdBeckonTimer[h] = herds.beckonTimerS[h] ?? 0;
        }
      }
      return false;
    }

    return {
      herdCountLimit: MAX_HERDS,
      speciesCountLimit: MAX_SPECIES,

      advanceHerds(herds, catalog, halfWidthM, tilesAround0, dtS) {
        const hCount = herds.count;
        const spLen = catalog.species.length;
        if (hCount <= 0) return true;
        if (
          hCount > MAX_HERDS ||
          spLen <= 0 ||
          spLen > MAX_SPECIES ||
          !Number.isFinite(tilesAround0) ||
          tilesAround0 <= 0 ||
          !Number.isFinite(dtS)
        ) {
          return false;
        }
        if (!syncSpeciesTable(catalog, spLen, 0, false)) return false;

        const std = syncHerdsIn(herds, hCount, false);
        // Pre-wrap only out-of-range/extreme ts0 so WASM matches TS floorMod(1e307, tiles) to 0-ULP.
        for (let h = 0; h < hCount; h++) {
          const ts0 = herdAnchorTs0[h] as number;
          if (!(ts0 >= 0 && ts0 < tilesAround0)) {
            herdAnchorTs0[h] = Number.isFinite(ts0) ? floorMod(ts0, tilesAround0) : 0;
          }
        }

        params[3] = tilesAround0;
        params[21] = dtS;
        params[22] = Number.isFinite(halfWidthM) ? Math.max(0, halfWidthM - 8) : 1e6;

        exports.advanceHerds(hCount, spLen);

        if (std) {
          ensureSliceViews(hCount);
          herds.anchorTs0.set(slTs0);
          herds.anchorS.set(slS);
          herds.anchorU.set(slU);
          herds.headingRad.set(slHeading);
          herds.fleeTimerS.set(slFlee);
        } else {
          for (let h = 0; h < hCount; h++) {
            herds.anchorTs0[h] = herdAnchorTs0[h] as number;
            herds.anchorS[h] = herdAnchorS[h] as number;
            herds.anchorU[h] = herdAnchorU[h] as number;
            herds.headingRad[h] = herdHeading[h] as number;
            herds.fleeTimerS[h] = herdFleeTimer[h] as number;
          }
        }
        return true;
      },

      steerHerds(
        herds,
        catalog,
        ringSeedU32,
        circumferenceM,
        safeHalfW,
        tilesAround0,
        boundU,
        seasonPhase,
        migBiasRad,
        dtS,
        optBPairs,
        lastWindS,
        lastWindU,
        lastStormIntensity,
        lastRainIntensity,
        lastMistDensity,
        lastPenumbra,
        lastSunDotUp,
        terminatorPhase,
        lastBiomeTempC,
        lastBiomeWetness,
        weatherLinked,
        ecology,
        speciesEcoSlot,
        hasBeckonOrigin,
        beckonTs0,
        beckonS,
        beckonU,
        alsoAdvanceDtS,
        halfWidthM,
      ) {
        const hCount = herds.count;
        const spLen = catalog.species.length;
        if (hCount <= 0) return true;
        const doAdvance = alsoAdvanceDtS !== undefined;
        if (
          hCount > MAX_HERDS ||
          spLen <= 0 ||
          spLen > MAX_SPECIES ||
          !Number.isFinite(circumferenceM) ||
          circumferenceM <= 0 ||
          !Number.isFinite(safeHalfW) ||
          safeHalfW <= 0 ||
          !Number.isFinite(tilesAround0) ||
          tilesAround0 <= 0 ||
          !Number.isFinite(dtS) ||
          (doAdvance && !Number.isFinite(alsoAdvanceDtS)) ||
          !Number.isFinite(seasonPhase) ||
          !Number.isFinite(migBiasRad) ||
          !Number.isFinite(lastBiomeTempC) ||
          !Number.isFinite(lastBiomeWetness)
        ) {
          return false;
        }
        if (!syncSpeciesTable(catalog, spLen, ringSeedU32, true)) return false;

        const hasBeckonArr = herds.beckonTimerS !== undefined;
        const std = syncHerdsIn(herds, hCount, hasBeckonArr);
        if (doAdvance) {
          for (let h = 0; h < hCount; h++) {
            const ts0 = herdAnchorTs0[h] as number;
            if (!(ts0 >= 0 && ts0 < tilesAround0)) {
              herdAnchorTs0[h] = Number.isFinite(ts0) ? floorMod(ts0, tilesAround0) : 0;
            }
          }
        }

        const ecoCols = ecology ? ecology.layout.cols : 0;
        const ecoRows = ecology ? ecology.layout.rows : 0;
        const ecoSpCount = ecology ? ecology.layout.speciesCount : 0;
        const hasEco = ecology !== null && ecoCols > 0 && ecoRows > 0 && ecoSpCount > 0;
        if (hasEco && ecology.foodWeb.species.length !== ecoSpCount) {
          return false;
        }

        const windMag = faunaHypot2(lastWindS, lastWindU);
        const hasWind = windMag > 0.25;
        const windDirS = hasWind ? lastWindS / windMag : 0;
        const windDirU = hasWind ? lastWindU / windMag : 0;
        const windWeight = hasWind ? Math.min(1, windMag / 10) : 0;
        const stormActive = hasWind && (lastStormIntensity > 0.35 || windMag > 8);
        const stormWeight = stormActive ? Math.max(lastStormIntensity, windWeight) : 0;
        const wetActive = lastRainIntensity > 0.4 || lastMistDensity > 0.4;
        const wetFactor = wetActive ? Math.max(lastRainIntensity, lastMistDensity) : 0;
        const inTerminator =
          lastPenumbra > 0.15 || Math.abs(lastSunDotUp) < 0.32 || terminatorPhase !== 'none';
        const isNight = lastSunDotUp < -0.05;

        params[0] = dtS;
        params[1] = circumferenceM;
        params[2] = safeHalfW;
        params[3] = tilesAround0;
        params[4] = boundU;
        params[5] = seasonPhase;
        params[6] = migBiasRad;
        params[7] = hasWind ? windDirS * 0.85 * windWeight : 0;
        params[8] = hasWind ? windDirU * 0.85 * windWeight : 0;
        params[9] = hasWind ? 1.0 + 0.25 * windWeight : 1.0;
        params[10] = stormActive ? windDirS * 0.55 * stormWeight : 0;
        params[11] = stormActive ? windDirU * 0.55 * stormWeight : 0;
        params[12] = stormActive ? Math.max(0.45, 1.0 - 0.4 * stormWeight) : 1.0;
        params[13] = wetActive ? Math.max(0.55, 1 - 0.35 * wetFactor) : 1.0;
        params[14] = lastBiomeTempC;
        params[15] = lastBiomeWetness;
        params[16] = 0.25 + (ecology ? 0.45 : 0) + (weatherLinked ? 0.5 : 0);
        params[17] = hasBeckonOrigin ? beckonTs0 : 0;
        params[18] = hasBeckonOrigin ? beckonS : 0;
        params[19] = hasBeckonOrigin ? beckonU : 0;
        params[20] = FAUNA_BECKON_STANDOFF_M;
        params[23] = Math.max(optBPairs, 0);
        params[24] = hasBeckonOrigin ? 1 : 0;
        params[25] = hasBeckonArr ? 1 : 0;
        params[26] = ecoCols;
        params[27] = ecoRows;
        params[28] = ecoSpCount;
        params[29] = isNight ? 0.3 : inTerminator ? 1.05 : 1.1;
        params[30] = isNight ? 1.38 : inTerminator ? 0.95 : 0.28;
        params[31] = inTerminator ? 1.45 : isNight ? 0.55 : 0.45;
        params[32] = wetActive ? Math.max(0.65, 1 - 0.3 * lastMistDensity) : 1.0;

        if (hasEco) {
          for (let s = 0; s < spLen; s++) {
            spEcoSlot[s] = speciesEcoSlot[s] ?? -1;
          }
          const uCount = exports.mapEcoCells(hCount);
          if (uCount < 0 || uCount > MAX_UNIQUE_CELLS) return false;
          const current = ecology.current;
          const damageQ16 = ecology.damageQ16;
          const ecoCells = ecoCols * ecoRows;
          if (current.length < ecoCells * ecoSpCount || damageQ16.length < ecoCells) {
            return false;
          }
          for (let u = 0; u < uCount; u++) {
            const cell = uniqueCellId[u] as number;
            const base = cell * ecoSpCount;
            let totalBioQ16 = 0;
            for (let s = 0; s < ecoSpCount; s++) {
              totalBioQ16 += current[base + s] as number;
            }
            ecoCellTotalBio[u] = totalBioQ16 / ECOLOGY_Q_MAX;
            ecoCellDmgQ16[u] = damageQ16[cell] as number;
          }
          for (let h = 0; h < hCount; h++) {
            const spId = herdSpeciesId[h] as number;
            if (spId >= spLen) continue;
            const ecoSlot = spEcoSlot[spId] as number;
            if (ecoSlot < 0 || ecoSlot >= ecoSpCount) continue;
            const hBase = h << 2;
            herdGuildQ16[hBase] = current[
              (uniqueCellId[herdNbrUIdx[hBase] as number] as number) * ecoSpCount + ecoSlot
            ] as number;
            herdGuildQ16[hBase + 1] = current[
              (uniqueCellId[herdNbrUIdx[hBase + 1] as number] as number) * ecoSpCount + ecoSlot
            ] as number;
            herdGuildQ16[hBase + 2] = current[
              (uniqueCellId[herdNbrUIdx[hBase + 2] as number] as number) * ecoSpCount + ecoSlot
            ] as number;
            herdGuildQ16[hBase + 3] = current[
              (uniqueCellId[herdNbrUIdx[hBase + 3] as number] as number) * ecoSpCount + ecoSlot
            ] as number;
          }
        }

        if (doAdvance) {
          params[21] = alsoAdvanceDtS;
          params[22] =
            halfWidthM !== undefined && Number.isFinite(halfWidthM)
              ? Math.max(0, halfWidthM - 8)
              : 1e6;
          exports.steerAndAdvance(hCount, spLen, hasEco ? 1 : 0);
        } else {
          exports.steerHerds(hCount, spLen, hasEco ? 1 : 0);
        }

        if (std) {
          ensureSliceViews(hCount);
          herds.anchorTs0.set(slTs0);
          herds.anchorS.set(slS);
          herds.anchorU.set(slU);
          herds.headingRad.set(slHeading);
          if (doAdvance) {
            herds.fleeTimerS.set(slFlee);
          }
          if (herds.beckonTimerS) {
            herds.beckonTimerS.set(slBeckon);
          }
        } else {
          for (let h = 0; h < hCount; h++) {
            herds.anchorTs0[h] = herdAnchorTs0[h] as number;
            herds.anchorS[h] = herdAnchorS[h] as number;
            herds.anchorU[h] = herdAnchorU[h] as number;
            herds.headingRad[h] = herdHeading[h] as number;
            if (doAdvance) {
              herds.fleeTimerS[h] = herdFleeTimer[h] as number;
            }
            if (herds.beckonTimerS) {
              herds.beckonTimerS[h] = herdBeckonTimer[h] as number;
            }
          }
        }
        return true;
      },
    };
  } catch {
    return null;
  }
}

let cachedKernel: FaunaHerdWasmKernel | null | undefined;
let herdWasmDisabledForTest = false;

/** Test hook to force pure-TS herd steering/advance fallback without mutating state. */
export function setFaunaHerdWasmDisabledForTest(disabled: boolean): void {
  herdWasmDisabledForTest = disabled;
}

/** Returns the synchronous WAT/WASM herd steering kernel when supported cleanly by host runtime. */
export function getFaunaHerdWasmKernel(): FaunaHerdWasmKernel | null {
  if (herdWasmDisabledForTest) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initHerdWasmKernel();
  }
  return cachedKernel;
}
