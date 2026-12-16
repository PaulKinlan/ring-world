// Cached species-table and ecology-step sync helpers for `packages/sim/src/fauna/herd-wasm/runtime.ts`.
import { ECOLOGY_Q_MAX, type EcologyGrid, type FaunaCatalog } from '@arcward/worldgen';
import { faunaHypot2 } from '../det-trig.ts';
import { type ActiveHerdBuffer, FAUNA_BECKON_STANDOFF_M } from '../types.ts';
import {
  encodeHerdActivityCycle,
  encodeHerdBodyPlan,
  MAX_HERDS,
  MAX_UNIQUE_CELLS,
  mixHerdSeedU32,
} from './layout.ts';

interface HerdSpeciesSyncState {
  lastCatalog: FaunaCatalog | null;
  lastSpeciesCount: number;
  lastCatalogValid: boolean;
  lastSteerCatalogValid: boolean;
  lastRingSeedU32: number;
}

export function createHerdSpeciesSyncState(): HerdSpeciesSyncState {
  return {
    lastCatalog: null,
    lastSpeciesCount: 0,
    lastCatalogValid: false,
    lastSteerCatalogValid: false,
    lastRingSeedU32: Number.NaN,
  };
}

export function syncHerdSpeciesTable(
  state: HerdSpeciesSyncState,
  catalog: FaunaCatalog,
  spLen: number,
  ringSeedU32: number,
  needSteerFields: boolean,
  spCruise: Float64Array,
  spSeasonPeak: Float64Array,
  spPrefTemp: Float64Array,
  spPrefMoist: Float64Array,
  spBodyPlan: Uint8Array,
  spActivity: Uint8Array,
  spSeedAngle: Float64Array,
): boolean {
  if (catalog !== state.lastCatalog || spLen !== state.lastSpeciesCount) {
    state.lastCatalog = catalog;
    state.lastSpeciesCount = spLen;
    state.lastCatalogValid = true;
    state.lastSteerCatalogValid = true;
    state.lastRingSeedU32 = Number.NaN;
    for (let s = 0; s < spLen; s++) {
      const sp = catalog.species[s];
      if (!sp) {
        state.lastCatalogValid = false;
        state.lastSteerCatalogValid = false;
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
        state.lastSteerCatalogValid = false;
      }
    }
  }
  if (!state.lastCatalogValid) return false;
  if (!needSteerFields) return true;
  if (!state.lastSteerCatalogValid) return false;
  if (ringSeedU32 !== state.lastRingSeedU32) {
    state.lastRingSeedU32 = ringSeedU32;
    for (let s = 0; s < spLen; s++) {
      const sp = catalog.species[s];
      if (!sp) return false;
      const spSeedHash = mixHerdSeedU32(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
      spSeedAngle[s] = (((spSeedHash & 0xffff) / 65_535) * 2 - 1) * 0.52;
    }
  }
  return true;
}

interface HerdEcoCellCache {
  grid: EcologyGrid | null;
  step: number;
  spCount: number;
  spSlotArr: Int16Array | null;
  cellCap: number;
  cellStamp: Uint32Array;
  cellTotalBio: Float64Array;
  cellDmgQ16: Uint16Array;
  epoch: number;
}

export function createHerdEcoCellCache(): HerdEcoCellCache {
  return {
    grid: null,
    step: -1,
    spCount: 0,
    spSlotArr: null,
    cellCap: 0,
    cellStamp: new Uint32Array(0),
    cellTotalBio: new Float64Array(0),
    cellDmgQ16: new Uint16Array(0),
    epoch: 1,
  };
}

export function syncHerdEcoInputs(
  cache: HerdEcoCellCache,
  ecology: EcologyGrid,
  ecoCols: number,
  ecoRows: number,
  ecoSpCount: number,
  spLen: number,
  hCount: number,
  canCache: boolean,
  speciesEcoSlot: Int16Array,
  spEcoSlot: Int16Array,
  uniqueCellId: Int32Array,
  herdNbrUIdx: Uint16Array,
  herdSpeciesId: Uint16Array,
  ecoCellTotalBio: Float64Array,
  ecoCellDmgQ16: Uint16Array,
  herdGuildQ16: Uint16Array,
  mapEcoCells: (hCount: number) => number,
): boolean {
  const ecoCells = ecoCols * ecoRows;
  const current = ecology.current;
  const damageQ16 = ecology.damageQ16;
  if (current.length < ecoCells * ecoSpCount || damageQ16.length < ecoCells) {
    return false;
  }
  if (
    !canCache ||
    ecology !== cache.grid ||
    ecology.stepIndex !== cache.step ||
    ecoSpCount !== cache.spCount ||
    speciesEcoSlot !== cache.spSlotArr
  ) {
    for (let s = 0; s < spLen; s++) {
      spEcoSlot[s] = speciesEcoSlot[s] ?? -1;
    }
  }
  const uCount = mapEcoCells(hCount);
  if (uCount < 0 || uCount > MAX_UNIQUE_CELLS) return false;
  if (canCache) {
    if (
      ecology !== cache.grid ||
      ecology.stepIndex !== cache.step ||
      ecoSpCount !== cache.spCount
    ) {
      cache.grid = ecology;
      cache.step = ecology.stepIndex;
      cache.spCount = ecoSpCount;
      cache.spSlotArr = speciesEcoSlot;
      if (cache.cellCap < ecoCells) {
        cache.cellCap = ecoCells;
        cache.cellStamp = new Uint32Array(ecoCells);
        cache.cellTotalBio = new Float64Array(ecoCells);
        cache.cellDmgQ16 = new Uint16Array(ecoCells);
        cache.epoch = 1;
      } else {
        cache.epoch = (cache.epoch + 1) >>> 0;
        if (cache.epoch === 0) {
          cache.cellStamp.fill(0);
          cache.epoch = 1;
        }
      }
    } else {
      cache.spSlotArr = speciesEcoSlot;
    }
    const epoch = cache.epoch;
    for (let u = 0; u < uCount; u++) {
      const cell = uniqueCellId[u] as number;
      if (cache.cellStamp[cell] === epoch) {
        ecoCellTotalBio[u] = cache.cellTotalBio[cell] as number;
        ecoCellDmgQ16[u] = cache.cellDmgQ16[cell] as number;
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
        cache.cellStamp[cell] = epoch;
        cache.cellTotalBio[cell] = bio;
        cache.cellDmgQ16[cell] = dmg;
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
  return true;
}

/** Idle duration (ms) before dropping live herd WASM linear memory while retaining the Module. */
export const FAUNA_HERD_WASM_IDLE_MS = 1000;

interface HerdWasmIdleController {
  arm(): void;
  touch(): void;
  clear(): void;
}

/** Lightweight dirty-flag idle timer controller (`0 Date.now()`, `.unref?.()`, Node & browser safe). */
export function createHerdWasmIdleController(
  onIdle: () => void,
  idleMs: number,
): HerdWasmIdleController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let touched = false;
  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    touched = false;
  };
  const arm = (): void => {
    if (typeof setTimeout !== 'function') return;
    touched = false;
    const next = setTimeout(() => {
      timer = null;
      if (touched) {
        arm();
        return;
      }
      onIdle();
    }, idleMs);
    if (typeof next === 'object' && next !== null && 'unref' in next) {
      (next as { unref?: () => void }).unref?.();
    }
    timer = next;
  };
  const touch = (): void => {
    if (timer !== null) {
      touched = true;
      return;
    }
    arm();
  };
  return { arm, touch, clear };
}

/** Copies active herd inputs into WASM linear memory, returning true when buffers are full-sized. */
export function syncHerdBufferInputsToWasm(
  herds: ActiveHerdBuffer,
  hCount: number,
  copyBeckon: boolean,
  herdAnchorTs0: Float64Array,
  herdAnchorS: Float32Array,
  herdAnchorU: Float64Array,
  herdHeading: Float32Array,
  herdFleeTimer: Float32Array,
  herdSpeciesId: Uint16Array,
  herdSeed: Uint32Array,
  herdBeckonTimer: Float32Array,
): boolean {
  const std =
    herds.anchorTs0.length === MAX_HERDS &&
    herds.anchorS.length === MAX_HERDS &&
    herds.anchorU.length === MAX_HERDS &&
    herds.headingRad.length === MAX_HERDS &&
    herds.fleeTimerS.length === MAX_HERDS &&
    herds.speciesId.length === MAX_HERDS &&
    herds.seed.length === MAX_HERDS &&
    (!copyBeckon || (herds.beckonTimerS !== undefined && herds.beckonTimerS.length === MAX_HERDS));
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

/** Packs deterministic weather, wind, daylight, and ecology params for herd steering WASM. */
export function writeHerdSteerParams(
  params: Float64Array,
  dtS: number,
  circumferenceM: number,
  safeHalfW: number,
  tilesAround0: number,
  boundU: number,
  seasonPhase: number,
  migBiasRad: number,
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
  hasEcology: boolean,
  hasBeckonOrigin: boolean,
  beckonTs0: number,
  beckonS: number,
  beckonU: number,
  hasBeckonArr: boolean,
  ecoCols: number,
  ecoRows: number,
  ecoSpCount: number,
): void {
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
  params[16] = 0.25 + (hasEcology ? 0.45 : 0) + (weatherLinked ? 0.5 : 0);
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
}
