// Deterministic craft slipstream wake & Mach shock node builder (`?flags=craft-slipstream`, Refs #736).
// Uses `@arcward/core` + `@arcward/detmath` (`0` banned Math.*/Date/**, extreme ts0/NaN/-0 safe).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import type { UiCraftState } from '@arcward/ui';
import type {
  SlipstreamCraftInput,
  SlipstreamCraftTier,
  SlipstreamNodeRenderInput,
} from './render-bridge.ts';

export const CRAFT_SLIPSTREAM_WAKE_MIN_SPEED_MPS = 1.5;

export interface CraftSlipstreamWakeSample {
  readonly craft: SlipstreamCraftInput;
  readonly nodes: readonly SlipstreamNodeRenderInput[];
  readonly machActive: boolean;
  readonly speedMps: number;
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function safeAbsS(pos: RingPos, circM: number): number {
  const tilesPerRing = circM / TILE_BASE_M;
  if (!Number.isFinite(tilesPerRing) || tilesPerRing <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const total = rawTs0 * TILE_BASE_M + rawS;
  return Number.isFinite(total) ? floorMod(total, circM) : 0;
}

/**
 * Generates curved trailing slipstream nodes behind the craft's velocity vector, returning empty
 * arrays with zero GPU draw work whenever the craft is stationary or unmounted.
 */
export function buildCraftSlipstreamSample(
  spec: RingSpec | null | undefined,
  viewPos: RingPos | null | undefined,
  craft: UiCraftState | null | undefined,
): CraftSlipstreamWakeSample {
  if (
    !spec ||
    !viewPos ||
    !craft?.mounted ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return {
      craft: { tier: 'none', speedMps: 0, boostActive: false },
      nodes: [],
      machActive: false,
      speedMps: 0,
    };
  }

  const tier: SlipstreamCraftTier =
    craft.tier === 'suit' || craft.tier === 'flycycle' || craft.tier === 'ship'
      ? craft.tier
      : 'none';
  const velS = Number.isFinite(craft.velS) ? craft.velS : 0;
  const velU = Number.isFinite(craft.velU) ? craft.velU : 0;
  const velH = Number.isFinite(craft.velH) ? craft.velH : 0;
  const rawSpeed = Number.isFinite(craft.speedMps)
    ? craft.speedMps
    : dhypot(velS, dhypot(velU, velH));
  const speedMps = cleanZero(clamp(rawSpeed, 0, 12_000));
  const boostActive = Boolean(craft.boostActive);

  if (tier === 'none' || speedMps < CRAFT_SLIPSTREAM_WAKE_MIN_SPEED_MPS) {
    return {
      craft: { tier, speedMps, boostActive: false },
      nodes: [],
      machActive: false,
      speedMps,
    };
  }

  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.005 && !boostActive) {
    return {
      craft: { tier, speedMps, boostActive: false },
      nodes: [],
      machActive: false,
      speedMps,
    };
  }

  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const absS = safeAbsS(viewPos, C);
  const clampedU = clamp(viewPos.u, -halfW, halfW);

  const vecLen = dhypot(velS, dhypot(velU, velH));
  const invLen = vecLen > 0.1 ? 1 / vecLen : 1;
  const dirS = vecLen > 0.1 ? velS * invLen : 1;
  const dirU = vecLen > 0.1 ? velU * invLen : 0;
  const dirH = vecLen > 0.1 ? velH * invLen : 0;

  const rollRad = cleanZero(clamp(craft.rollRad, -1.3, 1.3));
  const widthM = tier === 'ship' ? 9.5 : tier === 'flycycle' ? 4.2 : 1.4;
  const segLenM = clamp(18 + speedMps * 0.16, 18, 120);
  const baseIntensity = cleanZero(
    clamp(
      (speedMps - CRAFT_SLIPSTREAM_WAKE_MIN_SPEED_MPS) / 140 + (boostActive ? 0.55 : 0.25),
      0.2,
      1.35,
    ),
  );
  const boostFactor = boostActive ? cleanZero(clamp(0.6 + speedMps / 400, 0.6, 1.35)) : 0;

  const nodes: SlipstreamNodeRenderInput[] = [];
  const segmentSteps = [12, 48, 96, 154];
  for (let i = 0; i < segmentSteps.length; i++) {
    const backM = segmentSteps[i] ?? 12;
    const targetS = floorMod(absS - dirS * backM, C);
    const targetU = clamp(clampedU - dirU * backM, -halfW, halfW);
    const targetH = cleanZero(clamp(viewPos.h - dirH * backM, -200, 120_000));
    const decay = 1 - i * 0.18;

    nodes.push({
      pos: fromAbsS(targetS, C, targetU, targetH),
      velS: cleanZero(dirS * speedMps),
      velU: cleanZero(dirU * speedMps),
      velH: cleanZero(dirH * speedMps),
      rollRad,
      widthM,
      lengthM: segLenM * decay,
      intensity: cleanZero(clamp(baseIntensity * decay, 0.1, 1.4)),
      boostFactor: i <= 1 ? boostFactor : 0,
    });
  }

  return {
    craft: { tier, speedMps, boostActive },
    nodes,
    machActive: boostActive && speedMps >= 45,
    speedMps,
  };
}
