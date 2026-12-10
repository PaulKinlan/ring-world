// Deterministic craft wingtip slipstream & Mach boost shock ring GPU packer
// (`?flags=craft-slipstream`, order 346, Refs #736). Zero GPU API dependencies.
import {
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';

export const CRAFT_SLIPSTREAM_FLAG = 'craft-slipstream';
export const CRAFT_SLIPSTREAM_PASS_ORDER = PASS_ORDER.clouds + 36; // 346, < PASS_ORDER.resolve (800)
export const MAX_SLIPSTREAM_NODES = 16;
export const SLIPSTREAM_ELEMENTS_PER_NODE = 3; // 0: left wingtip, 1: right wingtip, 2: Mach shock ring
export const CRAFT_SLIPSTREAM_MIN_SPEED_MPS = 1.5;
export const CRAFT_SLIPSTREAM_WCAG_MAX_SHIMMER_HZ = 0.3;
export const CRAFT_SLIPSTREAM_MAX_HDR = 2.5;
export const CRAFT_SLIPSTREAM_UNIFORM_FLOATS = 12; // 48 bytes (info, craftMeta, tint)
export const CRAFT_SLIPSTREAM_UNIFORM_BYTES = CRAFT_SLIPSTREAM_UNIFORM_FLOATS * 4;
export const CRAFT_SLIPSTREAM_FLOATS_PER_NODE = 8; // 32 bytes (2 x vec4f)
export const CRAFT_SLIPSTREAM_STORAGE_FLOATS =
  MAX_SLIPSTREAM_NODES * CRAFT_SLIPSTREAM_FLOATS_PER_NODE;
export const CRAFT_SLIPSTREAM_STORAGE_BYTES = CRAFT_SLIPSTREAM_STORAGE_FLOATS * 4;

export type SlipstreamCraftTier = 'none' | 'suit' | 'flycycle' | 'ship';

export interface SlipstreamNodeRenderInput {
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly rollRad: number;
  readonly widthM: number;
  readonly lengthM: number;
  readonly intensity: number;
  readonly boostFactor: number;
}

export interface SlipstreamCraftInput {
  readonly tier: SlipstreamCraftTier;
  readonly speedMps: number;
  readonly boostActive: boolean;
}

const TIER_ID_MAP: Readonly<Record<SlipstreamCraftTier, number>> = {
  none: 0,
  suit: 1,
  flycycle: 2,
  ship: 3,
};

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

export function slipstreamTierToId(tier: unknown): number {
  if (typeof tier === 'string' && Object.hasOwn(TIER_ID_MAP, tier)) {
    return TIER_ID_MAP[tier as SlipstreamCraftTier];
  }
  return 0;
}

export type CraftSlipstreamSkipReason = 'ok' | 'empty' | 'stationary' | 'vacuum' | 'invalid';

export interface CraftSlipstreamPackResult {
  readonly instances: number;
  readonly reason: CraftSlipstreamSkipReason;
}

export interface MutableCraftSlipstreamPackResult {
  instances: number;
  reason: CraftSlipstreamSkipReason;
}

function writeSlipstreamResult(
  out: MutableCraftSlipstreamPackResult | undefined,
  instances: number,
  reason: CraftSlipstreamSkipReason,
): CraftSlipstreamPackResult {
  if (out) {
    out.instances = instances;
    out.reason = reason;
    return out;
  }
  return { instances, reason };
}

/**
 * Overflow-safe wrapped shortest circumferential delta `to - from` in `[-circM/2, circM/2)`.
 * Uses exact `deltaPosS` on canonical quantised rings and falls back to modular `TILE_BASE_M`
 * arithmetic for non-quantised circumferences or huge `ts0` values (`1e305`).
 */
export function safeSlipstreamDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circM: number,
): number {
  if (!(circM > 0) || !Number.isFinite(circM)) return Number.NaN;
  const maxSafeTile = 1e12;
  if (Math.abs(from.ts0) <= maxSafeTile && Math.abs(to.ts0) <= maxSafeTile) {
    try {
      const exact = deltaPosS(from, to, circM);
      if (Number.isFinite(exact)) return exact;
    } catch {
      // Fall through to modular fallback for non-quantised cylinder circumferences.
    }
  }
  const tilesPerWrap = circM / TILE_BASE_M;
  if (!(tilesPerWrap > 0) || !Number.isFinite(tilesPerWrap)) return Number.NaN;
  const aAbs = floorMod(
    floorMod(from.ts0, tilesPerWrap) * TILE_BASE_M + floorMod(from.s, circM),
    circM,
  );
  const bAbs = floorMod(
    floorMod(to.ts0, tilesPerWrap) * TILE_BASE_M + floorMod(to.s, circM),
    circM,
  );
  return floorMod(bAbs - aAbs + circM * 0.5, circM) - circM * 0.5;
}

/**
 * Wraps and packs up to `MAX_SLIPSTREAM_NODES` wingtip slipstream & Mach shock-ring nodes using
 * `safeSlipstreamDeltaS` and `cylinderCamRelPos` without allocating any per-frame heap objects
 * when `resultOut` is supplied.
 */
export function packCraftSlipstreamInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  nodes: readonly SlipstreamNodeRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  craft: Readonly<SlipstreamCraftInput>,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: MutableCraftSlipstreamPackResult,
): CraftSlipstreamPackResult {
  if (
    !uniformOut ||
    uniformOut.length < CRAFT_SLIPSTREAM_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < CRAFT_SLIPSTREAM_STORAGE_FLOATS
  ) {
    return writeSlipstreamResult(resultOut, 0, 'invalid');
  }

  const speedMps = clamp(craft?.speedMps ?? 0, 0, 12000);
  const tierId = slipstreamTierToId(craft?.tier);
  if (tierId === 0 || speedMps < CRAFT_SLIPSTREAM_MIN_SPEED_MPS) {
    return writeSlipstreamResult(resultOut, 0, 'stationary');
  }

  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005 && !craft?.boostActive) {
    return writeSlipstreamResult(resultOut, 0, 'vacuum');
  }

  if (!Array.isArray(nodes) || nodes.length === 0) {
    return writeSlipstreamResult(resultOut, 0, 'empty');
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return writeSlipstreamResult(resultOut, 0, 'invalid');
  }

  const camH = cleanFinite(viewPos.h, 0);
  const maxViewDistM = 4500;

  let count = 0;
  for (let i = 0; i < nodes.length && count < MAX_SLIPSTREAM_NODES; i++) {
    const item = nodes[i];
    if (!item?.pos) continue;
    const p = item.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      continue;
    }

    const ds = safeSlipstreamDeltaS(viewPos, p, circM);
    const du = p.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const h = cleanFinite(p.h, 0);
    const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const dist = Math.hypot(rel[0], rel[1], rel[2]);
    if (!Number.isFinite(dist) || dist > maxViewDistM) continue;

    const vx = cleanFinite(item.velS, 1);
    const vy = cleanFinite(item.velU, 0);
    const vz = cleanFinite(item.velH, 0);
    const vLen = Math.hypot(vx, vy, vz);
    if (!Number.isFinite(vLen) || vLen <= 0.1) continue;

    const invV = 1 / vLen;
    const dirS = vx * invV;
    const dirU = vy * invV;
    const dirH = vz * invV;

    const widthM = clamp(item.widthM, 0.5, 48);
    const lengthM = clamp(item.lengthM, 4, 400);
    const intensity = clamp(item.intensity, 0, 1.5);
    if (intensity <= 0.02) continue;
    const boostFactor = clamp(item.boostFactor, 0, 1.5);
    const rollRad = clamp(item.rollRad, -1.4, 1.4);

    // Encode unit direction cleanly inside vel + packed metadata:
    // vec4[0]: (ds, du, h, widthM)
    // vec4[1]: (dirAngleYawOrVelS = dirS, dirU, dirH, packedMeta) -> store lengthM, intensity, boost, roll?
    // Keep 3D unit velocity in first 3 floats via packed octahedral or direct vec4 pair cleanly:
    // Actually encode lengthM * sign or reserve vec4[1] = (dirS * lengthM, dirU * lengthM, dirH * lengthM, intensity + boost? ) -> even cleaner: pass boost & roll cleanly in uniform/storage!
    const base = count * CRAFT_SLIPSTREAM_FLOATS_PER_NODE;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = h;
    storageOut[base + 3] = widthM;
    storageOut[base + 4] = cleanFinite(dirS * lengthM, lengthM);
    storageOut[base + 5] = cleanFinite(dirU * lengthM, 0);
    storageOut[base + 6] = cleanFinite(dirH * lengthM, 0);
    // Pack intensity [0..1.5], boostFactor [0..1.5], and rollRad [-1.4..1.4] in vec4.w?
    // Wait: rollRad applies uniformly across the active craft, so pass craft rollRad in uniform[11], and keep intensity in storage.w!
    storageOut[base + 7] = cleanFinite(
      intensity * (boostFactor > 0.25 ? 1 + boostFactor * 0.4 : 1),
      intensity,
    );
    count++;
    // Use latest node's rollRad if available on node 0.
    if (count === 1) {
      uniformOut[11] = rollRad;
    }
  }

  if (count === 0) {
    return writeSlipstreamResult(resultOut, 0, 'empty');
  }

  const safeTime = cleanFinite(timeS, 0);
  const animTimeS = reducedMotion ? 0 : floorMod(safeTime, 3_600);
  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.2, 2) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.2, 2) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.2, 2) : 1;

  // vec4[0]: info (count, animTimeS, reducedMotion, shimmerHz <= 0.30 Hz)
  uniformOut[0] = count;
  uniformOut[1] = animTimeS;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : CRAFT_SLIPSTREAM_WCAG_MAX_SHIMMER_HZ;

  // vec4[1]: craftMeta (tierId, speedMps, boostActive ? 1 : 0, elementsPerNode)
  uniformOut[4] = tierId;
  uniformOut[5] = speedMps;
  uniformOut[6] = craft.boostActive ? 1 : 0;
  uniformOut[7] = SLIPSTREAM_ELEMENTS_PER_NODE;

  // vec4[2]: tint (starR, starG, starB, rollRad already written at [11])
  uniformOut[8] = starR;
  uniformOut[9] = starG;
  uniformOut[10] = starB;

  return writeSlipstreamResult(resultOut, count * SLIPSTREAM_ELEMENTS_PER_NODE, 'ok');
}
