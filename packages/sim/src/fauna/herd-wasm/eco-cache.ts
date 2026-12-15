// Cached species-table and ecology-step sync helpers for `packages/sim/src/fauna/herd-wasm/runtime.ts`.
import { ECOLOGY_Q_MAX, type EcologyGrid, type FaunaCatalog } from '@arcward/worldgen';
import {
  encodeHerdActivityCycle,
  encodeHerdBodyPlan,
  MAX_UNIQUE_CELLS,
  mixHerdSeedU32,
} from './layout.ts';

export interface HerdSpeciesSyncState {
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

export interface HerdEcoCellCache {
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
