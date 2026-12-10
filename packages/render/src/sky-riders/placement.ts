// Deterministic ring-seeded Niven-inspired feline sky-rider flycycle patrols (`?flags=sky-riders`,
// order 236). Scatters sweeping 3-to-5-craft V-formations of cat-folk sky-riders on luminescent
// swept-wing ring-flycycles cruising along ridges, arches, and coasts (42..260 m AGL, visible to
// 2.4 km). Wrap-safe across s = 0 / C, zero per-frame heap allocations, O'Neill radius & Option B
// window-strip safe, reducedMotion freeze-safe, and strict 0-draw fast-skip on airless/wrecked rings.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

export const SKY_RIDERS_FLAG = 'sky-riders';
/** Runs after hero-landmarks (234), before sky-flocks (238), groundcover (240) & sceneCopy (270). */
export const SKY_RIDERS_PASS_ORDER = PASS_ORDER.trees + 16; // 236
/** Hue-preserving linear HDR output ceiling matching `SR_MAX_HDR` in `sky-riders.wgsl`. */
export const SKY_RIDERS_MAX_HDR = 3.2;

export const SKY_RIDERS_CELL_M = 840;
export const SKY_RIDERS_DEFAULT_DRAW_DIST_M = 2_400;
export const SKY_RIDERS_FADE_START_FRAC = 0.8; // 1.92..2.40 km smooth IGN dither fade
export const SKY_RIDERS_MAX_CRAFT = 256;

/** 16 floats = 64 bytes per packed sky-rider flycycle instance (4 x vec4<f32>, 16B aligned). */
export const SKY_RIDER_INSTANCE_FLOATS = 16;
export const SKY_RIDER_INSTANCE_BYTES = SKY_RIDER_INSTANCE_FLOATS * 4;

/** 8 floats = 32 bytes per flycycle+rider vertex (pos+partMask, normal+materialBand). */
export const SKY_RIDER_VERTEX_FLOATS = 8;
export const SKY_RIDER_VERTEX_BYTES = SKY_RIDER_VERTEX_FLOATS * 4;

export type SkyRiderGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface SkyRidersPackScratch {
  readonly instances: Float32Array;
}

export interface SkyRidersPassStats {
  lastVisibleCount: number;
  lastPatrolCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
}

export function createSkyRidersPackScratch(
  maxCraft: number = SKY_RIDERS_MAX_CRAFT,
): SkyRidersPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxCraft) * SKY_RIDER_INSTANCE_FLOATS),
  };
}

export function hashRiderU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function riderRingSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashRiderU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashRiderU32(n >>> 0);
}

export function hashPatrolCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashRiderU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashRiderToUnit(h: number): number {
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
 * Overflow-safe wrapped along-ring coordinate in `[0, circM)`.
 * Avoids `pos.ts0 * TILE_BASE_M` float64 overflow when `ts0` is near `1e305`.
 */
export function wrapSkyRidersAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  const wrappedTile = floorMod(pos.ts0, tilesPerCirc);
  const wrappedS = floorMod(pos.s, circM);
  const absS = floorMod(wrappedTile * TILE_BASE_M + wrappedS, circM);
  return absS === 0 ? 0 : absS;
}

/** Overflow-safe shortest signed along-ring delta `toAbsS - fromAbsS` in `[-circM/2, circM/2]`. */
export function safeSkyRidersDeltaS(fromAbsS: number, toAbsS: number, circM: number): number {
  if (
    !Number.isFinite(fromAbsS) ||
    !Number.isFinite(toAbsS) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return Number.NaN;
  }
  let d = floorMod(toAbsS - fromAbsS, circM);
  if (d > circM * 0.5) d -= circM;
  return d === 0 ? 0 : d;
}

/**
 * Pure fast-skip gate: returns `'uninhabitable'` on airless worlds (`density <= 0.05`),
 * wrecked worlds (`condition === 'wrecked'`), or invalid rings so `SkyRidersPass` issues
 * zero draw calls. Active across daylight, dusk, and night (luminescent drive chevrons).
 */
export function skyRidersSkipReason(ring: RingSpec | null | undefined): 'none' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.05) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  return 'none';
}

interface PatrolLivery {
  readonly hull: readonly [number, number, number];
  readonly glow: readonly [number, number, number];
  readonly cloakSlot: number; // 0..1 normalized cloak palette selector
}

// Crisp linear-RGB ringworld patrol squad liveries (metallic hull + luminescent plasma drive glow).
const PATROL_LIVERIES: readonly PatrolLivery[] = [
  // Solar-Brass Scout Wing (burnished bronze hull, electric cyan plasma vanes, crimson cloak)
  { hull: [0.46, 0.34, 0.2], glow: [0.24, 0.92, 1.35], cloakSlot: 0.0 },
  // Arch-Warden Silver Wing (titanium pearl hull, warm solar-gold plasma vanes, indigo cloak)
  { hull: [0.56, 0.58, 0.62], glow: [1.35, 0.86, 0.24], cloakSlot: 0.33 },
  // Coast-Skimmer Cobalt Wing (deep slate-blue hull, emerald-teal plasma vanes, saffron cloak)
  { hull: [0.22, 0.32, 0.44], glow: [0.26, 1.25, 0.88], cloakSlot: 0.67 },
  // Ridge-Hunter Obsidian Wing (obsidian-crimson hull, amber-coral plasma vanes, ivory cloak)
  { hull: [0.28, 0.21, 0.22], glow: [1.32, 0.48, 0.22], cloakSlot: 1.0 },
];

export interface SkyRidersPackResult {
  craftCount: number;
  patrolCount: number;
}

/**
 * Deterministically evaluates & packs up to `SKY_RIDERS_MAX_CRAFT` cat-folk sky-riders cruising
 * in 3-to-5-craft V-formations along ring ridges, arches, and coasts within `drawDistanceM`
 * around `cam`. Zero heap allocations per call when `outResult` is reused.
 * Pass `patrolTimeS = 0` under `reducedMotion` to freeze every formation cleanly.
 */
export function packSkyRidersInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  patrolTimeS: number,
  scratch: SkyRidersPackScratch,
  groundSampler: SkyRiderGroundSampler = syntheticHeightAt,
  outResult?: SkyRidersPackResult,
): number {
  if (outResult) {
    outResult.craftCount = 0;
    outResult.patrolCount = 0;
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
    ? clamp(drawDistanceM, 300, 4_500)
    : SKY_RIDERS_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * SKY_RIDERS_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / SKY_RIDERS_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = riderRingSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxPatrolAltM = isCylinder ? Math.min(340, Math.max(75, ring.radiusM * 0.36)) : 340;
  const halfSafeW = W * 0.44;
  const safeTime = Number.isFinite(patrolTimeS) ? patrolTimeS : 0;

  const camAbsS = wrapSkyRidersAbsS(cam, C);
  if (!Number.isFinite(camAbsS)) return 0;
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / SKY_RIDERS_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / SKY_RIDERS_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.42));

  const out = scratch.instances;
  const maxCraft = Math.floor(out.length / SKY_RIDER_INSTANCE_FLOATS);
  let count = 0;
  let patrols = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxCraft; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * SKY_RIDERS_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + SKY_RIDERS_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxCraft; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~44% of 840 m sectors host a cruising 3-to-5-craft sky-rider patrol formation.
      const spawnU = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 19));
      if (spawnU >= 0.44) continue;

      const jx = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 37));
      const jy = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 53));
      const centerS = floorMod((cs + 0.16 + jx * 0.68) * actualCellS, C);
      const centerU = (cu + 0.16 + jy * 0.68) * SKY_RIDERS_CELL_M;
      if (Math.abs(centerU) > halfSafeW) continue;

      // Exclude O'Neill Option B glass window strips so patrols cruise strictly over land strips.
      if (isOneillWindowStrip(ring, centerS / C)) continue;

      const cDs = safeSkyRidersDeltaS(camAbsS, centerS, C);
      const cDu = centerU - cam.u;
      const cHorizSq = cDs * cDs + cDu * cDu;
      if (cHorizSq > (maxDist + 320) * (maxDist + 320)) continue;

      // Sweeping elliptic patrol loop aligned along ridges / coastal contours.
      const loopAxisYaw = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 71)) * Math.PI;
      const cosAxis = Math.cos(loopAxisYaw);
      const sinAxis = Math.sin(loopAxisYaw);
      const radiusA = 140 + hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 89)) * 130; // 140..270 m
      const radiusB = 75 + hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 103)) * 85; // 75..160 m
      const loopDir = (hashPatrolCell(seedU32, cs, cu, 113) & 1) === 0 ? 1 : -1;
      const cruiseSpeedMps = 28 + hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 131)) * 18; // 28..46 m/s
      const avgRadius = 0.5 * (radiusA + radiusB);
      const omega = (cruiseSpeedMps / avgRadius) * loopDir;
      const phase0 = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 149)) * Math.PI * 2;

      const theta = phase0 + safeTime * omega;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Leader position & velocity on rotated elliptic patrol track.
      const localX = radiusA * cosT;
      const localY = radiusB * sinT;
      const offS = localX * cosAxis - localY * sinAxis;
      const offU = localX * sinAxis + localY * cosAxis;

      const vxLocal = -radiusA * sinT * omega;
      const vyLocal = radiusB * cosT * omega;
      const velS = vxLocal * cosAxis - vyLocal * sinAxis;
      const velU = vxLocal * sinAxis + vyLocal * cosAxis;
      const speed = Math.hypot(velS, velU);
      const leadFwdS = speed > 1e-4 ? velS / speed : 1;
      const leadFwdU = speed > 1e-4 ? velU / speed : 0;
      const leadRightS = -leadFwdU;
      const leadRightU = leadFwdS;
      const leadYaw = Math.atan2(leadFwdU, leadFwdS);

      // Analytical curvature & bank roll into the sweeping patrol turn.
      const axLocal = -radiusA * cosT * omega * omega;
      const ayLocal = -radiusB * sinT * omega * omega;
      const accS = axLocal * cosAxis - ayLocal * sinAxis;
      const accU = axLocal * sinAxis + ayLocal * cosAxis;
      const latAcc = accS * leadRightS + accU * leadRightU;
      const bankRoll = clamp(-latAcc * 0.038, -0.52, 0.52);

      const leadDs = cDs + offS;
      const leadDu = cDu + offU;
      const leadHorizSq = leadDs * leadDs + leadDu * leadDu;
      if (leadHorizSq > (maxDist + 60) * (maxDist + 60)) continue;

      if (leadHorizSq > 32_400) {
        const leadHoriz = Math.sqrt(leadHorizSq);
        if ((leadDs * fwdS + leadDu * fwdU) / leadHoriz < coneCos) continue;
      }

      const leadAbsS = floorMod(centerS + offS, C);
      const leadAbsU = centerU + offU;
      if (Math.abs(leadAbsU) > halfSafeW) continue;
      if (isOneillWindowStrip(ring, leadAbsS / C)) continue;

      const lTs0 = Math.floor(leadAbsS / TILE_BASE_M);
      const lS = leadAbsS - lTs0 * TILE_BASE_M;
      const rawGroundH = groundSampler(ring, lTs0, lS, leadAbsU);
      const baseGroundH = Number.isFinite(rawGroundH) ? Math.max(0, rawGroundH) : 0;

      // Gentle ridge-following altitude wave (42..260 m AGL, capped safely for O'Neill cylinders).
      const altU = hashRiderToUnit(hashPatrolCell(seedU32, cs, cu, 167));
      const aglBase = 42 + altU * Math.max(35, Math.min(218, maxPatrolAltM - 42));
      const undulationM = Math.sin(theta * 2.0 + 0.7) * 9.0;
      const dUndulationDt = Math.cos(theta * 2.0 + 0.7) * 18.0 * omega;
      const leadH = clamp(baseGroundH + aglBase + undulationM, 42, maxPatrolAltM);
      const leadPitch = clamp(Math.atan2(dUndulationDt, Math.max(12, speed)), -0.24, 0.24);

      const liveryHash = hashPatrolCell(seedU32, cs, cu, 191);
      const livery = PATROL_LIVERIES[liveryHash % PATROL_LIVERIES.length] as PatrolLivery;
      // Deterministic 3-to-5-craft V-formation per patrol.
      const craftCount = 3 + (hashPatrolCell(seedU32, cs, cu, 211) % 3);
      let patrolEmitted = 0;

      for (let slot = 0; slot < craftCount && count < maxCraft; slot++) {
        const rank = slot === 0 ? 0 : Math.floor((slot + 1) / 2);
        const wingSide = slot === 0 ? 0 : (slot & 1) === 1 ? -1 : 1;

        const hSlot = hashPatrolCell(seedU32, cs, cu, 251 + slot * 29);
        const slotUnit = hashRiderToUnit(hSlot);

        // Tight staggered V-echelon formation offsets behind the leader.
        const swayFwd = safeTime === 0 ? 0 : Math.sin(safeTime * 1.15 + slot * 2.13) * 0.55;
        const swayLat = safeTime === 0 ? 0 : Math.cos(safeTime * 0.92 + slot * 1.71) * 0.45;
        const swayAlt = safeTime === 0 ? 0 : Math.sin(safeTime * 1.4 + slot * 2.41) * 0.35;

        const backM = rank * 11.5 + swayFwd;
        const latM = wingSide * rank * 9.2 + swayLat;
        const craftDs = leadDs - leadFwdS * backM + leadRightS * latM;
        const craftDu = leadDu - leadFwdU * backM + leadRightU * latM;

        const craftAbsS = floorMod(leadAbsS - leadFwdS * backM + leadRightS * latM, C);
        if (isOneillWindowStrip(ring, craftAbsS / C)) continue;

        const craftH = clamp(leadH + rank * 1.5 + swayAlt, 40, maxPatrolAltM);
        const dh = craftH - cam.h;
        const distSq = craftDs * craftDs + craftDu * craftDu + dh * dh;
        if (distSq > maxDistSq) continue;

        const dist = Math.sqrt(distSq);
        const distFade = 1 - smoothstep(fadeStart, maxDist, dist);
        if (distFade <= 0.015) continue;

        const scaleM = (slot === 0 ? 4.95 : 4.45) + (slotUnit - 0.5) * 0.4;
        const craftBank = bankRoll + (safeTime === 0 ? 0 : swayLat * 0.09);

        const o = count * SKY_RIDER_INSTANCE_FLOATS;
        out[o] = craftDs;
        out[o + 1] = craftDu;
        out[o + 2] = craftH;
        out[o + 3] = scaleM;

        out[o + 4] = leadYaw;
        out[o + 5] = craftBank;
        out[o + 6] = leadPitch;
        out[o + 7] = distFade;

        const tintVar = 0.92 + 0.16 * slotUnit;
        out[o + 8] = livery.hull[0] * tintVar;
        out[o + 9] = livery.hull[1] * tintVar;
        out[o + 10] = livery.hull[2] * tintVar;
        out[o + 11] = slotUnit;

        out[o + 12] = livery.glow[0];
        out[o + 13] = livery.glow[1];
        out[o + 14] = livery.glow[2];
        out[o + 15] = livery.cloakSlot;

        count++;
        patrolEmitted++;
      }

      if (patrolEmitted > 0) patrols++;
    }
  }

  if (outResult) {
    outResult.craftCount = count;
    outResult.patrolCount = patrols;
  }
  return count;
}
