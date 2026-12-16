import type { RingKey, TileData } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  DRY_WATER_SEQ,
  WATER_CACHE_MIN_SLOTS,
  WATER_COVERED_MAX,
  WATER_MAX_TILE_LEVEL,
  type WaterTileTaker,
} from './types.ts';

interface WaterTileTrackerHost {
  getWaterTakers(): readonly WaterTileTaker[];
  getActiveKey(): RingKey | null;
}

interface WaterTileTracker {
  clear(): void;
  handleTile(tile: TileData): void;
}

/** Tracks quadtree water-tile coverage & GPU slot residency to prune covered coarse ancestors. */
export function createWaterTileTracker(host: WaterTileTrackerHost): WaterTileTracker {
  const waterCovered = new Map<string, number>();
  const waterResident = new Set<string>();
  let wetUploadSeq = 0;

  const waterKeyStr = (level: number, ts: number, tu: number): string => `${level}:${ts}:${tu}`;

  const isWaterCoveredFresh = (kStr: string): boolean => {
    const seq = waterCovered.get(kStr);
    if (seq === undefined) return false;
    if (seq === DRY_WATER_SEQ) return true;
    return wetUploadSeq - seq < WATER_CACHE_MIN_SLOTS;
  };

  const markWaterCovered = (kStr: string, seq: number): void => {
    waterCovered.delete(kStr);
    waterCovered.set(kStr, seq);
    while (waterCovered.size > WATER_COVERED_MAX) {
      const oldest = waterCovered.keys().next().value;
      if (oldest === undefined) break;
      waterCovered.delete(oldest);
      waterResident.delete(oldest);
    }
  };

  const markWaterResident = (kStr: string): void => {
    waterResident.delete(kStr);
    waterResident.add(kStr);
    while (waterResident.size > WATER_COVERED_MAX) {
      const oldest = waterResident.values().next().value;
      if (oldest === undefined) break;
      waterResident.delete(oldest);
    }
  };

  const coveredChildrenMinSeq = (level: number, ts: number, tu: number): number | null => {
    if (level <= 0) return null;
    const cl = level - 1;
    const cs = ts * 2;
    const cu = tu * 2;
    let minWetSeq = Number.POSITIVE_INFINITY;
    const keys = [
      waterKeyStr(cl, cs, cu),
      waterKeyStr(cl, cs + 1, cu),
      waterKeyStr(cl, cs, cu + 1),
      waterKeyStr(cl, cs + 1, cu + 1),
    ];
    for (const ck of keys) {
      if (!isWaterCoveredFresh(ck)) return null;
      const seq = waterCovered.get(ck) as number;
      if (seq !== DRY_WATER_SEQ && seq < minWetSeq) minWetSeq = seq;
    }
    return Number.isFinite(minWetSeq) ? minWetSeq : DRY_WATER_SEQ;
  };

  const hasAllChildrenCovered = (level: number, ts: number, tu: number): boolean =>
    coveredChildrenMinSeq(level, ts, tu) !== null;

  const pruneCoveredWaterAncestors = (level: number, ts: number, tu: number): void => {
    let curLevel = level;
    let curTs = ts;
    let curTu = tu;
    while (curLevel < WATER_MAX_TILE_LEVEL) {
      const pLevel = curLevel + 1;
      const pTs = Math.floor(curTs / 2);
      const pTu = Math.floor(curTu / 2);
      const parentSeq = coveredChildrenMinSeq(pLevel, pTs, pTu);
      if (parentSeq === null) break;
      const pKey = waterKeyStr(pLevel, pTs, pTu);
      markWaterCovered(pKey, parentSeq);
      if (waterResident.delete(pKey)) {
        const parentTileKey = { level: pLevel, ts: pTs, tu: pTu };
        for (const wt of host.getWaterTakers()) {
          try {
            wt.removeTile?.(parentTileKey);
          } catch (err) {
            obs.error(err, { kind: 'render.water.remove' });
          }
        }
      }
      curLevel = pLevel;
      curTs = pTs;
      curTu = pTu;
    }
  };

  return {
    clear(): void {
      waterCovered.clear();
      waterResident.clear();
      wetUploadSeq = 0;
    },
    handleTile(tile: TileData): void {
      const takers = host.getWaterTakers();
      const activeKey = host.getActiveKey();
      if (
        takers.length === 0 ||
        tile.key.level < 0 ||
        tile.key.level > WATER_MAX_TILE_LEVEL ||
        (activeKey !== null && tile.ringKey !== activeKey)
      ) {
        return;
      }
      const { level: tl, ts, tu } = tile.key;
      const kStr = waterKeyStr(tl, ts, tu);
      if (!tile.waterSurface) {
        markWaterCovered(kStr, DRY_WATER_SEQ);
        pruneCoveredWaterAncestors(tl, ts, tu);
      } else if (!hasAllChildrenCovered(tl, ts, tu)) {
        let anyUploaded = false;
        for (const wt of takers) {
          try {
            if (wt.upsertTile(tile)) anyUploaded = true;
          } catch (err) {
            obs.error(err, { kind: 'render.water.upsert' });
          }
        }
        if (anyUploaded) {
          wetUploadSeq++;
          markWaterCovered(kStr, wetUploadSeq);
          markWaterResident(kStr);
          pruneCoveredWaterAncestors(tl, ts, tu);
        }
      }
    },
  };
}
