// Deterministic ring-seeded coastal sailing craft & Kelvin foam wakes (`?flags=sea-traffic`,
// order 286). Places graceful cruising sailboats strictly on open water (`groundH < -1.2 m`)
// within 4.0 km on both open Ringworlds and O'Neill Cylinders (excluding Option B window strips),
// wrap-safe across s = 0 / C, zero per-frame allocations, and strict 0-draw fast-skip on dry,
// airless, or wrecked worlds.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

export const SEA_TRAFFIC_FLAG = 'sea-traffic';
/** Runs after water (280), strictly before shore-glow (290), habitat-lights (292) & atmosphere (300). */
export const SEA_TRAFFIC_PASS_ORDER = PASS_ORDER.water + 6; // 286
/** Hue-preserving linear HDR cap for sunlit sails and dusk mast-head lanterns. */
export const SEA_TRAFFIC_HDR_CAP = 2.6;

export const SEA_TRAFFIC_CELL_M = 768;
export const SEA_TRAFFIC_DEFAULT_DRAW_DIST_M = 4_000;
export const SEA_TRAFFIC_FADE_START_FRAC = 0.8; // 3.2 km fade start at 4.0 km max range
export const SEA_TRAFFIC_MAX_VESSELS = 128;

/** 12 floats = 48 bytes per packed vessel instance (3 x vec4<f32>). */
export const SEA_VESSEL_INSTANCE_FLOATS = 12;
export const SEA_VESSEL_INSTANCE_BYTES = SEA_VESSEL_INSTANCE_FLOATS * 4;

/** 8 floats = 32 bytes per vessel+wake vertex (pos+matCode, normal+auxMask). */
export const SEA_VESSEL_VERTEX_FLOATS = 8;
export const SEA_VESSEL_VERTEX_BYTES = SEA_VESSEL_VERTEX_FLOATS * 4;

export type SeaTrafficGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface SeaTrafficPackScratch {
  readonly instances: Float32Array;
}

export interface SeaTrafficPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

export function createSeaTrafficPackScratch(
  maxVessels: number = SEA_TRAFFIC_MAX_VESSELS,
): SeaTrafficPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxVessels) * SEA_VESSEL_INSTANCE_FLOATS),
  };
}

export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashSeaCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure fast-skip gate: returns skip reason when coastal sailing craft should issue `0` draws
 * (dry worlds `oceanFraction <= 0.02`, airless `density <= 0.02`, or `condition === 'wrecked'`).
 */
export function seaTrafficSkipReason(ring: RingSpec | null | undefined): 'none' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  if (!Number.isFinite(ring.oceanFraction) || ring.oceanFraction <= 0.02) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.02) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  return 'none';
}

/**
 * Normalizes O'Neill Option B land+window pair count for sea traffic:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) -> `0`
 * - Explicit Option B (`bands >= 2`, even `6` -> `3`, odd `3` -> `3`) -> `windowBandPairCount(ring)`
 * - Defaulted Option B (`ends === 'caps'`, `generator === 'oneill-banded-v1'`, omitted/non-finite `bands`) -> `3` (`3L+3W`).
 */
export function seaTrafficOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const explicitPairs = windowBandPairCount(ring);
  if (explicitPairs > 0) return explicitPairs;
  if (
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

function isSNormInOptionBWindow(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  return floorMod(f * pairs, 1) >= 0.5;
}

/**
 * True when `worldS` falls inside an O'Neill Option B glass window strip (or within `marginM`
 * of a window/land seam), including defaulted `oneill-banded-v1` rings with omitted `bands`.
 */
export function isSeaTrafficInOneillWindow(
  ring: RingSpec | null | undefined,
  worldS: number,
  marginM = 55,
): boolean {
  const C = ring?.circumferenceM ?? 0;
  if (!ring || !Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return true;
  const pairs = seaTrafficOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const sNorm = floorMod(worldS, C) / C;
  if (isSNormInOptionBWindow(pairs, sNorm)) return true;
  if (Number.isFinite(marginM) && marginM > 0) {
    const dNorm = marginM / C;
    if (
      isSNormInOptionBWindow(pairs, sNorm + dNorm) ||
      isSNormInOptionBWindow(pairs, sNorm - dNorm)
    ) {
      return true;
    }
  }
  return false;
}

/** Multi-tile `RingPos` helper resolving `absS(pos)` across `ts0 * TILE_BASE_M + s`. */
export function isSeaTrafficPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
  marginM = 55,
): boolean {
  return isSeaTrafficInOneillWindow(ring, absS(pos), marginM);
}

// Crisp maritime hull & canvas sail palettes (linear RGB).
const HULL_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.26, 0.14, 0.09], // cedar timber skiff
  [0.12, 0.22, 0.34], // deep cobalt coastal cutter
  [0.42, 0.4, 0.36], // weathered alabaster hull
  [0.34, 0.15, 0.14], // maritime ochre-crimson dhow
];

const SAIL_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.86, 0.82, 0.74], // warm linen cream sail
  [0.92, 0.9, 0.86], // crisp sunlit white canvas
  [0.78, 0.46, 0.26], // terracotta tanbark coastal sail
  [0.82, 0.76, 0.58], // golden sand-dyed lateen
];

/**
 * Deterministically evaluates & packs up to `SEA_TRAFFIC_MAX_VESSELS` open-water sailing craft
 * within `drawDistanceM` (default 4.0 km) around `cam`. Zero heap allocations per call.
 * Pass `cruiseTimeS = 0` when `reducedMotion` is active to freeze vessel positions cleanly.
 */
export function packSeaTrafficInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  cruiseTimeS: number,
  scratch: SeaTrafficPackScratch,
  groundSampler: SeaTrafficGroundSampler = syntheticHeightRaw,
): number {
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
    ? Math.max(300, Math.min(8_000, drawDistanceM))
    : SEA_TRAFFIC_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * SEA_TRAFFIC_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / SEA_TRAFFIC_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const halfSafeW = W * 0.44;
  const safeTime = Number.isFinite(cruiseTimeS) ? cruiseTimeS : 0;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / SEA_TRAFFIC_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / SEA_TRAFFIC_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.36));

  const out = scratch.instances;
  const maxVessels = Math.floor(out.length / SEA_VESSEL_INSTANCE_FLOATS);
  let count = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxVessels; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * SEA_TRAFFIC_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + SEA_TRAFFIC_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxVessels; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~32% of open-water 768 m cells host a coastal sailing route (1..2 vessels).
      const spawnU = hashToUnit(hashSeaCell(seedU32, cs, cu, 19));
      if (spawnU >= 0.32) continue;

      const jx = hashToUnit(hashSeaCell(seedU32, cs, cu, 37));
      const jy = hashToUnit(hashSeaCell(seedU32, cs, cu, 53));
      const centerS = floorMod((cs + 0.16 + jx * 0.68) * actualCellS, C);
      const centerU = (cu + 0.16 + jy * 0.68) * SEA_TRAFFIC_CELL_M;
      if (Math.abs(centerU) > halfSafeW) continue;

      if (isSeaTrafficInOneillWindow(ring, centerS, 120)) continue;

      const cTs0 = Math.floor(centerS / TILE_BASE_M);
      const cS = centerS - cTs0 * TILE_BASE_M;
      const cDs = deltaAlong(cam.ts0, cam.s, cTs0, cS, C);
      const cDu = centerU - cam.u;
      const cHorizSq = cDs * cDs + cDu * cDu;
      if (cHorizSq > (maxDist + 240) * (maxDist + 240)) continue;

      if (cHorizSq > 25_600) {
        const cHoriz = Math.sqrt(cHorizSq);
        if ((cDs * fwdS + cDu * fwdU) / cHoriz < coneCos) continue;
      }

      // Open-water clearance check: center < -1.2 m AND cardinal basin samples < -0.5 m.
      const centerH = groundSampler(ring, cTs0, cS, centerU);
      if (!Number.isFinite(centerH) || centerH >= -1.2) continue;
      if (
        !(groundSampler(ring, cTs0, cS + 48, centerU) < -0.5) ||
        !(groundSampler(ring, cTs0, cS - 48, centerU) < -0.5) ||
        !(groundSampler(ring, cTs0, cS, centerU + 48) < -0.5) ||
        !(groundSampler(ring, cTs0, cS, centerU - 48) < -0.5)
      ) {
        continue;
      }

      const routeR = 45 + hashToUnit(hashSeaCell(seedU32, cs, cu, 71)) * 75;
      const orbitDir = (hashSeaCell(seedU32, cs, cu, 89) & 1) === 0 ? 1 : -1;
      const speedMps = 4.8 + hashToUnit(hashSeaCell(seedU32, cs, cu, 103)) * 4.4;
      const omega = (speedMps / Math.max(40, routeR)) * orbitDir;
      const routePhase = hashToUnit(hashSeaCell(seedU32, cs, cu, 127)) * Math.PI * 2;
      const vesselCount = 1 + (hashSeaCell(seedU32, cs, cu, 139) % 2); // 1..2 craft per bay cell

      for (let v = 0; v < vesselCount && count < maxVessels; v++) {
        const hv = hashSeaCell(seedU32, cs, cu, 173 + v * 31);
        const u1 = hashToUnit(hv);
        const u2 = hashToUnit(hashU32(hv ^ 0x9e3779b1));
        const theta = routePhase + v * Math.PI + safeTime * omega;
        const r = routeR * (0.75 + 0.35 * u1);

        const vesselS = floorMod(centerS + Math.cos(theta) * r, C);
        const vesselU = centerU + Math.sin(theta) * r;
        if (Math.abs(vesselU) > halfSafeW) continue;
        if (isSeaTrafficInOneillWindow(ring, vesselS, 24)) continue;

        const vTs0 = Math.floor(vesselS / TILE_BASE_M);
        const vS = vesselS - vTs0 * TILE_BASE_M;
        const vGroundH = groundSampler(ring, vTs0, vS, vesselU);
        if (!Number.isFinite(vGroundH) || vGroundH >= -1.2) continue;

        const ds = deltaAlong(cam.ts0, cam.s, vTs0, vS, C);
        const du = vesselU - cam.u;
        const dh = -cam.h; // water datum is h = 0.0 m
        const dist3dSq = ds * ds + du * du + dh * dh;
        if (dist3dSq > maxDistSq) continue;

        const dist3d = Math.sqrt(dist3dSq);
        const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
        if (distFade <= 0.015) continue;

        const yaw = theta + (orbitDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        const scaleM = 0.85 + u2 * 0.6; // 12..20 m coastal sailing craft
        const seedPhase = hashToUnit(hashU32(hv ^ 0x85ebca77));
        const hullCol = HULL_PALETTES[hv % HULL_PALETTES.length] as readonly [
          number,
          number,
          number,
        ];
        const sailCol = SAIL_PALETTES[(hv >>> 4) % SAIL_PALETTES.length] as readonly [
          number,
          number,
          number,
        ];

        const o = count * SEA_VESSEL_INSTANCE_FLOATS;
        // posScale: ds, du, waterLevelH (0.0), scaleM
        out[o] = ds;
        out[o + 1] = du;
        out[o + 2] = 0.0;
        out[o + 3] = scaleM;
        // orientFade: yawRad, distFade, speedNorm [0..1], seedPhase [0..1]
        out[o + 4] = yaw;
        out[o + 5] = distFade;
        out[o + 6] = Math.min(1, speedMps / 10);
        out[o + 7] = seedPhase;
        // hullSail: hull RGB (packed in 8..10) + sailTint selector / brightness in 11
        // We pack hull RGB directly and encode sail tint index + warm shift via 11.
        out[o + 8] = hullCol[0];
        out[o + 9] = hullCol[1];
        out[o + 10] = hullCol[2];
        out[o + 11] =
          sailCol[0] * 0.25 +
          Math.floor(sailCol[1] * 100) * 0.0001 +
          ((hv >>> 4) % SAIL_PALETTES.length);
        count++;
      }
    }
  }

  return count;
}
