// Deterministic ring-seeded nocturnal settlement clusters, coastal harbor lights & ridgeway
// lanterns (`?flags=habitat-lights`, order 292). Zero per-frame heap allocations, wrap-safe
// across s = 0 / C on both open Ringworlds and O'Neill Cylinders, and strictly excludes
// O'Neill Option B window strips (`bands >= 2`) via `isOneillWindowStrip`.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

export const HABITAT_LIGHTS_FLAG = 'habitat-lights';
/** Runs after water (280) and shore-glow (290), strictly before atmosphere (300). */
export const HABITAT_LIGHTS_PASS_ORDER = PASS_ORDER.water + 12; // 292

export const HABITAT_LIGHT_CELL_M = 896;
export const HABITAT_LIGHT_DEFAULT_DRAW_DIST_M = 8_000;
export const HABITAT_LIGHT_FADE_START_FRAC = 0.8125; // 6.5 km fade start at 8.0 km max range
export const HABITAT_LIGHT_MAX_VISIBLE = 512;
export const HABITAT_LIGHT_DAYLIGHT_SKIP_SUN_VIS = 0.35;

/** 8 floats = 32 bytes per packed instanced nocturnal light (2 x vec4<f32>). */
export const HABITAT_LIGHT_INSTANCE_FLOATS = 8;
export const HABITAT_LIGHT_INSTANCE_BYTES = HABITAT_LIGHT_INSTANCE_FLOATS * 4;

export type HabitatLightGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface HabitatLightsPackScratch {
  readonly instances: Float32Array;
}

export interface HabitatLightsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'daylight' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

export function createHabitatLightsPackScratch(
  maxVisible: number = HABITAT_LIGHT_MAX_VISIBLE,
): HabitatLightsPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxVisible) * HABITAT_LIGHT_INSTANCE_FLOATS),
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

export function hashLightCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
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
 * Pure fast-skip gate: returns the skip reason when nocturnal settlement lights should issue
 * `0` draw calls (bright daylight `sunVis > 0.35`, airless vacuum `density <= 0.01`, or
 * wrecked/barren worlds).
 */
export function habitatLightsSkipReason(
  ring: RingSpec | null | undefined,
  sunVis: number,
): 'none' | 'daylight' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.01) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  if (ring.oceanFraction <= 0.005 && density < 0.08) {
    return 'uninhabitable';
  }
  if (!Number.isFinite(sunVis) || sunVis > HABITAT_LIGHT_DAYLIGHT_SKIP_SUN_VIS) {
    return 'daylight';
  }
  return 'none';
}

/** Smooth dusk/night/totality illumination envelope in `[0, 1]` (`0` above `sunVis = 0.35`). */
export function computeNightLightGain(sunVis: number): number {
  if (!Number.isFinite(sunVis) || sunVis >= HABITAT_LIGHT_DAYLIGHT_SKIP_SUN_VIS) return 0;
  return 1.0 - smoothstep(0.04, HABITAT_LIGHT_DAYLIGHT_SKIP_SUN_VIS, Math.max(0, sunVis));
}

// Warm architectural sodium-amber, hearth-gold & harbor-lantern palettes (strictly linear R > G > B).
const LAMP_PALETTES: readonly (readonly [number, number, number])[] = [
  [1.0, 0.62, 0.21], // warm sodium amber streetlamp
  [1.0, 0.72, 0.31], // golden habitation window glow
  [0.98, 0.52, 0.16], // deep harbor dock lantern
  [1.0, 0.68, 0.26], // warm ridgeway trailhead beacon
];

/**
 * Returns the number of alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (normalizes explicit even/odd `bands >= 2` and omitted `bands` on `generator: 'oneill-banded-v1'`
 * to `3` pairs; returns `0` for Option A `bands: 1` and open rings).
 */
export function habitatLightsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/** True when circumferential fraction `sNorm` falls on an O'Neill Option B glass bay or seam margin. */
export function isHabitatLightSNormInOneillWindow(
  ring: RingSpec | null | undefined,
  sNorm: number,
): boolean {
  if (!Number.isFinite(sNorm)) return false;
  const pairs = habitatLightsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/**
 * Checks whether a world circumferential coordinate `worldS` lies inside (or within a small
 * safety margin of) an O'Neill Option B window strip (`ends === 'caps'` with Option B bands).
 */
export function isExcludedWindowStrip(ring: RingSpec, worldS: number, marginM = 28): boolean {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return true;
  if (habitatLightsOneillBandPairCount(ring) <= 0) return false;
  const sNorm = floorMod(worldS, C) / C;
  if (isHabitatLightSNormInOneillWindow(ring, sNorm)) return true;
  if (marginM > 0) {
    const dNorm = marginM / C;
    if (
      isHabitatLightSNormInOneillWindow(ring, sNorm + dNorm) ||
      isHabitatLightSNormInOneillWindow(ring, sNorm - dNorm)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-tile wrap-safe `RingPos` helper (`ts0 * TILE_BASE_M + s`) checking whether a settlement
 * light position overlaps an O'Neill Option B glass window strip or seam margin.
 */
export function isHabitatLightPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  marginM = 28,
): boolean {
  if (!ring || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  return isExcludedWindowStrip(ring, pos.ts0 * TILE_BASE_M + pos.s, marginM);
}

/**
 * Deterministically evaluates & packs up to `HABITAT_LIGHT_MAX_VISIBLE` nocturnal settlement
 * cluster lamps, coastal harbor lights, and ridgeway lanterns within `drawDistanceM` (default
 * 8 km) around `cam`. Zero heap allocations per call.
 */
export function packHabitatLightsInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: HabitatLightsPackScratch,
  groundSampler: HabitatLightGroundSampler = syntheticHeightAt,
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
    ? Math.max(400, Math.min(12_000, drawDistanceM))
    : HABITAT_LIGHT_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * HABITAT_LIGHT_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / HABITAT_LIGHT_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(40, ring.radiusM * 0.36) : 520;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / HABITAT_LIGHT_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / HABITAT_LIGHT_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.35));

  const out = scratch.instances;
  const maxVisible = Math.floor(out.length / HABITAT_LIGHT_INSTANCE_FLOATS);
  let count = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxVisible; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * HABITAT_LIGHT_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + HABITAT_LIGHT_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxVisible; dsCell++) {
      // Prevent double-visiting wrapped cells on compact cylinders where 2*radiusS >= cellsAround.
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~22% of 896 m cells host a nocturnal settlement cluster, coastal harbor, or ridgeway trail.
      const spawnU = hashToUnit(hashLightCell(seedU32, cs, cu, 13));
      if (spawnU >= 0.22) continue;

      const jx = hashToUnit(hashLightCell(seedU32, cs, cu, 29));
      const jy = hashToUnit(hashLightCell(seedU32, cs, cu, 43));
      const centerS = floorMod((cs + 0.14 + jx * 0.72) * actualCellS, C);
      const centerU = (cu + 0.14 + jy * 0.72) * HABITAT_LIGHT_CELL_M;
      if (Math.abs(centerU) > halfSafeW) continue;

      // Strict O'Neill Option B window-strip exclusion before sampling terrain.
      if (isExcludedWindowStrip(ring, centerS, 95)) continue;

      const cTs0 = Math.floor(centerS / TILE_BASE_M);
      const cS = centerS - cTs0 * TILE_BASE_M;
      const cDs = deltaAlong(cam.ts0, cam.s, cTs0, cS, C);
      const cDu = centerU - cam.u;
      const cHorizSq = cDs * cDs + cDu * cDu;
      if (cHorizSq > (maxDist + 160) * (maxDist + 160)) continue;

      if (cHorizSq > 25_600) {
        const cHoriz = Math.sqrt(cHorizSq);
        if ((cDs * fwdS + cDu * fwdU) / cHoriz < coneCos) continue;
      }

      const centerH = groundSampler(ring, cTs0, cS, centerU);
      if (!Number.isFinite(centerH) || centerH <= 1.2 || centerH > maxAllowedH) continue;

      const hN = groundSampler(ring, cTs0, cS + 28, centerU);
      const hS = groundSampler(ring, cTs0, cS - 28, centerU);
      const hE = groundSampler(ring, cTs0, cS, centerU + 28);
      const hW = groundSampler(ring, cTs0, cS, centerU - 28);
      const maxSlope = Math.max(Math.abs(hN - hS) * (1 / 56), Math.abs(hE - hW) * (1 / 56));
      if (maxSlope > 0.58) continue;

      // Classify cluster archetype: 0 = coastal harbor, 1 = valley/basin town, 2 = ridgeway lanterns.
      let clusterKind: 0 | 1 | 2;
      if (centerH <= 22.0 && maxSlope <= 0.34) {
        clusterKind = 0; // coastal harbor cove
      } else if (centerH <= 165.0 && maxSlope <= 0.28) {
        clusterKind = 1; // flat valley basin settlement
      } else {
        clusterKind = 2; // sparse ridgeway lantern trail
      }

      const lampCountHash = hashLightCell(seedU32, cs, cu, 61);
      const lampCount =
        clusterKind === 0
          ? 10 + (lampCountHash % 7) // 10..16 coastal harbor lamps
          : clusterKind === 1
            ? 9 + (lampCountHash % 8) // 9..16 basin town lights
            : 4 + (lampCountHash % 4); // 4..7 ridgeway trail lanterns

      const spreadM = clusterKind === 0 ? 135 : clusterKind === 1 ? 155 : 110;
      const trailYaw = hashToUnit(hashLightCell(seedU32, cs, cu, 79)) * Math.PI * 2;
      const cosTrail = Math.cos(trailYaw);
      const sinTrail = Math.sin(trailYaw);

      for (let i = 0; i < lampCount && count < maxVisible; i++) {
        const h1 = hashLightCell(seedU32, cs, cu, 101 + i * 17);
        const h2 = hashLightCell(seedU32, cs, cu, 103 + i * 17);
        const h3 = hashLightCell(seedU32, cs, cu, 107 + i * 17);
        const u1 = hashToUnit(h1);
        const u2 = hashToUnit(h2);
        const u3 = hashToUnit(h3);

        let offS: number;
        let offU: number;
        if (clusterKind === 2) {
          // Winding ridgeway lantern line along local trail axis.
          const along = (i / Math.max(1, lampCount - 1) - 0.5) * spreadM * 1.7;
          const wiggle = (u1 - 0.5) * 26.0;
          offS = along * cosTrail - wiggle * sinTrail;
          offU = along * sinTrail + wiggle * cosTrail;
        } else {
          // Organic clustered town / harbor ring distribution (denser toward town square / quay).
          const ang = u1 * Math.PI * 2;
          const r = Math.sqrt(u2) * spreadM;
          offS = Math.cos(ang) * r;
          offU = Math.sin(ang) * r;
        }

        const lampS = floorMod(centerS + offS, C);
        const lampU = centerU + offU;
        if (Math.abs(lampU) > halfSafeW) continue;
        // Double-check every individual lamp stays strictly off O'Neill Option B window strips!
        if (isExcludedWindowStrip(ring, lampS, 16)) continue;

        const lTs0 = Math.floor(lampS / TILE_BASE_M);
        const lS = lampS - lTs0 * TILE_BASE_M;
        const lampGroundH = groundSampler(ring, lTs0, lS, lampU);
        if (!Number.isFinite(lampGroundH) || lampGroundH <= 0.6 || lampGroundH > maxAllowedH) {
          continue;
        }

        const ds = deltaAlong(cam.ts0, cam.s, lTs0, lS, C);
        const du = lampU - cam.u;
        const dh = lampGroundH + 3.6 - cam.h;
        const dist3dSq = ds * ds + du * du + dh * dh;
        if (dist3dSq > maxDistSq) continue;

        const dist3d = Math.sqrt(dist3dSq);
        const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
        if (distFade <= 0.015) continue;

        const palIdx =
          clusterKind === 0
            ? i === 0
              ? 2
              : h3 % 3
            : clusterKind === 2
              ? 3
              : h3 % LAMP_PALETTES.length;
        const pal = LAMP_PALETTES[palIdx] as readonly [number, number, number];
        const isBeacon = i === 0 && (clusterKind === 0 || clusterKind === 2);
        const radiusM = isBeacon ? 4.4 + u3 * 1.4 : 2.1 + u3 * 1.7;
        const heightOffsetM = isBeacon ? 6.8 : 2.6 + u2 * 3.4;
        const intensity = (isBeacon ? 1.55 : 0.78 + u3 * 0.52) * distFade;
        // Pack warm RGB + twinkle seedPhase cleanly into 2 x vec4<f32> (32 bytes).
        const o = count * HABITAT_LIGHT_INSTANCE_FLOATS;
        out[o] = ds;
        out[o + 1] = du;
        out[o + 2] = lampGroundH + heightOffsetM;
        out[o + 3] = radiusM;
        out[o + 4] = pal[0] * intensity;
        out[o + 5] = pal[1] * intensity;
        out[o + 6] = pal[2] * intensity;
        out[o + 7] = hashToUnit(hashU32(h3 ^ 0x6c8e9cf5));
        count++;
      }
    }
  }

  return count;
}
