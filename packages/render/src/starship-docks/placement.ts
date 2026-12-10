// Deterministic ring-seeded No Man's Sky-inspired starship landing pads & holographic approach
// funnels (`?flags=starship-docks`, order 232). Places grounded octagonal landing pads with
// glowing corner pylons and animated downward-pulsing approach guide rings on dry coastal
// promontories and highland plateaus via `syntheticHeightRaw` (strictly excluding ocean basins
// and O'Neill Option B glass window strips). Wrap-safe across s = 0 / C, zero per-frame heap
// allocations, reducedMotion freeze-safe, and strict 0-draw fast-skip when underground/wrecked.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Returns the number of alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (normalizes explicit even/odd `bands >= 2` and omitted `bands` on `generator: 'oneill-banded-v1'`
 * to `3` pairs; returns `0` for Option A `bands: 1` and open rings).
 */
export function starshipDocksOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/** True when circumferential fraction `sNorm` falls on an O'Neill Option B glass bay or seam margin. */
export function isStarshipDockSNormInOneillWindow(
  ring: RingSpec | null | undefined,
  sNorm: number,
): boolean {
  if (!Number.isFinite(sNorm)) return false;
  const pairs = starshipDocksOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/**
 * Multi-tile wrap-safe `RingPos` helper (`ts0 * TILE_BASE_M + s`) checking whether a landing pad
 * center or its `±marginM` footprint overlaps an O'Neill Option B glass window strip or seam.
 */
export function isStarshipDockPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  marginM = 28,
): boolean {
  if (!ring || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = starshipDocksOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const safeMargin = Number.isFinite(marginM) ? Math.max(0, marginM) : 0;
  const centerS = floorMod(pos.ts0 * TILE_BASE_M + pos.s, C);
  return (
    isStarshipDockSNormInOneillWindow(ring, centerS / C) ||
    (safeMargin > 0 &&
      (isStarshipDockSNormInOneillWindow(ring, floorMod(centerS - safeMargin, C) / C) ||
        isStarshipDockSNormInOneillWindow(ring, floorMod(centerS + safeMargin, C) / C)))
  );
}

export const STARSHIP_DOCKS_FLAG = 'starship-docks';
/** Runs after models (230), before hero-landmarks (234), sky-riders (236) & groundcover (240). */
export const STARSHIP_DOCKS_PASS_ORDER = PASS_ORDER.trees + 12; // 232

export const STARSHIP_DOCKS_CELL_M = 760;
export const STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M = 2_600;
export const STARSHIP_DOCKS_FADE_START_FRAC = 0.8; // 2.08..2.60 km smooth IGN dither fade
export const STARSHIP_DOCKS_MAX_DOCKS = 128;
export const STARSHIP_DOCKS_UNDERGROUND_MARGIN_M = 12;

/** 16 floats = 64 bytes per packed starship dock instance (4 x vec4<f32>, 16B aligned). */
export const STARSHIP_DOCK_INSTANCE_FLOATS = 16;
export const STARSHIP_DOCK_INSTANCE_BYTES = STARSHIP_DOCK_INSTANCE_FLOATS * 4;

/** 8 floats = 32 bytes per starship dock vertex (pos+zoneParam, normal+matBand). */
export const STARSHIP_DOCK_VERTEX_FLOATS = 8;
export const STARSHIP_DOCK_VERTEX_BYTES = STARSHIP_DOCK_VERTEX_FLOATS * 4;

export type StarshipDockGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface StarshipDocksPackScratch {
  readonly instances: Float32Array;
}

export interface StarshipDocksPassStats {
  lastVisibleCount: number;
  lastApproachingCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'underground' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

export function createStarshipDocksPackScratch(
  maxDocks: number = STARSHIP_DOCKS_MAX_DOCKS,
): StarshipDocksPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxDocks) * STARSHIP_DOCK_INSTANCE_FLOATS),
  };
}

export function hashDockU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function dockRingSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashDockU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashDockU32(n >>> 0);
}

export function hashDockCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashDockU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashDockToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Pure fast-skip gate: returns `'uninhabitable'` on wrecked/invalid rings, `'underground'`
 * when the camera is strictly below terrain surface (`camH < camGroundH - 12 m`), or `'none'`.
 */
export function starshipDocksSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  camGroundH: number,
): 'none' | 'uninhabitable' | 'underground' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  if (
    Number.isFinite(camH) &&
    Number.isFinite(camGroundH) &&
    camH < camGroundH - STARSHIP_DOCKS_UNDERGROUND_MARGIN_M
  ) {
    return 'underground';
  }
  return 'none';
}

interface DockTheme {
  readonly hull: readonly [number, number, number];
  readonly holo: readonly [number, number, number];
  readonly beaconSlot: number;
}

// Crisp No Man's Sky-inspired starport pad & hologram palettes (linear RGB).
const DOCK_THEMES: readonly DockTheme[] = [
  // Orbital Cyan Beacon (brushed slate-titanium deck, electric cyan approach funnel)
  { hull: [0.34, 0.37, 0.42], holo: [0.22, 0.96, 1.38], beaconSlot: 0.0 },
  // Solar Outpost Amber (warm sandstone-alloy deck, golden-amber approach funnel)
  { hull: [0.42, 0.37, 0.31], holo: [1.38, 0.84, 0.2], beaconSlot: 0.35 },
  // Emerald Waystation (cool basalt-steel deck, emerald-teal approach funnel)
  { hull: [0.26, 0.31, 0.34], holo: [0.22, 1.32, 0.86], beaconSlot: 0.7 },
  // Cobalt Relay Pad (anodized gunmetal deck, luminous sky-indigo approach funnel)
  { hull: [0.3, 0.33, 0.4], holo: [0.48, 0.72, 1.42], beaconSlot: 1.0 },
];

export interface StarshipDocksPackResult {
  dockCount: number;
  approachingCount: number;
}

function sampleRawAt(
  ring: RingSpec,
  absS: number,
  u: number,
  C: number,
  groundSampler: StarshipDockGroundSampler,
): number {
  const wrappedS = floorMod(absS, C);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const s = wrappedS - ts0 * TILE_BASE_M;
  return groundSampler(ring, ts0, s, u);
}

/**
 * Deterministically evaluates & packs up to `STARSHIP_DOCKS_MAX_DOCKS` grounded coastal &
 * highland starship landing pads with holographic approach funnels within `drawDistanceM`
 * around `cam`. Defaults to `syntheticHeightRaw` so ocean basins (`< 0`) are strictly rejected.
 * Zero heap allocations per call when `outResult` is reused.
 */
export function packStarshipDocksInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: StarshipDocksPackScratch,
  groundSampler: StarshipDockGroundSampler = syntheticHeightRaw,
  outResult?: StarshipDocksPackResult,
): number {
  if (outResult) {
    outResult.dockCount = 0;
    outResult.approachingCount = 0;
  }

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? clamp(drawDistanceM, 300, 5_000)
    : STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * STARSHIP_DOCKS_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / STARSHIP_DOCKS_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = dockRingSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxDeckAltM = isCylinder ? Math.max(80, ring.radiusM * 0.32) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / STARSHIP_DOCKS_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / STARSHIP_DOCKS_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.42));

  const out = scratch.instances;
  const maxDocks = Math.floor(out.length / STARSHIP_DOCK_INSTANCE_FLOATS);
  let count = 0;
  let approaching = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxDocks; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * STARSHIP_DOCKS_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + STARSHIP_DOCKS_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxDocks; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~48% of 760 m sectors attempt a coastal/highland starship landing pad.
      const spawnU = hashDockToUnit(hashDockCell(seedU32, cs, cu, 23));
      if (spawnU >= 0.48) continue;

      const jx = hashDockToUnit(hashDockCell(seedU32, cs, cu, 41));
      const jy = hashDockToUnit(hashDockCell(seedU32, cs, cu, 59));
      const centerS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
      const centerU = (cu + 0.15 + jy * 0.7) * STARSHIP_DOCKS_CELL_M;
      if (Math.abs(centerU) > halfSafeW) continue;

      const radiusM = 14.0 + hashDockToUnit(hashDockCell(seedU32, cs, cu, 79)) * 4.5; // 14..18.5 m
      const winMarginM = radiusM + 14.0;

      // Exclude O'Neill Option B glass window strips (center + full pad footprint + seam margin).
      if (
        isStarshipDockSNormInOneillWindow(ring, centerS / C) ||
        isStarshipDockSNormInOneillWindow(ring, floorMod(centerS - winMarginM, C) / C) ||
        isStarshipDockSNormInOneillWindow(ring, floorMod(centerS + winMarginM, C) / C)
      ) {
        continue;
      }

      const cTs0 = Math.floor(centerS / TILE_BASE_M);
      const cS = centerS - cTs0 * TILE_BASE_M;
      const ds = deltaAlong(cam.ts0, cam.s, cTs0, cS, C);
      const du = centerU - cam.u;
      const horizSq = ds * ds + du * du;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 25_600) {
        const horiz = Math.sqrt(horizSq);
        if ((ds * fwdS + du * fwdU) / horiz < coneCos) continue;
      }

      // Strictly land-only placement using raw signed terrain height (rejects ocean basins < 0).
      const hC = groundSampler(ring, cTs0, cS, centerU);
      if (!Number.isFinite(hC) || hC < 1.2 || hC > maxDeckAltM) continue;

      const hE = sampleRawAt(ring, centerS + radiusM, centerU, C, groundSampler);
      const hW = sampleRawAt(ring, centerS - radiusM, centerU, C, groundSampler);
      const hN = sampleRawAt(ring, centerS, centerU + radiusM, C, groundSampler);
      const hS = sampleRawAt(ring, centerS, centerU - radiusM, C, groundSampler);
      if (
        !Number.isFinite(hE) ||
        !Number.isFinite(hW) ||
        !Number.isFinite(hN) ||
        !Number.isFinite(hS)
      ) {
        continue;
      }
      // Reject ocean-submerged perimeter corners (`!(h < -0.5)`).
      if (hE < -0.5 || hW < -0.5 || hN < -0.5 || hS < -0.5) continue;

      const minCorner = Math.min(hC, hE, hW, hN, hS);
      const maxCorner = Math.max(hC, hE, hW, hN, hS);
      const reliefM = maxCorner - minCorner;
      // Reject sheer vertical cliffs so landing decks hug coastal plateaus & highlands naturally.
      if (reliefM > radiusM * 0.55) continue;

      // Seat the octagonal deck gently into the terrain contour (skirt extends -0.45 * radiusM).
      const deckGroundH = minCorner + 0.55 * (hC - minCorner) + 0.25;
      const dh = deckGroundH - cam.h;
      const distSq = horizSq + dh * dh;
      if (distSq > maxDistSq) continue;

      const dist = Math.sqrt(distSq);
      const distFade = 1 - smoothstep(fadeStart, maxDist, dist);
      if (distFade <= 0.015) continue;

      // Approach proximity factor intensifies holographic guide rings as a craft nears the dock!
      const approachFactor = 1 - smoothstep(45, 320, dist);
      if (approachFactor > 0.05) approaching++;

      const yawRad = hashDockToUnit(hashDockCell(seedU32, cs, cu, 97)) * Math.PI * 2;
      const padPhase = hashDockToUnit(hashDockCell(seedU32, cs, cu, 113));
      const themeHash = hashDockCell(seedU32, cs, cu, 137);
      const theme = DOCK_THEMES[themeHash % DOCK_THEMES.length] as DockTheme;
      const funnelScale = isCylinder
        ? clamp((ring.radiusM * 0.36 - deckGroundH) / (radiusM * 2.7), 0.35, 1.0)
        : 1.0;

      const o = count * STARSHIP_DOCK_INSTANCE_FLOATS;
      out[o] = ds;
      out[o + 1] = du;
      out[o + 2] = deckGroundH;
      out[o + 3] = radiusM;

      out[o + 4] = yawRad;
      out[o + 5] = approachFactor;
      out[o + 6] = distFade;
      out[o + 7] = padPhase;

      const hullVar = 0.92 + 0.16 * padPhase;
      out[o + 8] = theme.hull[0] * hullVar;
      out[o + 9] = theme.hull[1] * hullVar;
      out[o + 10] = theme.hull[2] * hullVar;
      out[o + 11] = funnelScale;

      out[o + 12] = theme.holo[0];
      out[o + 13] = theme.holo[1];
      out[o + 14] = theme.holo[2];
      out[o + 15] = theme.beaconSlot;

      count++;
    }
  }

  if (outResult) {
    outResult.dockCount = count;
    outResult.approachingCount = approaching;
  }
  return count;
}
