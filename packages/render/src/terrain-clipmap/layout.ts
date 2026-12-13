// Toroidal 4-level terrain material clipmap planner (#5376, #5374, Prototype #1 T6).
// Maintains per-level 64x64 toroidal block ownership so stationary frames execute 0 work
// and fast flight / teleports amortize smoothly across frames within a strict block budget.

export type ClipmapTier = 'low' | 'high';

export const CLIPMAP_LEVEL_COUNT = 4;
export const CLIPMAP_TEXEL_METRES = [0.125, 0.5, 2.0, 8.0] as const;
export const CLIPMAP_BLOCK_TEXELS = 64;
export const CLIPMAP_HIGH_SIZE = 1024;
export const CLIPMAP_LOW_SIZE = 512;
export const DEFAULT_MAX_BLOCKS_PER_FRAME = 8;
export const MAX_CLIPMAP_BATCH_BLOCKS = 16;
export const CLIPMAP_FADE_START = 0.8;
export const CLIPMAP_FADE_END = 0.95;

export interface ClipmapDirtyBlock {
  readonly level: number;
  readonly blockX: number;
  readonly blockY: number;
  readonly dstX: number;
  readonly dstY: number;
  readonly worldOriginS: number;
  readonly worldOriginU: number;
  readonly texelM: number;
}

export interface ClipmapLevelInfo {
  readonly level: number;
  readonly texelM: number;
  readonly spanM: number;
  readonly invSpanM: number;
  readonly halfExtentM: number;
  readonly centerS: number;
  readonly centerU: number;
  readonly minBlockX: number;
  readonly minBlockY: number;
  readonly residentBlocks: number;
  readonly totalBlocks: number;
}

export interface ClipmapLevelSlots {
  readonly level: number;
  readonly size: number;
  readonly blocksPerSide: number;
  readonly texelM: number;
  readonly blockWorldM: number;
  readonly spanM: number;
  readonly valid: Uint8Array;
  readonly bakedX: Int32Array;
  readonly bakedY: Int32Array;
  minBlockX: number;
  minBlockY: number;
  hasWindow: boolean;
  residentCount: number;
}

export interface ClipmapPlannerState {
  tier: ClipmapTier;
  size: number;
  blocksPerSide: number;
  circumferenceM: number;
  readonly levels: ClipmapLevelSlots[];
  pendingDirtyCount: number;
}

export interface ClipmapUpdatePlan {
  readonly dirtyBlocks: readonly ClipmapDirtyBlock[];
  readonly pendingDirtyCount: number;
  readonly stationary: boolean;
  readonly levels: readonly ClipmapLevelInfo[];
}

export interface ClipmapLevelSelection {
  readonly level: number;
  readonly blendLevel: number;
  readonly blendT: number;
  readonly normDist: number;
}

const EMPTY_BLOCKS: readonly ClipmapDirtyBlock[] = [];

/** Returns per-level texture extent (`1024` High, `512` Low). */
export function clipmapSizeForTier(tier: ClipmapTier): number {
  return tier === 'high' ? CLIPMAP_HIGH_SIZE : CLIPMAP_LOW_SIZE;
}

/** Wraps an integer coordinate cleanly into `[0, period)` for toroidal addressing. */
export function wrapToroidalIndex(coord: number, period: number): number {
  const r = coord % period;
  return r < 0 ? r + period : r;
}

/** Allocates empty/unbaked toroidal block-ownership tables for all 4 clipmap levels. */
export function createClipmapPlannerState(
  tier: ClipmapTier = 'high',
  circumferenceM = 0,
): ClipmapPlannerState {
  const size = clipmapSizeForTier(tier);
  const blocksPerSide = size / CLIPMAP_BLOCK_TEXELS;
  const levels: ClipmapLevelSlots[] = [];
  for (let level = 0; level < CLIPMAP_LEVEL_COUNT; level++) {
    const texelM = CLIPMAP_TEXEL_METRES[level] ?? 8.0;
    const blockWorldM = CLIPMAP_BLOCK_TEXELS * texelM;
    const slotCount = blocksPerSide * blocksPerSide;
    levels.push({
      level,
      size,
      blocksPerSide,
      texelM,
      blockWorldM,
      spanM: size * texelM,
      valid: new Uint8Array(slotCount),
      bakedX: new Int32Array(slotCount),
      bakedY: new Int32Array(slotCount),
      minBlockX: 0,
      minBlockY: 0,
      hasWindow: false,
      residentCount: 0,
    });
  }
  return {
    tier,
    size,
    blocksPerSide,
    circumferenceM: Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 0,
    levels,
    pendingDirtyCount: levels.reduce((acc, l) => acc + l.valid.length, 0),
  };
}

/** Resets all block ownership slots (optionally switching tier) so blocks re-bake lazily. */
export function resetClipmapPlannerState(
  state: ClipmapPlannerState,
  tier: ClipmapTier = state.tier,
): void {
  const size = clipmapSizeForTier(tier);
  if (size !== state.size) {
    const fresh = createClipmapPlannerState(tier, state.circumferenceM);
    state.tier = fresh.tier;
    state.size = fresh.size;
    state.blocksPerSide = fresh.blocksPerSide;
    state.levels.length = 0;
    state.levels.push(...fresh.levels);
    state.pendingDirtyCount = fresh.pendingDirtyCount;
    return;
  }
  let total = 0;
  for (const lvl of state.levels) {
    lvl.valid.fill(0);
    lvl.hasWindow = false;
    lvl.residentCount = 0;
    total += lvl.valid.length;
  }
  state.pendingDirtyCount = total;
}

interface BlockCandidate {
  block: ClipmapDirtyBlock;
  slotIndex: number;
  priority: number;
}

/**
 * Plans up to `maxBlocksPerFrame` dirty `64x64` toroidal blocks to bake this frame.
 * Stationary cameras with fully baked windows return `dirtyBlocks = []` (`stationary = true`)
 * with zero array allocation on the hot path.
 */
export function planClipmapUpdate(
  state: ClipmapPlannerState,
  cameraS: number,
  cameraU: number,
  maxBlocksPerFrame = DEFAULT_MAX_BLOCKS_PER_FRAME,
): ClipmapUpdatePlan {
  const safeS = Number.isFinite(cameraS) ? cameraS : 0;
  const safeU = Number.isFinite(cameraU) ? cameraU : 0;
  const budget = Math.max(1, Math.min(MAX_CLIPMAP_BATCH_BLOCKS, Math.floor(maxBlocksPerFrame)));
  const halfBlocks = state.blocksPerSide >> 1;

  // Fast stationary short-circuit when every level is clean and block origins are unchanged.
  if (state.pendingDirtyCount === 0) {
    let allUnchanged = true;
    for (let l = 0; l < state.levels.length; l++) {
      const lvl = state.levels[l];
      if (!lvl?.hasWindow) {
        allUnchanged = false;
        break;
      }
      const cBX = Math.round(safeS / lvl.blockWorldM);
      const cBU = Math.round(safeU / lvl.blockWorldM);
      if (cBX - halfBlocks !== lvl.minBlockX || cBU - halfBlocks !== lvl.minBlockY) {
        allUnchanged = false;
        break;
      }
    }
    if (allUnchanged) {
      return {
        dirtyBlocks: EMPTY_BLOCKS,
        pendingDirtyCount: 0,
        stationary: true,
        levels: summarizeClipmapLevels(state.levels),
      };
    }
  }

  const candidates: BlockCandidate[] = [];
  let totalPending = 0;

  for (let l = 0; l < state.levels.length; l++) {
    const lvl = state.levels[l];
    if (!lvl) continue;
    const n = lvl.blocksPerSide;
    const cBX = Math.round(safeS / lvl.blockWorldM);
    const cBU = Math.round(safeU / lvl.blockWorldM);
    const minBX = cBX - halfBlocks;
    const minBU = cBU - halfBlocks;
    lvl.minBlockX = minBX;
    lvl.minBlockY = minBU;
    lvl.hasWindow = true;

    let validInWindow = 0;
    for (let oy = 0; oy < n; oy++) {
      const by = minBU + oy;
      const wy = wrapToroidalIndex(by, n);
      const dy = by + 0.5 - safeU / lvl.blockWorldM;
      for (let ox = 0; ox < n; ox++) {
        const bx = minBX + ox;
        const wx = wrapToroidalIndex(bx, n);
        const slot = wy * n + wx;
        if (lvl.valid[slot] === 1 && lvl.bakedX[slot] === bx && lvl.bakedY[slot] === by) {
          validInWindow++;
          continue;
        }
        totalPending++;
        const dx = bx + 0.5 - safeS / lvl.blockWorldM;
        const dist2 = dx * dx + dy * dy;
        // Prioritize coarsest fallback levels first (L=3 -> L=0), closest blocks within each level.
        const priority = (CLIPMAP_LEVEL_COUNT - 1 - l) * 1e6 + dist2;
        candidates.push({
          slotIndex: slot,
          priority,
          block: {
            level: l,
            blockX: bx,
            blockY: by,
            dstX: wx * CLIPMAP_BLOCK_TEXELS,
            dstY: wy * CLIPMAP_BLOCK_TEXELS,
            worldOriginS: bx * lvl.blockWorldM,
            worldOriginU: by * lvl.blockWorldM,
            texelM: lvl.texelM,
          },
        });
      }
    }
    lvl.residentCount = validInWindow;
  }

  if (candidates.length === 0) {
    state.pendingDirtyCount = 0;
    return {
      dirtyBlocks: EMPTY_BLOCKS,
      pendingDirtyCount: 0,
      stationary: true,
      levels: summarizeClipmapLevels(state.levels),
    };
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const chosenCount = Math.min(budget, candidates.length);
  const dirtyBlocks: ClipmapDirtyBlock[] = [];
  for (let i = 0; i < chosenCount; i++) {
    const c = candidates[i];
    if (!c) continue;
    const lvl = state.levels[c.block.level];
    if (lvl) {
      lvl.valid[c.slotIndex] = 1;
      lvl.bakedX[c.slotIndex] = c.block.blockX;
      lvl.bakedY[c.slotIndex] = c.block.blockY;
      lvl.residentCount++;
    }
    dirtyBlocks.push(c.block);
  }
  state.pendingDirtyCount = Math.max(0, totalPending - chosenCount);

  return {
    dirtyBlocks,
    pendingDirtyCount: state.pendingDirtyCount,
    stationary: false,
    levels: summarizeClipmapLevels(state.levels),
  };
}

/** Extracts read-only per-level center/span/residence descriptors from planner slots. */
export function summarizeClipmapLevels(levels: readonly ClipmapLevelSlots[]): ClipmapLevelInfo[] {
  const out: ClipmapLevelInfo[] = [];
  for (const lvl of levels) {
    const halfBlocks = lvl.blocksPerSide >> 1;
    out.push({
      level: lvl.level,
      texelM: lvl.texelM,
      spanM: lvl.spanM,
      invSpanM: 1 / lvl.spanM,
      halfExtentM: halfBlocks * lvl.blockWorldM,
      centerS: (lvl.minBlockX + halfBlocks) * lvl.blockWorldM,
      centerU: (lvl.minBlockY + halfBlocks) * lvl.blockWorldM,
      minBlockX: lvl.minBlockX,
      minBlockY: lvl.minBlockY,
      residentBlocks: lvl.residentCount,
      totalBlocks: lvl.valid.length,
    });
  }
  return out;
}

/** CPU reference of `sample.wgsl` level selection and smooth `[0.80, 0.95]` outer fade. */
export function selectClipmapLevelCpu(
  levels: readonly ClipmapLevelInfo[],
  worldS: number,
  worldU: number,
  fadeStart = CLIPMAP_FADE_START,
  fadeEnd = CLIPMAP_FADE_END,
): ClipmapLevelSelection {
  const last = Math.max(0, levels.length - 1);
  for (let l = 0; l <= last; l++) {
    const info = levels[l];
    if (!info || info.halfExtentM <= 0) continue;
    const dx = Math.abs(worldS - info.centerS);
    const dy = Math.abs(worldU - info.centerU);
    const normDist = Math.max(dx, dy) / info.halfExtentM;
    if (normDist < fadeEnd || l === last) {
      if (l >= last) {
        return { level: l, blendLevel: l, blendT: 0, normDist };
      }
      const tRaw = Math.max(
        0,
        Math.min(1, (normDist - fadeStart) / Math.max(1e-5, fadeEnd - fadeStart)),
      );
      const blendT = tRaw * tRaw * (3 - 2 * tRaw);
      return { level: l, blendLevel: l + 1, blendT, normDist };
    }
  }
  return { level: 0, blendLevel: 0, blendT: 0, normDist: 0 };
}

/** Computes toroidal `[0, 1)` normalized texture coordinates matching `sample.wgsl`. */
export function computeToroidalUvCpu(
  worldS: number,
  worldU: number,
  spanM: number,
): [number, number] {
  const invSpan = 1 / spanM;
  const us = worldS * invSpan;
  const uu = worldU * invSpan;
  return [us - Math.floor(us), uu - Math.floor(uu)];
}
