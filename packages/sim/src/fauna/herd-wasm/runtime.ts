// Zero-import synchronous WAT/WASM herd steering, ecology-gradient dedup (`mapEcoCells`),
// and herd drift kernel wrapper (`packages/sim/src/fauna/herd-wasm/`).
// Strictly <= 4,096 B, 0 imports, 0 steady-state allocations, 0-ULP parity vs pure TS.
import { floorMod } from '@arcward/core';
import { ECOLOGY_Q_MAX, type EcologyGrid, type FaunaCatalog } from '@arcward/worldgen';
import { faunaHypot2 } from '../det-trig.ts';
import { type ActiveHerdBuffer, FAUNA_BECKON_STANDOFF_M } from '../types.ts';
import {
  type FaunaWasmResidency,
  flushFaunaHerdsIfResident,
  registerFaunaWasmEvictor,
} from '../wasm-residency.ts';
import { HERD_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeHerdWasmBase64,
  encodeHerdActivityCycle,
  encodeHerdBodyPlan,
  MAX_HERDS,
  MAX_SPECIES,
  MAX_UNIQUE_CELLS,
  mixHerdSeedU32,
  OFF_ECO_CELL_DMG_Q16,
  OFF_ECO_CELL_TOTAL_BIO,
  OFF_HERD_ANCHOR_S,
  OFF_HERD_ANCHOR_TS0,
  OFF_HERD_ANCHOR_U,
  OFF_HERD_BECKON_TIMER,
  OFF_HERD_FLEE_TIMER,
  OFF_HERD_GUILD_Q16,
  OFF_HERD_HEADING,
  OFF_HERD_NBR_U_IDX,
  OFF_HERD_SEED,
  OFF_HERD_SPECIES_ID,
  OFF_PARAMS,
  OFF_SP_ACTIVITY,
  OFF_SP_BODY_PLAN,
  OFF_SP_CRUISE,
  OFF_SP_ECO_SLOT,
  OFF_SP_PREF_MOIST,
  OFF_SP_PREF_TEMP,
  OFF_SP_SEASON_PEAK,
  OFF_SP_SEED_ANGLE,
  OFF_UNIQUE_CELL_ID,
} from './layout.ts';

export { decodeHerdWasmBase64 };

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
    residency?: FaunaWasmResidency | null,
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
          spBodyPlan[s] = encodeHerdBodyPlan(sp.bodyPlan);
          spActivity[s] = encodeHerdActivityCycle(sp.activityCycle);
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
          const spSeedHash = mixHerdSeedU32(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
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

    let residentHerdOwner: FaunaWasmResidency | null = null;
    let residentHerdsBuf: ActiveHerdBuffer | null = null;
    let residentHCount = 0;
    let residentHerdGen = -1;
    let residentHasBeckon = false;
    let residentDidAdvance = false;

    let cachedEcoGrid: EcologyGrid | null = null;
    let cachedEcoStep = -1;
    let cachedEcoSpCount = 0;
    let cachedEcoSpSlotArr: Int16Array | null = null;
    let cachedEcoCellCap = 0;
    let cachedEcoCellStamp = new Uint32Array(0);
    let cachedEcoCellTotalBio = new Float64Array(0);
    let cachedEcoCellDmgQ16 = new Uint16Array(0);
    let ecoCacheEpoch = 1;

    const flushResidentHerds = (): void => {
      const hBuf = residentHerdsBuf;
      const hc = residentHCount;
      if (!hBuf || hc <= 0) return;
      ensureSliceViews(hc);
      hBuf.anchorTs0.set(slTs0);
      hBuf.anchorS.set(slS);
      hBuf.anchorU.set(slU);
      hBuf.headingRad.set(slHeading);
      if (residentDidAdvance) {
        hBuf.fleeTimerS.set(slFlee);
      }
      if (hBuf.beckonTimerS) {
        hBuf.beckonTimerS.set(slBeckon);
      }
    };

    const evictHerdResident = (): void => {
      if (residentHerdOwner) {
        flushFaunaHerdsIfResident(residentHerdOwner);
      }
      residentHerdOwner = null;
      residentHerdsBuf = null;
      residentHCount = 0;
      residentHerdGen = -1;
      residentHasBeckon = false;
      residentDidAdvance = false;
    };
    activeHerdEvictor = evictHerdResident;
    registerFaunaWasmEvictor(evictHerdResident);

    return {
      herdCountLimit: MAX_HERDS,
      speciesCountLimit: MAX_SPECIES,

      advanceHerds(herds, catalog, halfWidthM, tilesAround0, dtS) {
        evictHerdResident();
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
        residency,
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
        const stdBuffer =
          herds.anchorTs0.length === MAX_HERDS &&
          herds.anchorS.length === MAX_HERDS &&
          herds.anchorU.length === MAX_HERDS &&
          herds.headingRad.length === MAX_HERDS &&
          herds.fleeTimerS.length === MAX_HERDS &&
          herds.speciesId.length === MAX_HERDS &&
          herds.seed.length === MAX_HERDS &&
          (!hasBeckonArr ||
            (herds.beckonTimerS !== undefined && herds.beckonTimerS.length === MAX_HERDS));
        const resOwner = residency ?? null;
        if (residentHerdOwner !== null && residentHerdOwner !== resOwner) {
          evictHerdResident();
        } else if (!stdBuffer && residentHerdOwner !== null) {
          evictHerdResident();
        }
        const reuseHerdsIn =
          stdBuffer &&
          resOwner !== null &&
          residentHerdOwner === resOwner &&
          residentHerdsBuf === herds &&
          residentHCount === hCount &&
          resOwner.herdGen === residentHerdGen &&
          (!hasBeckonArr || residentHasBeckon);
        const std = reuseHerdsIn ? true : syncHerdsIn(herds, hCount, hasBeckonArr);
        if (!reuseHerdsIn && doAdvance) {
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

        if (hasEco && ecology) {
          const ecoCells = ecoCols * ecoRows;
          const current = ecology.current;
          const damageQ16 = ecology.damageQ16;
          if (current.length < ecoCells * ecoSpCount || damageQ16.length < ecoCells) {
            return false;
          }
          const canCacheEcoCells = resOwner?.deferFlush && !ecology.inStep;
          if (
            !canCacheEcoCells ||
            ecology !== cachedEcoGrid ||
            ecology.stepIndex !== cachedEcoStep ||
            ecoSpCount !== cachedEcoSpCount ||
            speciesEcoSlot !== cachedEcoSpSlotArr
          ) {
            for (let s = 0; s < spLen; s++) {
              spEcoSlot[s] = speciesEcoSlot[s] ?? -1;
            }
          }
          const uCount = exports.mapEcoCells(hCount);
          if (uCount < 0 || uCount > MAX_UNIQUE_CELLS) return false;
          if (canCacheEcoCells) {
            if (
              ecology !== cachedEcoGrid ||
              ecology.stepIndex !== cachedEcoStep ||
              ecoSpCount !== cachedEcoSpCount
            ) {
              cachedEcoGrid = ecology;
              cachedEcoStep = ecology.stepIndex;
              cachedEcoSpCount = ecoSpCount;
              cachedEcoSpSlotArr = speciesEcoSlot;
              if (cachedEcoCellCap < ecoCells) {
                cachedEcoCellCap = ecoCells;
                cachedEcoCellStamp = new Uint32Array(ecoCells);
                cachedEcoCellTotalBio = new Float64Array(ecoCells);
                cachedEcoCellDmgQ16 = new Uint16Array(ecoCells);
                ecoCacheEpoch = 1;
              } else {
                ecoCacheEpoch = (ecoCacheEpoch + 1) >>> 0;
                if (ecoCacheEpoch === 0) {
                  cachedEcoCellStamp.fill(0);
                  ecoCacheEpoch = 1;
                }
              }
            } else {
              cachedEcoSpSlotArr = speciesEcoSlot;
            }
            const epoch = ecoCacheEpoch;
            for (let u = 0; u < uCount; u++) {
              const cell = uniqueCellId[u] as number;
              if (cachedEcoCellStamp[cell] === epoch) {
                ecoCellTotalBio[u] = cachedEcoCellTotalBio[cell] as number;
                ecoCellDmgQ16[u] = cachedEcoCellDmgQ16[cell] as number;
              } else {
                const base = cell * ecoSpCount;
                let totalBioQ16 = 0;
                let s = 0;
                for (; s + 3 < ecoSpCount; s += 4) {
                  totalBioQ16 +=
                    (current[base + s] as number) +
                    (current[base + s + 1] as number) +
                    (current[base + s + 2] as number) +
                    (current[base + s + 3] as number);
                }
                for (; s < ecoSpCount; s++) {
                  totalBioQ16 += current[base + s] as number;
                }
                const bio = totalBioQ16 / ECOLOGY_Q_MAX;
                const dmg = damageQ16[cell] as number;
                cachedEcoCellStamp[cell] = epoch;
                cachedEcoCellTotalBio[cell] = bio;
                cachedEcoCellDmgQ16[cell] = dmg;
                ecoCellTotalBio[u] = bio;
                ecoCellDmgQ16[u] = dmg;
              }
            }
          } else {
            for (let u = 0; u < uCount; u++) {
              const cell = uniqueCellId[u] as number;
              const base = cell * ecoSpCount;
              let totalBioQ16 = 0;
              let s = 0;
              for (; s + 3 < ecoSpCount; s += 4) {
                totalBioQ16 +=
                  (current[base + s] as number) +
                  (current[base + s + 1] as number) +
                  (current[base + s + 2] as number) +
                  (current[base + s + 3] as number);
              }
              for (; s < ecoSpCount; s++) {
                totalBioQ16 += current[base + s] as number;
              }
              ecoCellTotalBio[u] = totalBioQ16 / ECOLOGY_Q_MAX;
              ecoCellDmgQ16[u] = damageQ16[cell] as number;
            }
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
          if (resOwner?.deferFlush && doAdvance) {
            residentHerdOwner = resOwner;
            residentHerdsBuf = herds;
            residentHCount = hCount;
            residentHerdGen = resOwner.herdGen;
            residentHasBeckon = hasBeckonArr;
            residentDidAdvance = true;
            resOwner.herdsInWasm = true;
            resOwner.flushHerdsFromWasm = flushResidentHerds;
            resOwner.residentHerdTs0 = herdAnchorTs0;
            resOwner.residentHerdS = herdAnchorS;
            resOwner.residentHerdU = herdAnchorU;
            resOwner.residentHerdFlee = herdFleeTimer;
          } else {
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
            if (resOwner) {
              resOwner.herdsInWasm = false;
              resOwner.flushHerdsFromWasm = null;
              residentHerdOwner = resOwner;
              residentHerdsBuf = herds;
              residentHCount = hCount;
              residentHerdGen = resOwner.herdGen;
              residentHasBeckon = hasBeckonArr;
              residentDidAdvance = false;
            } else {
              residentHerdOwner = null;
            }
          }
        } else {
          residentHerdOwner = null;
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
let activeHerdEvictor: (() => void) | null = null;

/** Test hook to force pure-TS herd steering/advance fallback without mutating state. */
export function setFaunaHerdWasmDisabledForTest(disabled: boolean): void {
  if (disabled) {
    activeHerdEvictor?.();
  }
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
