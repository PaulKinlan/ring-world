// Deterministic placement for No Man's Sky-inspired Sequential Pulsed Starship Runway
// Approach Strobes & Guided Pad Lead-In Chevrons (`?flags=dock-strobes`, order 394).
// Places sequenced holographic approach glidepath chevron lanes onto flat habitable plains
// & orbital outposts (wrap-safe across s = 0 / C, strict O'Neill Option B window-strip
// exclusion via `windowBandPairCount`, full salted 32-bit `mixHashU32` PRNG, and zero
// per-frame heap allocations).
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, isOneillWindowStrip } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Canonical feature flag gating starship runway approach strobes (`?flags=dock-strobes`). */
export const DOCK_STROBES_FLAG = 'dock-strobes';

/**
 * Pass order: `PASS_ORDER.clouds + 84 = 394` (after `flycycle-ribbons` 393, strictly
 * before `PASS_ORDER.resolve` 800, zero slot collisions).
 */
export const DOCK_STROBES_PASS_ORDER = PASS_ORDER.clouds + 84; // 394

/** Sector lattice cell size (metres) aligned cleanly with habitable starport sectors. */
export const DOCK_STROBES_CELL_M = 760;
export const DOCK_STROBES_DEFAULT_DRAW_DIST_M = 2_800;
export const DOCK_STROBES_FADE_START_FRAC = 0.78;
export const DOCK_STROBES_MAX_LANES = 28;
export const DOCK_STROBES_CHEVRONS_PER_LANE = 8;
/** 8 sequential V-chevrons + 1 dual threshold gate pair = 9 twin-quad elements * 12 verts = 108. */
export const DOCK_STROBES_ELEMENTS_PER_LANE = DOCK_STROBES_CHEVRONS_PER_LANE + 1;
export const DOCK_STROBES_VERTS_PER_LANE = DOCK_STROBES_ELEMENTS_PER_LANE * 12;
export const DOCK_STROBES_UNDERGROUND_MARGIN_M = 12;

/** 16 floats = 64 bytes per packed approach strobe lane instance (4 x vec4<f32>, 16B aligned). */
export const DOCK_STROBES_INSTANCE_FLOATS = 16;
export const DOCK_STROBES_INSTANCE_BYTES = DOCK_STROBES_INSTANCE_FLOATS * 4;

/** Maximum frame time period before modular wrap (matches render-loop precision budget). */
export const DOCK_STROBES_TIME_WRAP_S = 4096;

export type DockStrobeGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type DockStrobesSkipReason =
  | 'ok'
  | 'inactive'
  | 'uninhabitable'
  | 'wrecked'
  | 'underground'
  | 'zero-viewport'
  | 'empty';

export interface DockStrobesPackScratch {
  readonly instances: Float32Array;
}

export interface DockStrobesPackResult {
  laneCount: number;
  approachingCount: number;
}

export function createDockStrobesPackScratch(
  maxLanes: number = DOCK_STROBES_MAX_LANES,
): DockStrobesPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxLanes) * DOCK_STROBES_INSTANCE_FLOATS),
  };
}

/** Full 32-bit salted Murmur/fmix avalanche PRNG (`>>> 16` + primes, 0 shift collapse). */
export function mixHashU32(hIn: number, salt: number): number {
  let h = ((hIn >>> 0) ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function dockStrobeSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return mixHashU32(lo, hi ^ 0x517cc1b7);
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return mixHashU32(n >>> 0, 0x517cc1b7);
}

export function hashDockStrobeCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  return mixHashU32((seedU32 ^ hs ^ hu) >>> 0, salt);
}

/** Extracts full 24-bit mantissa precision in [0, 1) without upper/lower shift artifacts. */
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

/** Wrap-safe `timeS` into `[0, 4096)` for clean float32 shader precision at `t = 43_200 s+`. */
export function wrapStrobeTimeS(timeS: number): number {
  if (!Number.isFinite(timeS)) return 0;
  return floorMod(timeS, DOCK_STROBES_TIME_WRAP_S);
}

/**
 * Pure fast-skip classifier: skips when inactive, invalid/wrecked ring, zero viewport,
 * or camera is deep underground (`camH < camGroundH - 12 m`). Allows both atmospheric
 * habitable plains and capped orbital outposts.
 */
export function dockStrobesSkipReason(
  ring: RingSpec | null | undefined,
  enabled: boolean,
  camH: number,
  camGroundH: number,
  widthPx = 1,
  heightPx = 1,
): DockStrobesSkipReason {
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
    camH < camGroundH - DOCK_STROBES_UNDERGROUND_MARGIN_M
  ) {
    return 'underground';
  }
  return 'ok';
}

/** Returns true when ANY point along the approach corridor falls in an Option B window strip. */
export function isDockStrobeLaneInOneillWindow(
  ring: RingSpec,
  padAbsS: number,
  fwdS: number,
  laneLenM: number,
  halfWidthM: number,
): boolean {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const margin = halfWidthM + 10;
  // Check threshold pad, mid-glidepath, and outer entry gate across lateral corridor span.
  for (let k = 0; k < 3; k++) {
    const along = k === 0 ? 0 : k === 1 ? laneLenM * 0.5 : laneLenM;
    const sCenter = padAbsS - fwdS * along;
    if (
      isOneillWindowStrip(ring, floorMod(sCenter, C) / C) ||
      isOneillWindowStrip(ring, floorMod(sCenter - margin, C) / C) ||
      isOneillWindowStrip(ring, floorMod(sCenter + margin, C) / C)
    ) {
      return true;
    }
  }
  return false;
}

interface StrobePalette {
  readonly rgb: readonly [number, number, number];
}

// Crisp No Man's Sky starport runway holo-strobe palettes (linear RGB, bounded <= 1.38).
const STROBE_PALETTES: readonly StrobePalette[] = [
  // Orbital Cyan Approach
  { rgb: [0.22, 0.96, 1.36] },
  // Solar Outpost Amber
  { rgb: [1.36, 0.84, 0.2] },
  // Emerald Waystation
  { rgb: [0.22, 1.3, 0.86] },
  // Cobalt Relay Beacon
  { rgb: [0.46, 0.72, 1.38] },
];

function sampleRawAt(
  ring: RingSpec,
  absS: number,
  u: number,
  C: number,
  groundSampler: DockStrobeGroundSampler,
): number {
  const wrappedS = floorMod(absS, C);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const s = wrappedS - ts0 * TILE_BASE_M;
  return groundSampler(ring, ts0, s, u);
}

/**
 * Deterministically places & packs up to `DOCK_STROBES_MAX_LANES` sequential runway
 * approach strobe lanes onto habitable plains & orbital outposts within `drawDistanceM`.
 * Reuses `scratch` and `outResult` cleanly with zero per-call heap allocations.
 */
export function packDockStrobesInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: DockStrobesPackScratch,
  groundSampler: DockStrobeGroundSampler = syntheticHeightRaw,
  outResult?: DockStrobesPackResult,
): number {
  if (outResult) {
    outResult.laneCount = 0;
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
    : DOCK_STROBES_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * DOCK_STROBES_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / DOCK_STROBES_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = dockStrobeSeedToU32(ring.seed);
  const capped = isCappedCylinder(ring);
  const maxAltM = capped ? Math.max(80, ring.radiusM * 0.3) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / DOCK_STROBES_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / DOCK_STROBES_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdViewS = Math.cos(safeYaw);
  const fwdViewU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.88, safeFov * 0.88 + 0.48));

  const out = scratch.instances;
  const maxLanes = Math.min(
    DOCK_STROBES_MAX_LANES,
    Math.floor(out.length / DOCK_STROBES_INSTANCE_FLOATS),
  );
  let count = 0;
  let approaching = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxLanes; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * DOCK_STROBES_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + DOCK_STROBES_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxLanes; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~52% of sectors carry an active runway approach strobe corridor (aligns with starship pads).
      const spawnU = hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 23));
      if (spawnU >= 0.52) continue;

      const jx = hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 41));
      const jy = hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 59));
      const padAbsS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
      const padU = (cu + 0.15 + jy * 0.7) * DOCK_STROBES_CELL_M;
      if (Math.abs(padU) > halfSafeW) continue;

      const yawRad = hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 97)) * Math.PI * 2;
      const fwdS = Math.cos(yawRad);
      const fwdU = Math.sin(yawRad);
      const laneLenM = 175 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 131)) * 95;
      const halfWidthM = 12.5 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 149)) * 4.5;

      // Reject any runway corridor touching an O'Neill Option B glass window strip.
      if (isDockStrobeLaneInOneillWindow(ring, padAbsS, fwdS, laneLenM, halfWidthM)) {
        continue;
      }

      // Check lateral strip boundary for entry gate too so lanes stay over habitable plains.
      const entryU = padU - fwdU * laneLenM;
      if (Math.abs(entryU) > halfSafeW + 18) continue;

      const padTs0 = Math.floor(padAbsS / TILE_BASE_M);
      const padSOffset = padAbsS - padTs0 * TILE_BASE_M;
      const ds = deltaAlong(cam.ts0, cam.s, padTs0, padSOffset, C);
      const du = padU - cam.u;
      // Midpoint of approach lane for frustum/distance checks so long lanes near camera never pop.
      const midDs = ds - fwdS * (laneLenM * 0.45);
      const midDu = du - fwdU * (laneLenM * 0.45);
      const horizSq = midDs * midDs + midDu * midDu;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 32_400) {
        const horiz = Math.sqrt(horizSq);
        if ((midDs * fwdViewS + midDu * fwdViewU) / horiz < coneCos) continue;
      }

      // Dry flat habitable terrain verification around touchdown pad and approach midpoint.
      const hPad = groundSampler(ring, padTs0, padSOffset, padU);
      if (!Number.isFinite(hPad) || hPad < 1.0 || hPad > maxAltM) continue;

      const hMid = sampleRawAt(
        ring,
        padAbsS - fwdS * (laneLenM * 0.5),
        padU - fwdU * (laneLenM * 0.5),
        C,
        groundSampler,
      );
      const hEntry = sampleRawAt(ring, padAbsS - fwdS * laneLenM, entryU, C, groundSampler);
      if (!Number.isFinite(hMid) || !Number.isFinite(hEntry)) continue;
      if (hMid < -0.5 || hEntry < -0.5) continue;

      const reliefPadM = Math.abs(hMid - hPad);
      if (reliefPadM > 28 && !capped) continue;

      const safeFloorH = Math.max(hPad, hMid * 0.85, hEntry * 0.45);
      const dh = safeFloorH + 14 - cam.h;
      const distSq = horizSq + dh * dh;
      if (distSq > maxDistSq) continue;

      const dist = Math.sqrt(distSq);
      const distFade = 1 - smoothstep(fadeStart, maxDist, dist);
      if (distFade <= 0.015) continue;

      const approachBoost = 1 - smoothstep(60, 420, dist);
      if (approachBoost > 0.05) approaching++;

      const lanePhase = hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 113));
      const palHash = hashDockStrobeCell(seedU32, cs, cu, 137);
      const palette = STROBE_PALETTES[palHash % STROBE_PALETTES.length] as StrobePalette;
      const padAltOffsetM = 5.5 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 163)) * 2.5;
      const endAltRaw = 32 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 179)) * 14;
      const endAltOffsetM = capped
        ? clamp(endAltRaw, padAltOffsetM + 8, Math.max(padAltOffsetM + 10, ring.radiusM * 0.14))
        : endAltRaw;
      const chevronSizeM = 5.2 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 193)) * 2.4;
      // Smooth WCAG-safe sequential runway cadence (< 1.0 Hz).
      const strobeRateHz = 0.68 + hashToUnit24(hashDockStrobeCell(seedU32, cs, cu, 211)) * 0.24;

      const o = count * DOCK_STROBES_INSTANCE_FLOATS;
      out[o] = ds;
      out[o + 1] = du;
      out[o + 2] = safeFloorH;
      out[o + 3] = yawRad;

      out[o + 4] = laneLenM;
      out[o + 5] = halfWidthM;
      out[o + 6] = distFade;
      out[o + 7] = lanePhase;

      out[o + 8] = endAltOffsetM;
      out[o + 9] = padAltOffsetM;
      out[o + 10] = chevronSizeM;
      out[o + 11] = approachBoost;

      out[o + 12] = palette.rgb[0];
      out[o + 13] = palette.rgb[1];
      out[o + 14] = palette.rgb[2];
      out[o + 15] = strobeRateHz;

      count++;
    }
  }

  if (outResult) {
    outResult.laneCount = count;
    outResult.approachingCount = approaching;
  }
  return count;
}
