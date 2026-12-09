// Deterministic placement for No Man's Sky / Ringworld Pulse-Drive Space-Lane Corridors
// & Convoy Hyperlanes (`?flags=pulse-hyperlanes`, order 421 = PASS_ORDER.clouds + 111).
// Places high-altitude arched orbital trade spline filaments & animated freighter convoy
// pulses across Ringworld corridors and O'Neill habitats with strict Option B window-strip
// exclusion (`windowBandPairCount`), full 32-bit salted `mixHashU32` PRNG, modular
// `wrapHyperlaneTimeS` precision, and zero per-frame heap allocations.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, isOneillWindowStrip } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Canonical feature flag gating pulse-drive space-lane corridors & convoy hyperlanes. */
export const PULSE_HYPERLANES_FLAG = 'pulse-hyperlanes';

/**
 * Pass order: `PASS_ORDER.clouds + 111 = 421` (cleanly inside open 410..799 window, strictly
 * before `PASS_ORDER.resolve` 800, zero slot collisions).
 */
export const PULSE_HYPERLANES_PASS_ORDER = PASS_ORDER.clouds + 111; // 421

/** Macro corridor lattice spacing (metres) along s and u. */
export const PULSE_HYPERLANES_CELL_M = 1_920;
export const PULSE_HYPERLANES_DEFAULT_DRAW_DIST_M = 9_500;
export const PULSE_HYPERLANES_FADE_START_FRAC = 0.72;
export const PULSE_HYPERLANES_MAX_LANES = 24;
/** 12 spline segments x 2 parallel braided guide rails (144) + 3 convoy pulse blips (18) = 162. */
export const PULSE_HYPERLANES_SEGMENTS = 12;
export const PULSE_HYPERLANES_CONVOYS_PER_LANE = 3;
export const PULSE_HYPERLANES_VERTS_PER_LANE =
  PULSE_HYPERLANES_SEGMENTS * 2 * 6 + PULSE_HYPERLANES_CONVOYS_PER_LANE * 6;
export const PULSE_HYPERLANES_UNDERGROUND_MARGIN_M = 12;
export const PULSE_HYPERLANES_TIME_WRAP_S = 4096;

/** 16 floats = 64 bytes per packed hyperlane corridor instance (4 x vec4<f32>, 16B aligned). */
export const PULSE_HYPERLANES_INSTANCE_FLOATS = 16;
export const PULSE_HYPERLANES_INSTANCE_BYTES = PULSE_HYPERLANES_INSTANCE_FLOATS * 4;

export type PulseHyperlaneGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type PulseHyperlanesSkipReason =
  | 'ok'
  | 'inactive'
  | 'uninhabitable'
  | 'wrecked'
  | 'underground'
  | 'zero-viewport'
  | 'empty';

export interface PulseHyperlanesPackScratch {
  readonly instances: Float32Array;
}

export interface PulseHyperlanesPackResult {
  laneCount: number;
  convoyCount: number;
}

export function createPulseHyperlanesPackScratch(
  maxLanes: number = PULSE_HYPERLANES_MAX_LANES,
): PulseHyperlanesPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxLanes) * PULSE_HYPERLANES_INSTANCE_FLOATS),
  };
}

/** Full 32-bit salted Murmur avalanche PRNG (`>>> 16` + large odd primes, 0 shift collapse). */
export function mixHashU32(hIn: number, salt: number): number {
  let h = ((hIn >>> 0) ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function hyperlaneSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return mixHashU32(lo, hi ^ 0x4cf5ad43);
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return mixHashU32(n >>> 0, 0x4cf5ad43);
}

export function hashHyperlaneCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  return mixHashU32((seedU32 ^ hs ^ hu) >>> 0, salt);
}

export function hashToUnit24(h: number): number {
  return (h >>> 8) * (1 / 16_777_216);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Wraps time cleanly into `[0, 4096)` for sharp float32 convoy & pulse motion at `t = 43_200 s`. */
export function wrapHyperlaneTimeS(timeS: number): number {
  if (!Number.isFinite(timeS)) return 0;
  return floorMod(timeS, PULSE_HYPERLANES_TIME_WRAP_S);
}

/** Fast-skip gate: skips inactive, zero-viewport, invalid/wrecked rings, and underground views. */
export function pulseHyperlanesSkipReason(
  ring: RingSpec | null | undefined,
  enabled: boolean,
  camH: number,
  camGroundH: number,
  widthPx = 1,
  heightPx = 1,
): PulseHyperlanesSkipReason {
  if (!enabled) return 'inactive';
  if (widthPx <= 0 || heightPx <= 0) return 'zero-viewport';
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') return 'wrecked';
  if (
    Number.isFinite(camH) &&
    Number.isFinite(camGroundH) &&
    camH < camGroundH - PULSE_HYPERLANES_UNDERGROUND_MARGIN_M
  ) {
    return 'underground';
  }
  return 'ok';
}

/** True when any sample across the spline (`t = 0..1`) intersects an Option B window strip. */
export function isHyperlaneInOneillWindow(
  ring: RingSpec,
  startAbsS: number,
  deltaS: number,
  bendS: number,
  halfSpanMarginM = 36,
): boolean {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  for (let i = 0; i <= 4; i++) {
    const t = i * 0.25;
    const archCurve = 4 * t * (1 - t);
    const sAtT = startAbsS + deltaS * t + bendS * archCurve;
    if (
      isOneillWindowStrip(ring, floorMod(sAtT, C) / C) ||
      isOneillWindowStrip(ring, floorMod(sAtT - halfSpanMarginM, C) / C) ||
      isOneillWindowStrip(ring, floorMod(sAtT + halfSpanMarginM, C) / C)
    ) {
      return true;
    }
  }
  return false;
}

interface HyperlaneTheme {
  readonly railRgb: readonly [number, number, number];
  readonly convoyRgb: readonly [number, number, number];
}

// Crisp No Man's Sky / Ringworld trade hyperlane & convoy colors (linear RGB, bounded <= 1.48).
const HYPERLANE_THEMES: readonly HyperlaneTheme[] = [
  // Atlas Cyan / Gold Freighter Convoy
  { railRgb: [0.24, 0.88, 1.32], convoyRgb: [1.45, 0.96, 0.36] },
  // Solar Gold / Sky-White Liner
  { railRgb: [1.34, 0.78, 0.22], convoyRgb: [0.65, 1.28, 1.48] },
  // Quantum Teal / Magenta Warp Spur
  { railRgb: [0.22, 1.24, 0.96], convoyRgb: [1.38, 0.56, 1.32] },
  // Deep Relay Indigo / Amber Courier
  { railRgb: [0.48, 0.74, 1.42], convoyRgb: [1.44, 0.88, 0.34] },
];

/**
 * Deterministically packs up to `PULSE_HYPERLANES_MAX_LANES` high-altitude orbital trade
 * hyperlane corridors with arched trajectories and animated freighter convoy pulses.
 * Allocates zero heap objects per frame.
 */
export function packPulseHyperlanesInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: PulseHyperlanesPackScratch,
  outResult?: PulseHyperlanesPackResult,
): number {
  if (outResult) {
    outResult.laneCount = 0;
    outResult.convoyCount = 0;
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
    ? clamp(drawDistanceM, 1_200, 18_000)
    : PULSE_HYPERLANES_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * PULSE_HYPERLANES_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / PULSE_HYPERLANES_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = hyperlaneSeedToU32(ring.seed);
  const capped = isCappedCylinder(ring);
  const minAltM = capped ? Math.max(120, ring.radiusM * 0.16) : 560;
  const maxAltM = capped ? Math.max(minAltM + 60, ring.radiusM * 0.52) : 3_100;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / PULSE_HYPERLANES_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / PULSE_HYPERLANES_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdViewS = Math.cos(safeYaw);
  const fwdViewU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.9, safeFov * 0.9 + 0.52));

  const out = scratch.instances;
  const maxLanes = Math.min(
    PULSE_HYPERLANES_MAX_LANES,
    Math.floor(out.length / PULSE_HYPERLANES_INSTANCE_FLOATS),
  );
  let count = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxLanes; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * PULSE_HYPERLANES_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + PULSE_HYPERLANES_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxLanes; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~55% of macro orbital sectors carry an active trade hyperlane corridor.
      const spawnU = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 19));
      if (spawnU >= 0.55) continue;

      const jx = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 37));
      const jy = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 53));
      const startAbsS = floorMod((cs + 0.12 + jx * 0.76) * actualCellS, C);
      const startU = (cu + 0.12 + jy * 0.76) * PULSE_HYPERLANES_CELL_M;
      if (Math.abs(startU) > halfSafeW) continue;

      const headingJitter = (hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 71)) - 0.5) * 0.95;
      const dirSign = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 89)) < 0.5 ? 1 : -1;
      const heading = (dirSign > 0 ? 0 : Math.PI) + headingJitter;
      const lenScale = capped ? clamp(ring.radiusM * 0.38, 900, 3_600) : 2_600;
      const laneLenM =
        lenScale * (0.72 + hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 107)) * 0.68);
      const spanS = Math.cos(heading) * laneLenM;
      const spanU = Math.sin(heading) * laneLenM;
      const endU = startU + spanU;
      if (Math.abs(endU) > halfSafeW + 120) continue;

      const bendMag =
        (hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 127)) - 0.5) * laneLenM * 0.34;
      const bendS = -Math.sin(heading) * bendMag;
      const bendU = Math.cos(heading) * bendMag;

      if (isHyperlaneInOneillWindow(ring, startAbsS, spanS, bendS, 36)) {
        continue;
      }

      const startTs0 = Math.floor(startAbsS / TILE_BASE_M);
      const startSOffset = startAbsS - startTs0 * TILE_BASE_M;
      const startDs = deltaAlong(cam.ts0, cam.s, startTs0, startSOffset, C);
      const startDu = startU - cam.u;

      const midDs = startDs + spanS * 0.5 + bendS;
      const midDu = startDu + spanU * 0.5 + bendU;
      const altT = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 149));
      const baseAltM = minAltM + altT * (maxAltM - minAltM) * 0.72;
      const archLiftM =
        (capped ? clamp(ring.radiusM * 0.08, 60, 260) : 240) *
        (0.55 + 0.7 * hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 167)));
      const midH = Math.min(maxAltM, baseAltM + archLiftM);

      const dh = midH - cam.h;
      const horizSq = midDs * midDs + midDu * midDu;
      const distSq = horizSq + dh * dh;
      if (distSq > maxDistSq) continue;

      if (horizSq > 64_000) {
        const horiz = Math.sqrt(horizSq);
        if ((midDs * fwdViewS + midDu * fwdViewU) / horiz < coneCos) continue;
      }

      const dist = Math.sqrt(distSq);
      const distFade = 1 - smoothstep(fadeStart, maxDist, dist);
      if (distFade <= 0.015) continue;

      const endH = clamp(
        baseAltM + (hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 181)) - 0.5) * 180,
        minAltM,
        maxAltM,
      );
      const lanePhase = hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 199));
      // Gentle convoy speed: 0.14..0.28 lane-cycles/sec (well below WCAG flash thresholds).
      const convoyRate = 0.14 + hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 223)) * 0.14;
      const railHalfSepM = capped
        ? clamp(ring.radiusM * 0.0022, 4.5, 11)
        : 8 + hashToUnit24(hashHyperlaneCell(seedU32, cs, cu, 241)) * 5.5;
      const palHash = hashHyperlaneCell(seedU32, cs, cu, 257);
      const theme = HYPERLANE_THEMES[palHash % HYPERLANE_THEMES.length] as HyperlaneTheme;

      const o = count * PULSE_HYPERLANES_INSTANCE_FLOATS;
      out[o] = startDs;
      out[o + 1] = startDu;
      out[o + 2] = baseAltM;
      out[o + 3] = archLiftM;

      out[o + 4] = spanS;
      out[o + 5] = spanU;
      out[o + 6] = endH - baseAltM;
      out[o + 7] = railHalfSepM;

      out[o + 8] = bendS;
      out[o + 9] = bendU;
      out[o + 10] = distFade;
      out[o + 11] = lanePhase;

      out[o + 12] = theme.railRgb[0];
      out[o + 13] = theme.railRgb[1];
      out[o + 14] = theme.railRgb[2];
      out[o + 15] = convoyRate;

      count++;
    }
  }

  if (outResult) {
    outResult.laneCount = count;
    outResult.convoyCount = count * PULSE_HYPERLANES_CONVOYS_PER_LANE;
  }
  return count;
}

/** Resolves signed ground height under camera using `syntheticHeightRaw`. */
export function sampleCameraGroundH(
  ring: RingSpec,
  ts0: number,
  s: number,
  u: number,
  sampler: PulseHyperlaneGroundSampler = syntheticHeightRaw,
): number {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return Number.NaN;
  const absS = floorMod(ts0 * TILE_BASE_M + s, C);
  const gTs0 = Math.floor(absS / TILE_BASE_M);
  const gS = absS - gTs0 * TILE_BASE_M;
  return sampler(ring, gTs0, gS, u);
}
