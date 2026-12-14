// Pure scalar transit spin/gravity kinematics split out of `transit/kinematics.ts` so UI/contract
// callers like `apps/web/src/transit/contract.ts` do not transitively pull `transit/wasm`,
// `player/capsule.ts`, `craft/tuning.ts`, or `@arcward/light` (#5751).
import {
  deltaPosS,
  effectiveSpinGravityG,
  isZeroSpinRing,
  MIN_SPIN_AXIS_CLEARANCE_M as MIN_AXIS_CLEARANCE_M,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { STANDARD_GRAVITY_MPS2 } from '../player/geom.ts';
import type { TransitRideDirection } from './types.ts';

const WEIGHTLESS_START_FRAC = 0.25;
const WEIGHTLESS_END_FRAC = 0.75;
const WEIGHTLESS_G_THRESHOLD = 0.05;

function clampUnit(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x >= 1) return 1;
  return x;
}

function smootherstep(t: number): number {
  const c = clampUnit(t);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Safe ring gravity in `g` units, returning `0` on explicit zero-spin and defaulting cleanly to `1` on invalid specs. */
function safeGravityG(
  ring: (Pick<RingSpec, 'gravityG'> & Partial<Pick<RingSpec, 'spinMps'>>) | null | undefined,
): number {
  if (!ring || typeof ring !== 'object') return 1;
  if (isZeroSpinRing(ring)) return 0;
  return Number.isFinite(ring.gravityG) && ring.gravityG > 0 ? ring.gravityG : 1;
}

/**
 * Angular spin rate `omega` of `ring`, rad/s (`spinMps / radiusM` if provided, else
 * `sqrt(g / R)` per `docs/design/01-physics-and-scale.md`). Returns `0` when explicit zero-spin is active.
 */
export function transitSpinOmegaRadS(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'> | null | undefined,
): number {
  if (!ring || typeof ring !== 'object' || !Number.isFinite(ring.radiusM) || ring.radiusM <= 0) {
    return 0;
  }
  if (isZeroSpinRing(ring)) return 0;
  if (Number.isFinite(ring.spinMps) && ring.spinMps > 0) {
    const omega = ring.spinMps / ring.radiusM;
    return Number.isFinite(omega) ? omega : 0;
  }
  const surfaceG = safeGravityG(ring) * STANDARD_GRAVITY_MPS2;
  const omega = Math.sqrt(surfaceG / ring.radiusM);
  return Number.isFinite(omega) ? omega : 0;
}

/**
 * Effective inward-normal gravity (`g` units) experienced by a carriage moving at signed
 * spinward velocity `velSpinwardMps` at radial height `heightM` above the ring floor.
 * Exact anti-spinward velocity `-(omega * r_eff)` yields `0` weightlessness (`effectiveG === 0`).
 */
export function effectiveGravityG(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>,
  velSpinwardMps: number,
  heightM = 0,
): number {
  if (!ring || typeof ring !== 'object' || !Number.isFinite(ring.radiusM) || ring.radiusM <= 0) {
    return 0;
  }
  const omega = transitSpinOmegaRadS(ring);
  const g = effectiveSpinGravityG(ring.radiusM, omega, heightM, velSpinwardMps);
  if (Number.isFinite(g)) return g;
  // Overflow fallback: divide before squaring extreme finite tangential speeds.
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rEff = Math.max(MIN_AXIS_CLEARANCE_M, ring.radiusM - safeH);
  const safeVs = Number.isFinite(velSpinwardMps) ? velSpinwardMps : 0;
  const vTotal = omega * rEff + safeVs;
  if (!Number.isFinite(vTotal)) return 0;
  const denom = rEff * STANDARD_GRAVITY_MPS2;
  if (!Number.isFinite(denom) || denom <= 0) return 0;
  const ratio = vTotal / denom;
  const scaled = ratio * vTotal;
  return Number.isFinite(scaled) ? scaled : 0;
}

/** Classifies a transit leg as spinward, anti-spinward, or cross-ring from shortest arc. */
export function computeTransitDirection(
  ring: Pick<RingSpec, 'circumferenceM'>,
  fromPos: RingPos,
  toPos: RingPos,
): TransitRideDirection {
  const C = ring?.circumferenceM ?? Number.NaN;
  if (!Number.isFinite(C) || C <= 0 || !fromPos || !toPos) return 'cross-ring';
  const ds = deltaPosS(fromPos, toPos, C);
  const du = toPos.u - fromPos.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return 'cross-ring';
  if (Math.abs(ds) < Math.abs(du) * 0.25) return 'cross-ring';
  return ds >= 0 ? 'spinward' : 'anti-spinward';
}

/**
 * Physical carriage speed along the track for rotating-frame gravity/weightless sensation.
 * On `'anti-spinward'` rim express segments, cruises smoothly on exact spin-cancellation
 * `-omega * r_eff` across `[0.25, 0.75]` for genuine weightlessness (`effectiveG === 0`).
 */
export function computePhysicalCarriageSpeedMps(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>,
  direction: TransitRideDirection,
  isRimExpress: boolean,
  heightM: number,
  frac: number,
): number {
  if (!ring || typeof ring !== 'object' || !Number.isFinite(ring.radiusM) || ring.radiusM <= 0) {
    return 0;
  }
  const omega = transitSpinOmegaRadS(ring);
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rawREff = ring.radiusM - safeH;
  const rEff = Number.isFinite(rawREff)
    ? Math.max(MIN_AXIS_CLEARANCE_M, rawREff)
    : MIN_AXIS_CLEARANCE_M;
  const spinSpeed = omega * rEff;
  if (!Number.isFinite(spinSpeed)) return 0;
  const f = clampUnit(frac);

  if (isRimExpress) {
    // Bell plateau: [0..0.25] smooth ramp, [0.25..0.75] exact cruise, [0.75..1] smooth brake.
    let ramp = 1;
    if (f < WEIGHTLESS_START_FRAC) {
      ramp = smootherstep(f / WEIGHTLESS_START_FRAC);
    } else if (f > WEIGHTLESS_END_FRAC) {
      ramp = smootherstep((1 - f) / (1 - WEIGHTLESS_END_FRAC));
    }
    if (direction === 'anti-spinward') return -spinSpeed * ramp;
    if (direction === 'spinward') return spinSpeed * 0.5 * ramp;
    return 0;
  }

  // Under-floor evacuated tube cruise: crisp regional physical velocity scaled gently by bell envelope.
  const bell = smootherstep(f < 0.5 ? f * 2 : (1 - f) * 2);
  if (direction === 'anti-spinward') return -Math.min(10_000, spinSpeed * 0.35) * bell;
  if (direction === 'spinward') return Math.min(10_000, spinSpeed * 0.35) * bell;
  return 0;
}

/** True when instantaneous effective gravity is in free-fall weightless regime (`<= 0.05 g`). */
export function isWeightlessRegime(effectiveG: number): boolean {
  return Number.isFinite(effectiveG) && effectiveG <= WEIGHTLESS_G_THRESHOLD;
}
