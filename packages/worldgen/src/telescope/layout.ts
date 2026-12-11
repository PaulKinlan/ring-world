// Where a telescope patch sits (design 54). Patches snap to the terrain tile grid: the
// texels of a patch are terrain tile samples, so what the telescope shows is the ground
// you find when you get there, and a small change of aim gives the same patch again.
import { floorMod, type RingPos, TILE_BASE_M, TILE_LEVELS } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { TELESCOPE_PATCH_SIZE, type TelescopeLayout, type TelescopePlace } from './types.ts';

const HALF = TELESCOPE_PATCH_SIZE / 2;
/** Texel spacing never passes 2^30 m: far beyond any ring's width. */
const MAX_LEVEL = 30;

/** 2 to the power `level`, exactly, without `**` (not the same on every engine). */
export function telescopeStepM(level: number): number {
  let step = 1;
  for (let i = 0; i < level; i++) step *= 2;
  return step;
}

function assertCtx(ctx: RingContext, caller: string): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(ctx.tilesAround0) ||
    !(ctx.tilesAround0 >= 2) ||
    !Number.isFinite(ctx.halfWidthM) ||
    !(ctx.halfWidthM > 0)
  ) {
    throw new RangeError(`${caller}: invalid RingContext`);
  }
}

function assertPlace(p: TelescopePlace, caller: string): void {
  if (
    !p ||
    typeof p !== 'object' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u)
  ) {
    throw new RangeError(`${caller}: the place must have finite ts0, s and u`);
  }
}

/** A distance round the ring in metres as a normalised place. */
function placeAt(ctx: RingContext, sAbsM: number, u: number): TelescopePlace {
  const circM = ctx.tilesAround0 * TILE_BASE_M;
  const wrapped = floorMod(sAbsM, circM);
  let ts0 = Math.floor(wrapped / TILE_BASE_M);
  if (ts0 >= ctx.tilesAround0) ts0 = 0;
  const s = wrapped - ts0 * TILE_BASE_M;
  return { ts0, s: s === 0 ? 0 : s, u: u === 0 ? 0 : u };
}

/**
 * The patch that shows the square `widthM` wide centred on `centre`. The step is the
 * smallest power of two that puts the square inside a block of 2 by 2 terrain tiles
 * (64 texels each way), so the square is 32 to 64 texels wide inside 128. On a world too
 * short to hold that (a patch never spans more than half the way round) the step stops
 * growing and `covered` is false.
 */
export function telescopePatchLayout(
  ctx: RingContext,
  centre: TelescopePlace,
  widthM: number,
): TelescopeLayout {
  assertCtx(ctx, 'telescopePatchLayout');
  assertPlace(centre, 'telescopePatchLayout');
  if (!Number.isFinite(widthM) || !(widthM > 0)) {
    throw new RangeError(`telescopePatchLayout: widthM (${widthM}) must be finite and > 0`);
  }
  const tiles = ctx.tilesAround0;
  let level = 0;
  while (level < MAX_LEVEL && HALF * telescopeStepM(level) < widthM) level++;
  // Never more than half the way round, and (at tile levels) on a tile grid that closes.
  while (level > 0) {
    const step = telescopeStepM(level);
    const fitsRound = 2 * step <= tiles / 2;
    const closes = level >= TILE_LEVELS || tiles % step === 0;
    if (fitsRound && closes) break;
    level--;
  }
  const stepM = telescopeStepM(level);
  const blockM = HALF * stepM;
  const sAbs = floorMod(centre.ts0 * TILE_BASE_M + centre.s, tiles * TILE_BASE_M);
  const blockS = Math.round(sAbs / blockM);
  const blockU = Math.round(centre.u / blockM);
  const widthOut = TELESCOPE_PATCH_SIZE * stepM;
  return {
    tilesAround0: tiles,
    level,
    stepM,
    widthM: widthOut,
    origin: placeAt(ctx, (blockS - 1) * blockM, (blockU - 1) * blockM),
    centre: placeAt(ctx, blockS * blockM, blockU * blockM),
    blockS,
    blockU: blockU === 0 ? 0 : blockU,
    covered: widthM <= blockM,
  };
}

/** The ring position of texel (i, j) of a patch or layout, on the datum (`h` 0). */
export function telescopeTexelPos(
  patch: Pick<TelescopeLayout, 'origin' | 'stepM' | 'tilesAround0'>,
  i: number,
  j: number,
): RingPos {
  const o = patch.origin;
  const along = o.s + i * patch.stepM;
  const carry = Math.floor(along / TILE_BASE_M);
  const s = along - carry * TILE_BASE_M;
  return {
    ts0: floorMod(o.ts0 + carry, patch.tilesAround0),
    s: s === 0 ? 0 : s,
    u: o.u + j * patch.stepM,
    h: 0,
  };
}

/**
 * The index into a patch's arrays of the texel that holds `pos` (the texel whose corner is
 * at or just below it), or -1 when the patch does not reach it.
 */
export function telescopeIndexAt(
  patch: Pick<TelescopeLayout, 'origin' | 'stepM' | 'tilesAround0'>,
  pos: TelescopePlace,
): number {
  if (!patch || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return -1;
  const o = patch.origin;
  const dS = floorMod(
    (pos.ts0 - o.ts0) * TILE_BASE_M + (pos.s - o.s),
    patch.tilesAround0 * TILE_BASE_M,
  );
  const i = Math.floor(dS / patch.stepM);
  const j = Math.floor((pos.u - o.u) / patch.stepM);
  if (!(i >= 0 && i < TELESCOPE_PATCH_SIZE && j >= 0 && j < TELESCOPE_PATCH_SIZE)) return -1;
  return j * TELESCOPE_PATCH_SIZE + i;
}
