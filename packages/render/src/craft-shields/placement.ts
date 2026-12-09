// Deterministic wrap-safe placement for No Man's Sky Starship Atmospheric Re-Entry Plasma
// & Hexagonal Deflector Shield Shimmer (`?flags=craft-shields`, order 413 = PASS_ORDER.clouds + 103).
// Populates atmospheric boost-dive patrol starship & flycycle re-entry shells plus reactive
// mounted player craft bow-shock canopy dome, with Option B glass window exclusion via
// `windowBandPairCount`, full 32-bit salted `mixHashU32` PRNG, and zero per-frame allocations.
import {
  absS,
  type CraftTelemetry,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating atmospheric re-entry plasma & hexagonal deflector shields (`?flags=craft-shields`). */
export const CRAFT_SHIELDS_FLAG = 'craft-shields';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 103 = 413` (cleanly disjoint from `411..412`
 * and strictly before `PASS_ORDER.resolve` 800).
 */
export const CRAFT_SHIELDS_PASS_ORDER = PASS_ORDER.clouds + 103; // 413

/** Nominal aerial patrol corridor grid spacing (metres) on open rings. */
export const CRAFT_SHIELDS_CELL_M = 1664;
/** Maximum visible re-entry plasma / deflector domes drawn in 1 single instanced draw call. */
export const CRAFT_SHIELDS_MAX_COUNT = 20;
/** Dome tessellation: 12 axial bow-to-wake stations x 8 closed azimuth facets x 6 verts = 576 verts/instance. */
export const CRAFT_SHIELDS_AXIAL_SEGS = 12;
export const CRAFT_SHIELDS_AZIMUTH_SEGS = 8;
export const CRAFT_SHIELDS_VERTS_PER_INSTANCE =
  CRAFT_SHIELDS_AXIAL_SEGS * CRAFT_SHIELDS_AZIMUTH_SEGS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const CRAFT_SHIELDS_INSTANCE_FLOATS = 16;
export const CRAFT_SHIELDS_INSTANCE_BYTES = CRAFT_SHIELDS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const CRAFT_SHIELDS_UNIFORM_FLOATS = 20;
export const CRAFT_SHIELDS_UNIFORM_BYTES = CRAFT_SHIELDS_UNIFORM_FLOATS * 4;
/** Minimum relative air density needed for atmospheric re-entry plasma heating. */
export const CRAFT_SHIELDS_MIN_DENSITY = 0.02;
/** Calm WCAG-safe peak premultiplied alpha cap. */
export const CRAFT_SHIELDS_MAX_ALPHA = 0.34;
/** Open-ring dive corridor altitude range (metres). */
export const CRAFT_SHIELDS_OPEN_MIN_ALT_M = 240;
export const CRAFT_SHIELDS_OPEN_MAX_ALT_M = 2800;
/** O'Neill capped cylinder altitude range (fraction of R). */
export const CRAFT_SHIELDS_ONEILL_MIN_ALT_FRAC = 0.1;
export const CRAFT_SHIELDS_ONEILL_MAX_ALT_FRAC = 0.4;
/** Deep underground floor threshold where aerial passes fast-skip cleanly. */
export const CRAFT_SHIELDS_UNDERGROUND_H_M = -12;

export type CraftShieldsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'no-shields'
  | 'zero-viewport';

export interface CraftShieldsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: CraftShieldsSkipReason;
  usedF16: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x6b2f9e17;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` sits inside (or within a `1.5%` angular safety margin of)
 * a transparent glass window strip on an Option B banded O'Neill cylinder (`windowBandPairCount >= 1`).
 */
export function isCraftShieldInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  if (!isCappedCylinder(ring)) return false;
  if (windowBandPairCount(ring) < 1) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
}

/**
 * Fast-skip gate guaranteeing `0` GPU work when inactive, vacuum (`density <= 0.02`),
 * wrecked, or deeply underground (`view.h < -12 m`).
 */
export function craftShieldsSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
  craftAirDensity?: number,
): CraftShieldsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const ringDensity = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(ringDensity) || ringDensity <= CRAFT_SHIELDS_MIN_DENSITY) return 'vacuum';
  if (
    typeof craftAirDensity === 'number' &&
    Number.isFinite(craftAirDensity) &&
    craftAirDensity <= CRAFT_SHIELDS_MIN_DENSITY
  ) {
    return 'vacuum';
  }
  const camH = view?.h;
  if (typeof camH === 'number' && Number.isFinite(camH) && camH < CRAFT_SHIELDS_UNDERGROUND_H_M) {
    return 'underground';
  }
  return 'ok';
}

export interface PackCraftShieldsOptions {
  /** Override minimum patrol distance (m). */
  readonly minDistM?: number;
  /** Override maximum patrol distance (m). */
  readonly maxDistM?: number;
  /** Override dive dome spawn probability (`0..1`). */
  readonly spawnChance?: number;
  /** Optional live mounted player `CraftTelemetry` for bow-shock shield dome. */
  readonly playerCraft?: Readonly<CraftTelemetry> | null;
}

/**
 * Deterministically packs up to `CRAFT_SHIELDS_MAX_COUNT` atmospheric re-entry plasma &
 * hexagonal deflector shield domes around `view` into `out` (zero heap allocations).
 *
 * - Slot `0` emits a subtle player bow-shock canopy deflector shell when `playerCraft.mounted` is active and boosting/supersonic.
 * - Concentric radial scan ensures 360-degree symmetrical coverage ahead, abeam, and behind camera.
 * - Strictly excludes Option B O'Neill glass window strips at nose, mid, and wake.
 * - Wraps time safely modulo `4096 s` (`f32` precision at high session timestamps).
 */
export function packCraftShieldsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackCraftShieldsOptions = {},
): number {
  const maxOut = Math.min(
    CRAFT_SHIELDS_MAX_COUNT,
    Math.floor(out.length / CRAFT_SHIELDS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  const craftAir = opts.playerCraft?.mounted ? opts.playerCraft.airDensity : undefined;
  if (craftShieldsSkipReason(ring, view, true, craftAir) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  const radiusM = ring.radiusM;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return 0;
  }

  const capped = isCappedCylinder(ring);
  const bandedOneill = capped && windowBandPairCount(ring) >= 1;
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.8 : halfW * 0.92;
  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camH = Number.isFinite(view.h) ? view.h : 0;
  const safeTime = Number.isFinite(animTimeS) ? floorMod(animTimeS, 4096) : 0;

  let count = 0;

  // Optional reactive player craft bow-shock & hex deflector canopy shield when mounted & fast.
  const pc = opts.playerCraft;
  if (pc?.mounted && count < maxOut) {
    const speed = Number.isFinite(pc.speedMps) ? pc.speedMps : 0;
    const machBlend = smoothstep(55, 220, speed);
    const heat = pc.boostActive ? Math.max(0.55, machBlend) : machBlend;
    if (heat > 0.04) {
      const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
      const pitch = Number.isFinite(view.pitch) ? clamp(view.pitch, -1.2, 1.2) : 0;
      const cp = Math.cos(pitch);
      const fwdS = Math.cos(yaw) * cp;
      const fwdU = Math.sin(yaw) * cp;
      const fwdH = Math.sin(pitch);

      // Lead vertex lies slightly ahead of camera eye along flight vector; plasma flows aft past canopy.
      const leadDist = pc.tier === 'flycycle' ? 14 : 22;
      const shellLen = pc.tier === 'flycycle' ? 16 : 24;
      const noseAbsS = floorMod(camAbsS + fwdS * leadDist, circM);
      const noseU = clamp(camU + fwdU * leadDist, -uLimit, uLimit);
      const noseBlocked = bandedOneill && isCraftShieldInOneillWindow(ring, noseAbsS);

      if (!noseBlocked) {
        const base = count * CRAFT_SHIELDS_INSTANCE_FLOATS;
        out[base] = wrapDeltaS(noseAbsS, camAbsS, circM);
        out[base + 1] = noseU - camU;
        out[base + 2] = camH + fwdH * leadDist;
        out[base + 3] = shellLen;
        // dir points nose -> tail (opposite forward flight direction so shock flares rearward)
        out[base + 4] = -fwdS;
        out[base + 5] = -fwdU;
        out[base + 6] = -fwdH;
        out[base + 7] = pc.tier === 'flycycle' ? 4.2 : 6.4;
        // pulse & heat weights
        out[base + 8] = heat;
        out[base + 9] = 0.35; // gentle peripheral canopy alpha multiplier
        out[base + 10] = 0.13;
        out[base + 11] = 2.6;
        out[base + 12] = clamp(pc.energy, 0, 1);
        out[base + 13] = 1; // isPlayerCanopy
        out[base + 14] = leadDist;
        out[base + 15] = 0;
        count++;
      }
    }
  }

  const nominalCell = capped
    ? Math.min(CRAFT_SHIELDS_CELL_M, Math.max(720, radiusM * 0.3))
    : CRAFT_SHIELDS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(260, radiusM * 0.09) : 220;
  const defaultMaxDist = capped ? Math.min(9500, radiusM * 1.9) : 11_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 60, 25_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 180, 35_000);
  const spawnChance = clamp(opts.spawnChance ?? 0.68, 0, 1);

  const minAltM = capped
    ? radiusM * CRAFT_SHIELDS_ONEILL_MIN_ALT_FRAC
    : CRAFT_SHIELDS_OPEN_MIN_ALT_M;
  const maxAltM = capped
    ? radiusM * CRAFT_SHIELDS_ONEILL_MAX_ALT_FRAC
    : CRAFT_SHIELDS_OPEN_MAX_ALT_M;

  const sSearchCells = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.round(camU / cellU);
  const maxUC = Math.ceil(uLimit / cellU);
  const uSearchCells = Math.min(maxUC + 1, Math.ceil(maxDistM / cellU) + 1);
  const uMinIdx = Math.max(-maxUC, camCellU - uSearchCells);
  const uMaxIdx = Math.min(maxUC, camCellU + uSearchCells);
  const seedLo = seedLow32(ring);
  const maxRing = Math.max(sSearchCells, uSearchCells);

  for (let ringStep = 0; ringStep <= maxRing && count < maxOut; ringStep++) {
    for (let di = -ringStep; di <= ringStep && count < maxOut; di++) {
      if (Math.abs(di) > sSearchCells) continue;
      const cellIdxS = floorMod(camCellS + di, cellsAround);
      for (let dU = -ringStep; dU <= ringStep && count < maxOut; dU++) {
        if (Math.max(Math.abs(di), Math.abs(dU)) !== ringStep) continue;
        const iu = camCellU + dU;
        if (iu < uMinIdx || iu > uMaxIdx) continue;

        const h0 = hashU32(cellIdxS, iu, seedLo);
        if (hashUnit(h0) > spawnChance) continue;

        const h1 = mixHashU32(h0, 1);
        const h2 = mixHashU32(h0, 2);
        const h3 = mixHashU32(h0, 3);
        const h4 = mixHashU32(h0, 4);
        const h5 = mixHashU32(h0, 5);
        const h6 = mixHashU32(h0, 6);
        const h7 = mixHashU32(h0, 7);
        const h8 = mixHashU32(h0, 8);
        const h9 = mixHashU32(h0, 9);
        const h10 = mixHashU32(h0, 10);

        const heading = hashUnit(h1) * Math.PI * 2;
        const divePitch = -(0.12 + 0.34 * hashUnit(h2));
        const cp = Math.cos(divePitch);
        const fwdS = Math.cos(heading) * cp;
        const fwdU = Math.sin(heading) * cp;
        const fwdH = Math.sin(divePitch);

        const speedMps = 120 + 210 * hashUnit(h3);
        const baseAbsS = (cellIdxS + 0.2 + 0.6 * hashUnit(h4)) * cellS;
        const patrolPeriodM = cellS * 0.65;
        const patrolStep = floorMod(safeTime * speedMps, patrolPeriodM) - patrolPeriodM * 0.5;
        const noseAbsS = floorMod(baseAbsS + fwdS * patrolStep * 0.35, circM);
        const noseU = clamp(
          (iu + (hashUnit(h5) - 0.5) * 0.72) * cellU + fwdU * patrolStep * 0.35,
          -uLimit,
          uLimit,
        );

        const shellLen = capped ? 72 + 56 * hashUnit(h6) : 140 + 120 * hashUnit(h6);
        const midAbsS = floorMod(noseAbsS - fwdS * (shellLen * 0.5), circM);
        const tailAbsS = floorMod(noseAbsS - fwdS * shellLen, circM);

        if (bandedOneill) {
          if (
            isCraftShieldInOneillWindow(ring, noseAbsS) ||
            isCraftShieldInOneillWindow(ring, midAbsS) ||
            isCraftShieldInOneillWindow(ring, tailAbsS)
          ) {
            continue;
          }
        }

        const noseDs = wrapDeltaS(noseAbsS, camAbsS, circM);
        const noseDu = noseU - camU;
        const altM = minAltM + (maxAltM - minAltM) * hashUnit(h7);
        const planarDist = Math.hypot(noseDs, noseDu);
        if (planarDist < minDistM || planarDist > maxDistM) continue;

        const shieldRadiusM = capped ? 24 + 18 * hashUnit(h8) : 44 + 36 * hashUnit(h8);
        const plasmaHeat = clamp(0.45 + 0.55 * hashUnit(h9), 0.35, 1);
        const phase01 = hashUnit(h10);
        const h11 = mixHashU32(h0, 11);
        const h12 = mixHashU32(h0, 12);
        const pulseRate = 2.2 + 2.6 * hashUnit(h11);
        const distFade = clamp(1 - smoothstep(maxDistM * 0.68, maxDistM, planarDist), 0.18, 1);
        const density = clamp(0.55 + 0.45 * hashUnit(h12), 0.4, 1) * distFade;

        const base = count * CRAFT_SHIELDS_INSTANCE_FLOATS;
        // noseAndLen: x = noseDs, y = noseDu, z = altM, w = shellLen
        out[base] = noseDs;
        out[base + 1] = noseDu;
        out[base + 2] = altM;
        out[base + 3] = shellLen;
        // dirAndRad: x = tailDirS, y = tailDirU, z = tailDirH, w = shieldRadiusM
        out[base + 4] = -fwdS;
        out[base + 5] = -fwdU;
        out[base + 6] = -fwdH;
        out[base + 7] = shieldRadiusM;
        // plasmaParams: x = plasmaHeat, y = density, z = phase01, w = pulseRate
        out[base + 8] = plasmaHeat;
        out[base + 9] = density;
        out[base + 10] = phase01;
        out[base + 11] = pulseRate;
        // extra: x = 0.7 (energy), y = 0 (ambient), z = planarDist, w = 0
        out[base + 12] = 0.7;
        out[base + 13] = 0;
        out[base + 14] = planarDist;
        out[base + 15] = 0;

        count++;
      }
    }
  }

  return count;
}
