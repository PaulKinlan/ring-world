// Deterministic Starship Landing-Pad Discovery & Lock-On (`packages/sim/src/starship-nav/pads.ts`).
// Mirrors `StarshipDocksPass` (`packages/render/src/starship-docks/placement.ts`) sector grid,
// PRNG salts, dry-land elevation (`h > 1.2 m`), cardinal slope/relief filter, and O'Neill Option B
// odd/even glass window-strip exclusion (`packages/render/src/sky/oneill.ts`). Wrap-safe across
// `s = 0 / C` and Great Ringworld (`9.42e11 m`) with zero per-tick allocations in `*Into` APIs.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { heightAt, type RingContext, ringContext } from '@arcward/worldgen';
import {
  copyStarshipLandingPadInto,
  createEmptyStarshipLandingPad,
  STARSHIP_PAD_APPROACH_RANGE_M,
  STARSHIP_PAD_CELL_M,
  STARSHIP_PAD_MAX_RELIEF_RATIO,
  STARSHIP_PAD_MIN_GROUND_H_M,
  STARSHIP_PAD_MIN_PERIMETER_H_M,
  type StarshipLandingPad,
  type StarshipPadGroundSampler,
} from './types.ts';

const MAX_WINDOW_BAND_PAIRS = 12;
const THEME_COUNT = 4;

// WeakMap cache avoids allocating a RingContext per tick when callers use the default worldgen sampler.
const worldgenCtxCache = new WeakMap<RingSpec, RingContext>();

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function sanitizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

/** Deterministic integer avalanche matching `hashDockU32` in `StarshipDocksPass`. */
export function hashStarshipPadU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb_352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846c_a68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/** Hashes ring seed (bigint or number) into a 32-bit unsigned seed matching `dockRingSeedToU32`. */
export function starshipPadSeedToU32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffff_ffffn) >>> 0;
    return hashStarshipPadU32(lo ^ Math.imul(hi, 0x9e37_79b1));
  }
  const n = typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashStarshipPadU32(n >>> 0);
}

/** Deterministic `(cellS, cellU, salt)` hash matching `hashDockCell` in `StarshipDocksPass`. */
export function hashStarshipPadCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e37_79b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85eb_ca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2_ae3d) >>> 0;
  return hashStarshipPadU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

/** Maps a 32-bit hash uniformly to `[0, 1)` matching `hashDockToUnit`. */
export function hashStarshipPadToUnit(h: number): number {
  return (h & 0x00ff_ffff) * (1 / 16_777_216);
}

/**
 * Resolves O'Neill Option B alternating `(land + window)` strip pair count matching
 * `packages/render/src/sky/oneill.ts` (`bands = 6` => `3` pairs, odd `bands = 3` => `3` pairs,
 * open rings or Option A `bands <= 1` => `0`).
 */
export function resolvePadBandPairs(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const n = Math.floor(raw);
  if (n < 2) return 0;
  const pairs = n % 2 === 0 ? n / 2 : n;
  return Math.min(MAX_WINDOW_BAND_PAIRS, Math.max(1, pairs));
}

/**
 * Returns true when normalised circumference fraction `sNorm` falls inside an O'Neill Option B
 * transparent glass window strip (`phase >= 0.5`, matching `isOneillWindowStrip`).
 */
export function isPadOneillWindowStrip(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
  sNorm: number,
): boolean {
  const pairs = resolvePadBandPairs(ring);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const phase = floorMod(f * pairs, 1);
  return phase >= 0.5;
}

/** Default signed terrain elevation sampler backed by cached `@arcward/worldgen` `heightAt`. */
export function defaultStarshipPadGroundSampler(
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
): number {
  try {
    let ctx = worldgenCtxCache.get(ring);
    if (!ctx) {
      ctx = ringContext(ring);
      worldgenCtxCache.set(ring, ctx);
    }
    const h = heightAt(ctx, ts0, sOffsetM, uM);
    return Number.isFinite(h) ? h : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

function sampleOffsetGround(
  ring: RingSpec,
  baseTs0: number,
  baseS: number,
  offsetSM: number,
  uM: number,
  tilesAround: number,
  sampler: StarshipPadGroundSampler,
): number {
  const sTotal = baseS + offsetSM;
  let carry = Math.floor(sTotal / TILE_BASE_M);
  let s = sTotal - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  const ts0 = floorMod(baseTs0 + carry, tilesAround);
  try {
    return sampler(ring, ts0, s === 0 ? 0 : s, uM);
  } catch {
    return Number.NaN;
  }
}

// Reusable scratch RingPos for zero-allocation cell evaluation.
const scratchPadPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Evaluates a single deterministic sector cell `(cellS, cellU)` and writes the validated pad
 * into `outPad` if a clear dry-land starship landing pad exists there. Zero heap allocations.
 */
export function evaluateStarshipPadCellInto(
  ring: RingSpec,
  cellS: number,
  cellU: number,
  seedU32: number,
  cellsAround: number,
  actualCellS: number,
  outPad: StarshipLandingPad,
  groundSampler: StarshipPadGroundSampler = defaultStarshipPadGroundSampler,
): boolean {
  outPad.valid = false;
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return false;
  if (ring.condition === 'wrecked') return false;

  const cs = floorMod(Math.trunc(cellS), cellsAround);
  const cu = Math.trunc(cellU);

  // ~48% of 760 m sectors host a starship landing pad (exact match with StarshipDocksPass).
  const spawnU = hashStarshipPadToUnit(hashStarshipPadCell(seedU32, cs, cu, 23));
  if (spawnU >= 0.48) return false;

  const jx = hashStarshipPadToUnit(hashStarshipPadCell(seedU32, cs, cu, 41));
  const jy = hashStarshipPadToUnit(hashStarshipPadCell(seedU32, cs, cu, 59));
  const halfSafeW = W * 0.44;
  const centerU = (cu + 0.15 + jy * 0.7) * STARSHIP_PAD_CELL_M;
  if (Math.abs(centerU) > halfSafeW) return false;

  const centerS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
  const radiusM = 14.0 + hashStarshipPadToUnit(hashStarshipPadCell(seedU32, cs, cu, 79)) * 4.5;
  const winMarginM = radiusM + 14.0;

  // Strictly exclude O'Neill Option B glass window strips (center + full pad footprint margin).
  if (
    isPadOneillWindowStrip(ring, centerS / C) ||
    isPadOneillWindowStrip(ring, floorMod(centerS - winMarginM, C) / C) ||
    isPadOneillWindowStrip(ring, floorMod(centerS + winMarginM, C) / C)
  ) {
    return false;
  }

  const isCylinder = ring.ends === 'caps';
  const maxDeckAltM = isCylinder ? Math.max(80, ring.radiusM * 0.32) : Number.POSITIVE_INFINITY;
  const tilesAround = C / TILE_BASE_M;
  const cTs0 = floorMod(Math.floor(centerS / TILE_BASE_M), tilesAround);
  const cS = centerS - Math.floor(centerS / TILE_BASE_M) * TILE_BASE_M;

  // Dry-land elevation gate (`hC > 1.2 m` via signed raw terrain height; rejects oceans < 0).
  const hC = sampleOffsetGround(ring, cTs0, cS, 0, centerU, tilesAround, groundSampler);
  if (!Number.isFinite(hC) || hC <= STARSHIP_PAD_MIN_GROUND_H_M || hC > maxDeckAltM) {
    return false;
  }

  // Cardinal slope & perimeter dry-ground checks at ±radiusM.
  const hE = sampleOffsetGround(ring, cTs0, cS, radiusM, centerU, tilesAround, groundSampler);
  const hW = sampleOffsetGround(ring, cTs0, cS, -radiusM, centerU, tilesAround, groundSampler);
  const hN = sampleOffsetGround(ring, cTs0, cS, 0, centerU + radiusM, tilesAround, groundSampler);
  const hS = sampleOffsetGround(ring, cTs0, cS, 0, centerU - radiusM, tilesAround, groundSampler);
  if (
    !Number.isFinite(hE) ||
    !Number.isFinite(hW) ||
    !Number.isFinite(hN) ||
    !Number.isFinite(hS)
  ) {
    return false;
  }
  if (
    hE < STARSHIP_PAD_MIN_PERIMETER_H_M ||
    hW < STARSHIP_PAD_MIN_PERIMETER_H_M ||
    hN < STARSHIP_PAD_MIN_PERIMETER_H_M ||
    hS < STARSHIP_PAD_MIN_PERIMETER_H_M
  ) {
    return false;
  }

  const minCorner = Math.min(hC, hE, hW, hN, hS);
  const maxCorner = Math.max(hC, hE, hW, hN, hS);
  if (maxCorner - minCorner > radiusM * STARSHIP_PAD_MAX_RELIEF_RATIO) {
    return false;
  }

  const deckH = minCorner + 0.55 * (hC - minCorner) + 0.25;
  const yawRad = hashStarshipPadToUnit(hashStarshipPadCell(seedU32, cs, cu, 97)) * Math.PI * 2;
  const themeIndex = hashStarshipPadCell(seedU32, cs, cu, 137) % THEME_COUNT;
  const funnelScale = isCylinder
    ? clamp((ring.radiusM * 0.36 - deckH) / (radiusM * 2.7), 0.35, 1.0)
    : 1.0;

  outPad.valid = true;
  outPad.cellS = cs;
  outPad.cellU = cu;
  outPad.pos.ts0 = sanitizeZero(cTs0);
  outPad.pos.s = sanitizeZero(cS);
  outPad.pos.u = sanitizeZero(centerU);
  outPad.pos.h = sanitizeZero(deckH);
  outPad.groundH = sanitizeZero(hC);
  outPad.deckH = sanitizeZero(deckH);
  outPad.radiusM = sanitizeZero(radiusM);
  outPad.yawRad = sanitizeZero(yawRad);
  outPad.funnelScale = sanitizeZero(funnelScale);
  outPad.funnelHeightM = sanitizeZero(radiusM * 2.7 * funnelScale);
  outPad.themeIndex = themeIndex;
  outPad.horizDistM = 0;
  outPad.dist3dM = 0;
  return true;
}

// Reusable candidate pad for zero-allocation neighborhood scans.
const scratchCandidatePad: StarshipLandingPad = createEmptyStarshipLandingPad();

/**
 * Finds the highest-priority clear starship landing pad within `maxRangeM` (default `650 m`)
 * of `craftPos` with zero heap allocations. Writes result into `outPad` and returns `true` if found.
 * Optionally excludes `(excludeCellS, excludeCellU)` during post-launch re-acquisition cooldown.
 */
export function discoverNearestStarshipPadInto(
  ring: RingSpec | null | undefined,
  craftPos: RingPos | null | undefined,
  craftYawRad: number,
  maxRangeM: number,
  outPad: StarshipLandingPad,
  groundSampler: StarshipPadGroundSampler = defaultStarshipPadGroundSampler,
  excludeCellS = Number.NaN,
  excludeCellU = Number.NaN,
): boolean {
  outPad.valid = false;
  if (
    !ring ||
    ring.condition === 'wrecked' ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !craftPos ||
    !Number.isFinite(craftPos.ts0) ||
    !Number.isFinite(craftPos.s) ||
    !Number.isFinite(craftPos.u) ||
    !Number.isFinite(craftPos.h)
  ) {
    return false;
  }

  const C = ring.circumferenceM;
  const W = ring.widthM;
  const range =
    Number.isFinite(maxRangeM) && maxRangeM > 0
      ? Math.min(2_600, maxRangeM)
      : STARSHIP_PAD_APPROACH_RANGE_M;
  const rangeSq = range * range;

  const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = starshipPadSeedToU32(ring.seed);
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(craftPos.ts0 * TILE_BASE_M + craftPos.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(craftPos.u / STARSHIP_PAD_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(range / actualCellS) + 1);
  const radiusU = Math.ceil(range / STARSHIP_PAD_CELL_M) + 1;

  const safeYaw = Number.isFinite(craftYawRad) ? craftYawRad : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const hasExclude = Number.isFinite(excludeCellS) && Number.isFinite(excludeCellU);

  let found = false;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let duCell = -radiusU; duCell <= radiusU; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * STARSHIP_PAD_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + STARSHIP_PAD_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);
      if (hasExclude && cs === excludeCellS && cu === excludeCellU) continue;

      if (
        !evaluateStarshipPadCellInto(
          ring,
          cs,
          cu,
          seedU32,
          cellsAround,
          actualCellS,
          scratchCandidatePad,
          groundSampler,
        )
      ) {
        continue;
      }

      scratchPadPos.ts0 = scratchCandidatePad.pos.ts0;
      scratchPadPos.s = scratchCandidatePad.pos.s;
      scratchPadPos.u = scratchCandidatePad.pos.u;
      scratchPadPos.h = scratchCandidatePad.pos.h;

      const ds = deltaPosS(craftPos, scratchPadPos, C);
      const du = scratchPadPos.u - craftPos.u;
      const dh = scratchPadPos.h - craftPos.h;
      const horizSq = ds * ds + du * du;
      const distSq = horizSq + dh * dh;
      if (distSq > rangeSq) continue;

      const horizDist = Math.sqrt(horizSq);
      const dist3d = Math.sqrt(distSq);
      // Forward heading bias (up to 60 m bonus for pads straight ahead in cockpit view).
      const fwdCos = horizDist > 1e-4 ? (ds * fwdS + du * fwdU) / horizDist : 1;
      const score = dist3d - fwdCos * 60;

      const isBetter =
        !found ||
        score < bestScore - 1e-6 ||
        (Math.abs(score - bestScore) <= 1e-6 &&
          (cs < outPad.cellS || (cs === outPad.cellS && cu < outPad.cellU)));

      if (isBetter) {
        found = true;
        bestScore = score;
        scratchCandidatePad.horizDistM = sanitizeZero(horizDist);
        scratchCandidatePad.dist3dM = sanitizeZero(dist3d);
        copyStarshipLandingPadInto(scratchCandidatePad, outPad);
      }
    }
  }

  return found;
}

/**
 * Convenience helper returning all clear landing pads within `maxRangeM` (default `650 m`),
 * sorted by approach priority (closest & forward-aligned first). Intended for UI/radar lists;
 * hot simulation loops should call zero-alloc `discoverNearestStarshipPadInto`.
 */
export function discoverNearbyStarshipPads(
  ring: RingSpec | null | undefined,
  craftPos: RingPos | null | undefined,
  craftYawRad = 0,
  maxRangeM: number = STARSHIP_PAD_APPROACH_RANGE_M,
  groundSampler: StarshipPadGroundSampler = defaultStarshipPadGroundSampler,
): readonly StarshipLandingPad[] {
  if (
    !ring ||
    ring.condition === 'wrecked' ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !craftPos ||
    !Number.isFinite(craftPos.ts0) ||
    !Number.isFinite(craftPos.s) ||
    !Number.isFinite(craftPos.u) ||
    !Number.isFinite(craftPos.h)
  ) {
    return [];
  }

  const C = ring.circumferenceM;
  const W = ring.widthM;
  const range =
    Number.isFinite(maxRangeM) && maxRangeM > 0
      ? Math.min(2_600, maxRangeM)
      : STARSHIP_PAD_APPROACH_RANGE_M;
  const rangeSq = range * range;

  const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = starshipPadSeedToU32(ring.seed);
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(craftPos.ts0 * TILE_BASE_M + craftPos.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(craftPos.u / STARSHIP_PAD_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(range / actualCellS) + 1);
  const radiusU = Math.ceil(range / STARSHIP_PAD_CELL_M) + 1;

  const safeYaw = Number.isFinite(craftYawRad) ? craftYawRad : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);

  const scored: { pad: StarshipLandingPad; score: number }[] = [];
  for (let duCell = -radiusU; duCell <= radiusU; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * STARSHIP_PAD_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + STARSHIP_PAD_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);
      const pad = createEmptyStarshipLandingPad();
      if (
        !evaluateStarshipPadCellInto(
          ring,
          cs,
          cu,
          seedU32,
          cellsAround,
          actualCellS,
          pad,
          groundSampler,
        )
      ) {
        continue;
      }

      const ds = deltaPosS(craftPos, pad.pos, C);
      const du = pad.pos.u - craftPos.u;
      const dh = pad.pos.h - craftPos.h;
      const horizSq = ds * ds + du * du;
      const distSq = horizSq + dh * dh;
      if (distSq > rangeSq) continue;

      const horizDist = Math.sqrt(horizSq);
      const dist3d = Math.sqrt(distSq);
      pad.horizDistM = sanitizeZero(horizDist);
      pad.dist3dM = sanitizeZero(dist3d);
      const fwdCos = horizDist > 1e-4 ? (ds * fwdS + du * fwdU) / horizDist : 1;
      scored.push({ pad, score: dist3d - fwdCos * 60 });
    }
  }

  scored.sort(
    (a, b) => a.score - b.score || a.pad.cellS - b.pad.cellS || a.pad.cellU - b.pad.cellU,
  );
  return scored.map((entry) => entry.pad);
}
