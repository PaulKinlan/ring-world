// Pure CPU planning, ring-origin tracking, and tile-layer UV resolution for TerrainClipmapAdapter (#5376, #4722).
import {
  floorMod,
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type TileData,
  type TileKey,
  tileEdgeM,
  wrapTs,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import type { TileLayerPool } from '../terrain/cache.ts';
import { maxTerrainLevelForCircumference } from '../terrain/select.ts';
import {
  CLIPMAP_BLOCK_TEXELS,
  CLIPMAP_FADE_END,
  CLIPMAP_FADE_START,
  CLIPMAP_LEVEL_COUNT,
  type ClipmapPlannerState,
  type ClipmapTier,
  createClipmapPlannerState,
  MAX_CLIPMAP_BATCH_BLOCKS,
  resetClipmapPlannerState,
  summarizeClipmapLevels,
  wrapToroidalIndex,
} from './layout.ts';

export const BAKE_HEADER_FLOATS = 12;
export const BAKE_BLOCK_FLOATS = 12;
export const BAKE_PARAMS_BYTES =
  (BAKE_HEADER_FLOATS + MAX_CLIPMAP_BATCH_BLOCKS * BAKE_BLOCK_FLOATS) * 4;
export const SAMPLE_INFO_FLOATS = 56;
export const SAMPLE_INFO_BYTES = SAMPLE_INFO_FLOATS * 4;

const LEVEL_TARGET_TILE = [0, 0, 1, 3] as const;
const QUANTUM_M = 8192;
const QUANTUM_TILES_L0 = QUANTUM_M / TILE_BASE_M; // 128
const REBASE_LIMIT_M = 16384;

interface CandidateBlock {
  level: number;
  slotIndex: number;
  bx: number;
  by: number;
  dstX: number;
  dstY: number;
  worldOriginS: number;
  worldOriginU: number;
  texelM: number;
  priority: number;
}

export class TerrainClipmapPlanner {
  readonly state: ClipmapPlannerState;
  readonly bakedResLevel: Uint8Array[];
  readonly validMasksU32 = new Uint32Array(32);
  readonly bakeBuf = new ArrayBuffer(BAKE_PARAMS_BYTES);
  readonly bakeF32 = new Float32Array(this.bakeBuf);
  readonly bakeU32 = new Uint32Array(this.bakeBuf);
  readonly infoBuf = new ArrayBuffer(SAMPLE_INFO_BYTES);
  readonly infoF32 = new Float32Array(this.infoBuf);
  readonly infoU32 = new Uint32Array(this.infoBuf);
  readonly #probeKey: TileKey = { level: 0, ts: 0, tu: 0 };
  readonly #candidates: CandidateBlock[] = [];

  #ring: RingSpec | null = null;
  #clipOriginTs0 = 0;
  #clipOriginU = 0;
  #hasOrigin = false;
  #windowSettled = false;

  constructor(quality: Quality = 'low') {
    const tier: ClipmapTier = quality === 'high' ? 'high' : 'low';
    this.state = createClipmapPlannerState(tier, 0);
    this.bakedResLevel = this.state.levels.map((l) => new Uint8Array(l.valid.length).fill(255));
  }

  get tier(): ClipmapTier {
    return this.state.tier;
  }

  get size(): number {
    return this.state.size;
  }

  get pendingDirtyCount(): number {
    return this.state.pendingDirtyCount;
  }

  get settled(): boolean {
    return this.#windowSettled;
  }

  reset(tier: ClipmapTier = this.state.tier): void {
    resetClipmapPlannerState(this.state, tier);
    this.#windowSettled = false;
    for (let l = 0; l < this.state.levels.length; l++) {
      const len = this.state.levels[l]?.valid.length ?? 0;
      const existing = this.bakedResLevel[l];
      if (!existing || existing.length !== len) {
        this.bakedResLevel[l] = new Uint8Array(len).fill(255);
      } else {
        existing.fill(255);
      }
    }
    this.validMasksU32.fill(0);
  }

  clearOrigin(): void {
    this.#hasOrigin = false;
    this.#ring = null;
  }

  /** Invalidates clipmap slots when finer tiles stream into GpuTileCache. */
  invalidateForTile(data: TileData): void {
    const lvl = data.key.level;
    if (!this.#hasOrigin || !this.#ring) return;
    this.#windowSettled = false;
    const C = this.#ring.circumferenceM;
    const edgeM = tileEdgeM(lvl);
    const scale0 = 1 << lvl;
    const tileTs0 = data.key.ts * scale0;
    const centerTs0 = lvl === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
    const centerS = lvl === 0 ? TILE_BASE_M * 0.5 : 0;
    const dsCenter = deltaAlong(this.#clipOriginTs0, 0, centerTs0, centerS, C);
    const tileMinS = dsCenter - edgeM * 0.5;
    const tileMaxS = dsCenter + edgeM * 0.5;
    const tileMinU = data.key.tu * edgeM - this.#clipOriginU;
    const tileMaxU = tileMinU + edgeM;

    for (let l = 0; l < CLIPMAP_LEVEL_COUNT; l++) {
      if (lvl < (LEVEL_TARGET_TILE[l] ?? 3)) continue;
      const slotLvl = this.state.levels[l];
      const resArr = this.bakedResLevel[l];
      if (!slotLvl?.hasWindow || !resArr) continue;
      const bM = slotLvl.blockWorldM;
      const n = slotLvl.blocksPerSide;
      const bx0 = Math.max(slotLvl.minBlockX, Math.floor(tileMinS / bM));
      const bx1 = Math.min(slotLvl.minBlockX + n - 1, Math.floor((tileMaxS - 1e-4) / bM));
      const by0 = Math.max(slotLvl.minBlockY, Math.floor(tileMinU / bM));
      const by1 = Math.min(slotLvl.minBlockY + n - 1, Math.floor((tileMaxU - 1e-4) / bM));
      for (let by = by0; by <= by1; by++) {
        const wy = wrapToroidalIndex(by, n);
        for (let bx = bx0; bx <= bx1; bx++) {
          const wx = wrapToroidalIndex(bx, n);
          const idx = wy * n + wx;
          if (
            slotLvl.valid[idx] === 1 &&
            slotLvl.bakedX[idx] === bx &&
            slotLvl.bakedY[idx] === by &&
            (resArr[idx] ?? 255) > lvl
          ) {
            slotLvl.valid[idx] = 0;
            resArr[idx] = 255;
            slotLvl.residentCount = Math.max(0, slotLvl.residentCount - 1);
            this.state.pendingDirtyCount++;
            this.#windowSettled = false;
          }
        }
      }
    }
  }

  syncOrigin(ring: RingSpec, cam: Readonly<RingPos>): { camClipS: number; camClipU: number } {
    const C = ring.circumferenceM;
    const tilesL0 = C / TILE_BASE_M;
    if (!this.#hasOrigin || this.#ring !== ring) {
      this.#ring = ring;
      this.state.circumferenceM = C;
      this.#clipOriginTs0 =
        tilesL0 >= QUANTUM_TILES_L0
          ? wrapTs(Math.floor(cam.ts0 / QUANTUM_TILES_L0) * QUANTUM_TILES_L0, 0, C)
          : 0;
      this.#clipOriginU = Math.floor(cam.u / QUANTUM_M) * QUANTUM_M;
      this.#hasOrigin = true;
      this.reset();
    }

    let camClipS = deltaAlong(this.#clipOriginTs0, 0, cam.ts0, cam.s, C);
    let camClipU = cam.u - this.#clipOriginU;

    if (Math.abs(camClipS) > REBASE_LIMIT_M && tilesL0 >= QUANTUM_TILES_L0) {
      const k8 = Math.round(camClipS / QUANTUM_M);
      this.#clipOriginTs0 = wrapTs(this.#clipOriginTs0 + k8 * QUANTUM_TILES_L0, 0, C);
      if (Math.abs(C % QUANTUM_M) < 1e-3) {
        const shiftM = k8 * QUANTUM_M;
        for (const lvl of this.state.levels) {
          const dBlocks = Math.round(shiftM / lvl.blockWorldM);
          lvl.minBlockX -= dBlocks;
          for (let i = 0; i < lvl.bakedX.length; i++) {
            if (lvl.valid[i] === 1) lvl.bakedX[i] = (lvl.bakedX[i] ?? 0) - dBlocks;
          }
        }
      } else {
        this.reset();
      }
      camClipS = deltaAlong(this.#clipOriginTs0, 0, cam.ts0, cam.s, C);
    }

    if (Math.abs(camClipU) > REBASE_LIMIT_M) {
      const k8U = Math.round(camClipU / QUANTUM_M);
      const shiftU = k8U * QUANTUM_M;
      this.#clipOriginU += shiftU;
      for (const lvl of this.state.levels) {
        const dBlocks = Math.round(shiftU / lvl.blockWorldM);
        lvl.minBlockY -= dBlocks;
        for (let i = 0; i < lvl.bakedY.length; i++) {
          if (lvl.valid[i] === 1) lvl.bakedY[i] = (lvl.bakedY[i] ?? 0) - dBlocks;
        }
      }
      camClipU = cam.u - this.#clipOriginU;
    }

    return { camClipS, camClipU };
  }

  planAndPackBlocks(
    pool: TileLayerPool,
    ring: RingSpec,
    ringKey: string,
    camS: number,
    camU: number,
    fwdS: number,
    fwdU: number,
    maxBlocks: number,
    paramsData: Float32Array,
    surfacesEnabled: boolean,
    suppressFlatWater: boolean,
  ): number {
    const C = ring.circumferenceM;
    const halfW = ring.widthM * 0.5;
    const rootLevel = maxTerrainLevelForCircumference(C);
    const tilesL0 = C / TILE_BASE_M;
    const halfBlocks = this.state.blocksPerSide >> 1;
    if (this.#windowSettled) {
      let unchanged = true;
      for (let l = 0; l < this.state.levels.length; l++) {
        const lvl = this.state.levels[l];
        if (!lvl?.hasWindow) {
          unchanged = false;
          break;
        }
        const cBX = Math.round(camS / lvl.blockWorldM);
        const cBU = Math.round(camU / lvl.blockWorldM);
        if (cBX - halfBlocks !== lvl.minBlockX || cBU - halfBlocks !== lvl.minBlockY) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return 0;
      this.#windowSettled = false;
    }

    const candidates = this.#candidates;
    candidates.length = 0;
    this.validMasksU32.fill(0);
    let totalPending = 0;

    for (let l = 0; l < this.state.levels.length; l++) {
      const lvl = this.state.levels[l];
      if (!lvl) continue;
      const n = lvl.blocksPerSide;
      const cBX = Math.round(camS / lvl.blockWorldM);
      const cBU = Math.round(camU / lvl.blockWorldM);
      const minBX = cBX - halfBlocks;
      const minBU = cBU - halfBlocks;
      lvl.minBlockX = minBX;
      lvl.minBlockY = minBU;
      lvl.hasWindow = true;
      const maskBase = l * 8;
      let validCount = 0;

      for (let oy = 0; oy < n; oy++) {
        const by = minBU + oy;
        const wy = wrapToroidalIndex(by, n);
        const worldOriginU = by * lvl.blockWorldM;
        const absOriginU = this.#clipOriginU + worldOriginU;
        if (absOriginU + lvl.blockWorldM <= -halfW || absOriginU >= halfW) continue;
        const dy = by + 0.5 - camU / lvl.blockWorldM;
        for (let ox = 0; ox < n; ox++) {
          const bx = minBX + ox;
          const wx = wrapToroidalIndex(bx, n);
          const slot = wy * n + wx;
          if (lvl.valid[slot] === 1 && lvl.bakedX[slot] === bx && lvl.bakedY[slot] === by) {
            validCount++;
            const mi = maskBase + (slot >>> 5);
            this.validMasksU32[mi] = (this.validMasksU32[mi] ?? 0) | ((1 << (slot & 31)) >>> 0);
            continue;
          }
          totalPending++;
          const dx = bx + 0.5 - camS / lvl.blockWorldM;
          const distBlocks = Math.hypot(dx, dy);
          const normDistSq = (dx * dx + dy * dy) / Math.max(1, halfBlocks * halfBlocks);
          const fwdCos = distBlocks > 0.5 ? (dx * fwdS + dy * fwdU) / distBlocks : 1.0;
          const frustumPenalty = fwdCos < -0.15 ? 24.0 : Math.max(0, 0.5 - fwdCos) * 4.0;
          const priority = normDistSq + frustumPenalty + (CLIPMAP_LEVEL_COUNT - 1 - l) * 0.04;
          candidates.push({
            level: l,
            slotIndex: slot,
            bx,
            by,
            dstX: wx * CLIPMAP_BLOCK_TEXELS,
            dstY: wy * CLIPMAP_BLOCK_TEXELS,
            worldOriginS: bx * lvl.blockWorldM,
            worldOriginU,
            texelM: lvl.texelM,
            priority,
          });
        }
      }
      lvl.residentCount = validCount;
    }

    if (candidates.length === 0) {
      this.state.pendingDirtyCount = 0;
      this.#windowSettled = true;
      return 0;
    }

    candidates.sort((a, b) => a.priority - b.priority);
    const f32 = this.bakeF32;
    const u32 = this.bakeU32;
    f32[0] = paramsData[3] ?? 0;
    f32[1] = suppressFlatWater ? 1 : 0;
    f32[2] = 0;
    f32[3] = surfacesEnabled ? 1 : 0;
    for (let k = 4; k <= 7; k++) f32[k] = paramsData[k] ?? 0;
    for (let k = 8; k <= 11; k++) f32[k] = paramsData[k + 4] ?? 0;

    let packedCount = 0;
    const probe = this.#probeKey;
    for (let i = 0; i < candidates.length && packedCount < maxBlocks; i++) {
      const c = candidates[i];
      if (!c) continue;
      const lvlSlots = this.state.levels[c.level];
      const resArr = this.bakedResLevel[c.level];
      if (!lvlSlots || !resArr) continue;

      const blockM = lvlSlots.blockWorldM;
      const centerS = c.worldOriginS + blockM * 0.5;
      const centerU = this.#clipOriginU + c.worldOriginU + blockM * 0.5;
      const lookupU = Math.max(-halfW + 0.01, Math.min(halfW - 0.01, centerU));
      const carry = Math.floor(centerS / TILE_BASE_M);
      const centerTs0 = floorMod(this.#clipOriginTs0 + carry, tilesL0);
      const centerSInTile = centerS - carry * TILE_BASE_M;

      let chosenSlot: { layer: number; level: number; ts: number; tu: number } | null = null;
      const targetTileLevel = LEVEL_TARGET_TILE[c.level] ?? 3;
      const startTileLevel = Math.min(rootLevel, targetTileLevel);
      const maxTileLevel = Math.min(rootLevel, Math.max(3, targetTileLevel + 2));
      for (let tl = startTileLevel; tl <= maxTileLevel; tl++) {
        const scale0 = 1 << tl;
        const edge = tileEdgeM(tl);
        probe.level = tl;
        probe.ts = wrapTs(Math.floor(centerTs0 / scale0), tl, C);
        probe.tu = Math.floor(lookupU / edge);
        const found = pool.get(probe, ringKey);
        if (found) {
          chosenSlot = found;
          break;
        }
      }
      if (!chosenSlot) continue;

      const resEdge = tileEdgeM(chosenSlot.level);
      const resScale0 = 1 << chosenSlot.level;
      const resTileTs0 = chosenSlot.ts * resScale0;
      const resCenterTs0 = chosenSlot.level === 0 ? resTileTs0 : resTileTs0 + (resScale0 >> 1);
      const resCenterS = chosenSlot.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCenters = deltaAlong(resCenterTs0, resCenterS, centerTs0, centerSInTile, C);
      const duCenters = centerU - (chosenSlot.tu + 0.5) * resEdge;
      const blockUvSpan = blockM / resEdge;

      const o = BAKE_HEADER_FLOATS + packedCount * BAKE_BLOCK_FLOATS;
      f32[o] = 0.5 + dsCenters / resEdge - 0.5 * blockUvSpan;
      f32[o + 1] = 0.5 + duCenters / resEdge - 0.5 * blockUvSpan;
      f32[o + 2] = blockUvSpan;
      const blockDistM = Math.hypot(
        c.worldOriginS + blockM * 0.5 - camS,
        c.worldOriginU + blockM * 0.5 - camU,
      );
      f32[o + 3] = Math.max(c.texelM * 24, blockDistM);
      u32[o + 4] = c.dstX >>> 0;
      u32[o + 5] = c.dstY >>> 0;
      u32[o + 6] = c.level >>> 0;
      u32[o + 7] = chosenSlot.layer >>> 0;
      f32[o + 8] = floorMod(resTileTs0, 64) * TILE_BASE_M;
      f32[o + 9] = floorMod(chosenSlot.tu * resScale0, 64) * TILE_BASE_M;
      f32[o + 10] = c.texelM;
      f32[o + 11] = resEdge;

      lvlSlots.valid[c.slotIndex] = 1;
      lvlSlots.bakedX[c.slotIndex] = c.bx;
      lvlSlots.bakedY[c.slotIndex] = c.by;
      lvlSlots.residentCount++;
      resArr[c.slotIndex] = chosenSlot.level;
      const mi = c.level * 8 + (c.slotIndex >>> 5);
      this.validMasksU32[mi] = (this.validMasksU32[mi] ?? 0) | ((1 << (c.slotIndex & 31)) >>> 0);
      packedCount++;
    }

    f32[2] = packedCount;
    this.state.pendingDirtyCount = Math.max(0, totalPending - packedCount);
    if (packedCount === 0) this.#windowSettled = true;
    return packedCount;
  }

  packSampleInfo(camClipS: number, camClipU: number): void {
    const lvls = summarizeClipmapLevels(this.state.levels);
    const f32 = this.infoF32;
    const u32 = this.infoU32;
    for (let l = 0; l < CLIPMAP_LEVEL_COUNT; l++) {
      const info = lvls[l];
      const base = l * 4;
      if (info) {
        f32[base] = info.centerS;
        f32[base + 1] = info.centerU;
        f32[base + 2] = info.invSpanM;
        f32[base + 3] = info.halfExtentM;
      }
    }
    const maxRadius = (lvls[CLIPMAP_LEVEL_COUNT - 1]?.halfExtentM ?? 4096) * 0.96;
    f32[16] = CLIPMAP_FADE_START;
    f32[17] = CLIPMAP_FADE_END;
    f32[18] = CLIPMAP_LEVEL_COUNT;
    f32[19] = maxRadius;
    f32[20] = camClipS;
    f32[21] = camClipU;
    f32[22] = this.state.blocksPerSide;
    f32[23] = 1;
    u32.set(this.validMasksU32, 24);
  }
}
