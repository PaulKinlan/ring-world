// Pure deterministic float64 rotating-frame ballistic chord solver
// (docs/tasks/sim-suborbital-chord-drive.md, docs/design/01-physics-and-scale.md, Refs #331).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { wrapPos } from '../../core/pos.ts';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import { craftAirThicknessM, ringOmegaRadS } from '../physics.ts';
import { MIN_AXIS_CLEARANCE_M, RIM_MARGIN_M } from '../tuning.ts';
import {
  CHORD_ARC_SAMPLES,
  CHORD_MIN_HOP_DISTANCE_M,
  CHORD_MIN_SPEED_CAP_MPS,
  CHORD_REGIONAL_MAX_TIME_S,
  CHORD_REGIONAL_MIN_TIME_S,
  CHORD_SPEED_OF_SOUND_MPS,
  CHORD_SPIN_SPEED_CAP_FACTOR,
  type ChordArcSample,
  type ChordHopPlan,
  type ChordPlanOptions,
  type ChordRejectReason,
} from './types.ts';
import { getChordWasmKernel } from './wasm/index.ts';

/** Mutable scratch output for analytical ballistic launch velocity, m/s. */
export interface BallisticLaunchVel {
  velS: number;
  velU: number;
  velH: number;
  phi: number;
  dx: number;
  dy: number;
  rMin: number;
  apexAltM: number;
}

/** Cancellation-free `sin(x) - x` preserving full float64 precision for tiny great-ring angles. */
export function sinMinusX(x: number): number {
  if (Math.abs(x) < 1e-3) {
    const x2 = x * x;
    return x * x2 * (-1 / 6 + x2 * (1 / 120 - x2 / 5040));
  }
  return Math.sin(x) - x;
}

/** Zero-allocation in-place tile-carrying `s` offset across `s = 0` on any ring circumference. */
export function offsetPosSInPlace(
  base: Readonly<RingPos>,
  deltaSM: number,
  u: number,
  h: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out) return out;
  const safeU = Number.isFinite(u) ? u : 0;
  const safeH = Number.isFinite(h) ? h : 0;
  const tilesAround =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM / TILE_BASE_M : 0;
  if (!base || !Number.isFinite(tilesAround) || tilesAround <= 0) {
    out.ts0 = 0;
    out.s = 0;
    out.u = safeU === 0 ? 0 : safeU;
    out.h = safeH === 0 ? 0 : safeH;
    return out;
  }
  const baseTs0 = Number.isFinite(base.ts0) ? base.ts0 : 0;
  const baseS = Number.isFinite(base.s) ? base.s : 0;
  const safeDelta = Number.isFinite(deltaSM) ? deltaSM : 0;
  const wrappedTs0 = Math.abs(baseTs0) >= 1e12 ? floorMod(baseTs0, tilesAround) : baseTs0;
  const wrappedDelta =
    Math.abs(safeDelta) >= 1e12 ? floorMod(safeDelta, circumferenceM) : safeDelta;
  const rawS = baseS + wrappedDelta;
  const carry = Math.floor(rawS / TILE_BASE_M);
  let s = rawS - carry * TILE_BASE_M;
  let ts0 = floorMod(wrappedTs0 + carry, tilesAround);
  if (s >= TILE_BASE_M || s < 0) {
    s = 0;
    if (rawS < 0) {
      ts0 = floorMod(ts0 + 1, tilesAround);
    }
  }
  out.ts0 = !Number.isFinite(ts0) || ts0 === 0 ? 0 : ts0;
  out.s = !Number.isFinite(s) || s === 0 ? 0 : s;
  out.u = safeU === 0 ? 0 : safeU;
  out.h = safeH === 0 ? 0 : safeH;
  return out;
}

/** Returns true when every coordinate of `pos` is finite. */
export function isFiniteRingPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Returns true when `ring` carries valid finite geometry large enough to clear the spin axis. */
export function isValidChordRing(ring: RingSpec | null | undefined): ring is RingSpec {
  if (!ring) return false;
  if (!Number.isFinite(ring.radiusM) || ring.radiusM <= MIN_AXIS_CLEARANCE_M) return false;
  if (
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !(ring.circumferenceM / TILE_BASE_M > 0)
  ) {
    return false;
  }
  if (!Number.isFinite(ring.widthM) || ring.widthM <= 0) return false;
  const omega = ringOmegaRadS(ring);
  return Number.isFinite(omega) && omega >= 0;
}

/**
 * Maximum ballistic chord speed cap for `ring`, m/s.
 * Guarantees `50–2,000 km` regional hops finish inside `15–90 s` on every ring class while
 * scaling naturally with spin speed on orbital (`135 km/s`) and great (`1,225 km/s`) rings.
 */
export function maxChordSpeedMps(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'> | null | undefined,
): number {
  if (!ring) return CHORD_MIN_SPEED_CAP_MPS;
  const omega = ringOmegaRadS(ring);
  const vSpin = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? omega * ring.radiusM : 0;
  if (!Number.isFinite(vSpin)) return CHORD_MIN_SPEED_CAP_MPS;
  return Math.max(CHORD_MIN_SPEED_CAP_MPS, CHORD_SPIN_SPEED_CAP_FACTOR * vSpin);
}

/** Allocates a reusable 32-element `ChordArcSample` scratch buffer for zero-alloc previews. */
export function createChordArcSamples(count = CHORD_ARC_SAMPLES): ChordArcSample[] {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  const samples: ChordArcSample[] = new Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    samples[i] = {
      tNorm: 0,
      timeS: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      velS: 0,
      velU: 0,
      velH: 0,
      effectiveG: 0,
    };
  }
  return samples;
}

/** Allocates a reusable `ChordHopPlan` scratch object for zero-allocation planning. */
export function createChordHopPlan(
  samples: ChordArcSample[] = createChordArcSamples(),
): ChordHopPlan {
  return {
    valid: false,
    launchPos: { ts0: 0, s: 0, u: 0, h: 0 },
    targetPos: { ts0: 0, s: 0, u: 0, h: 0 },
    deltaS_m: 0,
    deltaU_m: 0,
    apexAltM: 0,
    flightTimeS: 0,
    launchVelS: 0,
    launchVelU: 0,
    launchVelH: 0,
    peakMachApprox: 0,
    minEffectiveG: 0,
    samples,
  };
}

/**
 * Solves the exact analytical straight-line inertial chord from `(0, h0)` to `(deltaSM, deltaUM, h1)`
 * in time `flightTimeS` on a ring of radius `R` spinning at `omega` rad/s.
 *
 * Uses half-angle (`2 sin^2(phi/2)`) and `sin(phi) - phi` forms so float64 precision holds even
 * for tiny angles (`~1e-6 rad`) on a 153 million km Great Ring.
 */
export function solveBallisticChord(
  R: number,
  omega: number,
  deltaSM: number,
  deltaUM: number,
  h0: number,
  h1: number,
  flightTimeS: number,
  out: BallisticLaunchVel,
): BallisticLaunchVel {
  if (!out) return out;
  if (
    !Number.isFinite(R) ||
    R <= 0 ||
    !Number.isFinite(omega) ||
    !Number.isFinite(deltaSM) ||
    !Number.isFinite(deltaUM) ||
    !Number.isFinite(h0) ||
    !Number.isFinite(h1) ||
    !Number.isFinite(flightTimeS) ||
    flightTimeS <= 0
  ) {
    out.velS = 0;
    out.velU = 0;
    out.velH = 0;
    out.phi = 0;
    out.dx = 0;
    out.dy = 0;
    out.rMin = 0;
    out.apexAltM = 0;
    return out;
  }

  const r0 = R - h0;
  const r1 = R - h1;
  const phi = deltaSM / R + omega * flightTimeS;
  const halfSin = Math.sin(0.5 * phi);
  const oneMinusCos = 2 * halfSin * halfSin;

  // Inertial displacement D = P1 - P0 where P0 = (r0, 0), P1 = (r1 cos(phi), r1 sin(phi)).
  // r1 cos(phi) - r0 = -(h1 - h0) - r1 * (1 - cos(phi)) avoids catastrophic cancellation.
  const dx = -(h1 - h0) - r1 * oneMinusCos;
  const dy = r1 * Math.sin(phi);

  const velH = -dx / flightTimeS;
  // (r1 * sin(phi)) / T - omega * r0 rewritten without subtracting ~vSpin from ~vSpin.
  const velS =
    (r1 * sinMinusX(phi) + (r1 / R) * deltaSM + omega * flightTimeS * (h0 - h1)) / flightTimeS;
  const velU = deltaUM / flightTimeS;

  // Closest radial approach to the spin axis along P(tau) = P0 + tau * D for tau in [0, 1].
  // Bit-exact with chord-kernel.wat:328-333 whenever d2 is finite; scales by max(|dx|, |dy|) only on overflow.
  const d2 = dx * dx + dy * dy;
  let tauStar = 0;
  if (Number.isFinite(d2) && d2 > 0) {
    tauStar = Math.min(1, Math.max(0, -(r0 * dx) / d2));
  } else if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
    const scale = Math.max(Math.abs(dx), Math.abs(dy));
    const sx = dx / scale;
    const sy = dy / scale;
    const s2 = sx * sx + sy * sy;
    tauStar = s2 > 0 ? Math.min(1, Math.max(0, -((r0 / scale) * sx) / s2)) : 0;
  }
  const xStar = r0 + tauStar * dx;
  const yStar = tauStar * dy;
  const rMin = Math.hypot(xStar, yStar);
  const hTilde = h0 - tauStar * dx;
  const denom = R + rMin;
  const apexAltM = denom > 0 ? (2 * R * hTilde - hTilde * hTilde - yStar * yStar) / denom : 0;

  out.velS = !Number.isFinite(velS) || velS === 0 ? 0 : velS;
  out.velU = !Number.isFinite(velU) || velU === 0 ? 0 : velU;
  out.velH = !Number.isFinite(velH) || velH === 0 ? 0 : velH;
  out.phi = Number.isFinite(phi) ? phi : 0;
  out.dx = Number.isFinite(dx) ? dx : 0;
  out.dy = Number.isFinite(dy) ? dy : 0;
  out.rMin = Number.isFinite(rMin) ? rMin : 0;
  out.apexAltM = !Number.isFinite(apexAltM) || apexAltM === 0 ? 0 : apexAltM;
  return out;
}

const scratchLaunch: BallisticLaunchVel = {
  velS: 0,
  velU: 0,
  velH: 0,
  phi: 0,
  dx: 0,
  dy: 0,
  rMin: 0,
  apexAltM: 0,
};

function clearInvalidPlan(
  plan: ChordHopPlan,
  samples: ChordArcSample[],
  reason: ChordRejectReason,
  clampedApexM = 0,
): ChordHopPlan {
  plan.valid = false;
  plan.rejectReason = reason;
  plan.deltaS_m = 0;
  plan.deltaU_m = 0;
  plan.apexAltM = clampedApexM;
  plan.flightTimeS = 0;
  plan.launchVelS = 0;
  plan.launchVelU = 0;
  plan.launchVelH = 0;
  plan.peakMachApprox = 0;
  plan.minEffectiveG = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s) continue;
    s.tNorm = 0;
    s.timeS = 0;
    s.pos.ts0 = 0;
    s.pos.s = 0;
    s.pos.u = 0;
    s.pos.h = 0;
    s.velS = 0;
    s.velU = 0;
    s.velH = 0;
    s.effectiveG = 0;
  }
  plan.samples = samples;
  return plan;
}

function chooseDefaultFlightTimeS(
  ring: RingSpec,
  omega: number,
  deltaSM: number,
  deltaUM: number,
  h0: number,
  horizDistM: number,
): number {
  const vCap = maxChordSpeedMps(ring);
  const regionalNom = Math.max(6, CHORD_REGIONAL_MIN_TIME_S * (horizDistM / 50_000) ** 0.48);
  let flightTimeS = Math.max(regionalNom, horizDistM / vCap);

  // If the target lies anti-spinward and the natural zero-g inertial drift time
  // T_0 = -deltaS / (omega * R) sits inside the 15-90 s regional window, prefer exact 0 g!
  if (deltaSM < 0 && omega > 0 && Math.abs(deltaUM) <= Math.abs(deltaSM)) {
    const tZeroG = -deltaSM / (omega * ring.radiusM);
    if (tZeroG >= CHORD_REGIONAL_MIN_TIME_S && tZeroG <= CHORD_REGIONAL_MAX_TIME_S) {
      const r0 = ring.radiusM - h0;
      const vReq = Math.hypot(omega * r0, deltaUM / tZeroG);
      if (vReq <= vCap) {
        flightTimeS = tZeroG;
      }
    }
  }
  return flightTimeS;
}

/**
 * Pure, deterministic float64 ballistic chord planner in the ring's rotating cylindrical frame.
 *
 * Computes exact vacuum coast launch velocities, apex altitude (strictly `< R - MIN_AXIS_CLEARANCE_M`),
 * flight duration, peak Mach estimate, minimum apparent gravity (`0 g` on exact anti-spinward chords),
 * and a fixed 32-point trajectory preview (`opts.samplesOut` / `opts.out` avoid all allocations).
 */
export function planChordHop(
  ring: RingSpec,
  start: Readonly<RingPos>,
  target: Readonly<RingPos>,
  opts?: ChordPlanOptions,
): ChordHopPlan {
  const samples: ChordArcSample[] =
    opts?.samplesOut && opts.samplesOut.length === CHORD_ARC_SAMPLES
      ? opts.samplesOut
      : createChordArcSamples(CHORD_ARC_SAMPLES);
  const plan: ChordHopPlan = opts?.out ?? createChordHopPlan(samples);
  plan.samples = samples;

  if (!isValidChordRing(ring)) {
    plan.launchPos.ts0 = 0;
    plan.launchPos.s = 0;
    plan.launchPos.u = 0;
    plan.launchPos.h = 0;
    plan.targetPos.ts0 = 0;
    plan.targetPos.s = 0;
    plan.targetPos.u = 0;
    plan.targetPos.h = 0;
    return clearInvalidPlan(plan, samples, 'invalid-ring', 0);
  }

  const R = ring.radiusM;
  const C = ring.circumferenceM;
  const maxSafeAltM = Math.max(0, R - MIN_AXIS_CLEARANCE_M - 1);

  if (!isFiniteRingPos(start) || !isFiniteRingPos(target)) {
    return clearInvalidPlan(plan, samples, 'invalid-pos', 0);
  }

  const halfW = ring.widthM * 0.5;
  const maxU = Math.max(0, halfW - RIM_MARGIN_M);
  if (Math.abs(target.u) > maxU || Math.abs(start.u) > halfW) {
    return clearInvalidPlan(plan, samples, 'target-out-of-bounds', 0);
  }

  const axisCeilingM = R - MIN_AXIS_CLEARANCE_M;
  if (start.h >= axisCeilingM || target.h >= axisCeilingM) {
    return clearInvalidPlan(plan, samples, 'axis-clearance', maxSafeAltM);
  }
  if (opts?.releaseAltM !== undefined) {
    if (!Number.isFinite(opts.releaseAltM) || opts.releaseAltM >= axisCeilingM) {
      return clearInvalidPlan(plan, samples, 'axis-clearance', maxSafeAltM);
    }
  }
  if (opts?.flightTimeS !== undefined) {
    if (!Number.isFinite(opts.flightTimeS) || opts.flightTimeS <= 0) {
      return clearInvalidPlan(plan, samples, 'invalid-pos', 0);
    }
  }

  const airTopM = craftAirThicknessM(ring);
  if (airTopM >= axisCeilingM) {
    return clearInvalidPlan(plan, samples, 'axis-clearance', maxSafeAltM);
  }

  plan.launchPos.ts0 = start.ts0;
  plan.launchPos.s = start.s;
  plan.launchPos.u = start.u;
  plan.launchPos.h = start.h;
  wrapPos(plan.launchPos, C);

  plan.targetPos.ts0 = target.ts0;
  plan.targetPos.s = target.s;
  plan.targetPos.u = target.u;
  plan.targetPos.h = target.h;
  wrapPos(plan.targetPos, C);

  const h0 =
    opts?.releaseAltM !== undefined ? opts.releaseAltM : Math.max(plan.launchPos.h, airTopM);
  const h1 = Math.max(plan.targetPos.h, airTopM);
  if (h0 >= axisCeilingM || h1 >= axisCeilingM) {
    return clearInvalidPlan(plan, samples, 'axis-clearance', maxSafeAltM);
  }
  plan.launchPos.h = h0;

  const deltaSM = deltaPosS(plan.launchPos, plan.targetPos, C);
  const deltaUM = plan.targetPos.u - plan.launchPos.u;
  const horizDistM = Math.hypot(deltaSM, deltaUM);
  if (!Number.isFinite(horizDistM) || horizDistM < CHORD_MIN_HOP_DISTANCE_M) {
    return clearInvalidPlan(plan, samples, 'target-too-close', Math.min(h0, maxSafeAltM));
  }

  const omega = ringOmegaRadS(ring);
  let flightTimeS =
    opts?.flightTimeS !== undefined
      ? opts.flightTimeS
      : chooseDefaultFlightTimeS(ring, omega, deltaSM, deltaUM, h0, horizDistM);

  const kernel = getChordWasmKernel();
  if (kernel && CHORD_ARC_SAMPLES === 32) {
    try {
      const f = kernel.memF64;
      f[0] = R;
      f[1] = C;
      f[2] = omega;
      f[3] = h0;
      f[4] = h1;
      f[5] = maxSafeAltM;
      f[6] = axisCeilingM;
      f[7] = deltaSM;
      f[8] = deltaUM;
      f[9] = plan.launchPos.ts0;
      f[10] = plan.launchPos.s;
      f[11] = plan.launchPos.u;
      f[12] = plan.targetPos.ts0;
      f[13] = plan.targetPos.s;
      f[14] = plan.targetPos.u;
      f[15] = flightTimeS;
      f[16] = opts?.flightTimeS === undefined ? 1 : 0;
      f[17] = C / TILE_BASE_M;

      const ok = kernel.planChord();
      if (ok === 0) {
        const clampedApex = f[39] as number;
        return clearInvalidPlan(
          plan,
          samples,
          'axis-clearance',
          Number.isFinite(clampedApex) ? clampedApex : 0,
        );
      }

      const finalTimeS = f[40] as number;
      const apexAltM = f[39] as number;
      const launchVelS = f[32] as number;
      const launchVelU = f[33] as number;
      const launchVelH = f[34] as number;
      const peakSpeed = f[41] as number;
      const minG = f[42] as number;
      if (
        Number.isFinite(finalTimeS) &&
        finalTimeS > 0 &&
        Number.isFinite(apexAltM) &&
        Number.isFinite(launchVelS) &&
        Number.isFinite(launchVelU) &&
        Number.isFinite(launchVelH) &&
        Number.isFinite(peakSpeed) &&
        Number.isFinite(minG)
      ) {
        const invLast = 1 / (CHORD_ARC_SAMPLES - 1);
        for (let i = 0; i < CHORD_ARC_SAMPLES; i++) {
          const s = samples[i];
          if (!s) continue;
          const base = 64 + (i << 3);
          const tNorm = i * invLast;
          s.tNorm = tNorm;
          s.timeS = tNorm * finalTimeS;
          s.pos.ts0 = f[base] as number;
          s.pos.s = f[base + 1] as number;
          s.pos.u = f[base + 2] as number;
          s.pos.h = f[base + 3] as number;
          s.velS = f[base + 4] as number;
          s.velU = f[base + 5] as number;
          s.velH = f[base + 6] as number;
          s.effectiveG = f[base + 7] as number;
        }

        plan.valid = true;
        plan.rejectReason = undefined;
        plan.deltaS_m = deltaSM === 0 ? 0 : deltaSM;
        plan.deltaU_m = deltaUM === 0 ? 0 : deltaUM;
        plan.apexAltM = Math.min(apexAltM, maxSafeAltM);
        plan.flightTimeS = finalTimeS;
        plan.launchVelS = launchVelS;
        plan.launchVelU = launchVelU;
        plan.launchVelH = launchVelH;
        plan.peakMachApprox = peakSpeed / CHORD_SPEED_OF_SOUND_MPS;
        plan.minEffectiveG = minG === 0 ? 0 : minG;
        return plan;
      }
    } catch {
      // Fall through cleanly to pure-TS ballistic chord planner.
    }
  }

  solveBallisticChord(R, omega, deltaSM, deltaUM, h0, h1, flightTimeS, scratchLaunch);

  // If an auto-selected chord happens to graze the spin axis dead-zone, nudge flight time
  // away from odd multiples of pi so the ring's rotation carries the chord clear of the axis.
  if (scratchLaunch.rMin <= MIN_AXIS_CLEARANCE_M && opts?.flightTimeS === undefined && omega > 0) {
    const r0 = R - h0;
    const nudgeS = Math.max(flightTimeS * 0.15, (4 * MIN_AXIS_CLEARANCE_M) / (omega * r0));
    const candidateT = flightTimeS + nudgeS;
    solveBallisticChord(R, omega, deltaSM, deltaUM, h0, h1, candidateT, scratchLaunch);
    if (scratchLaunch.rMin > MIN_AXIS_CLEARANCE_M) {
      flightTimeS = candidateT;
    }
  }

  if (
    !Number.isFinite(scratchLaunch.rMin) ||
    scratchLaunch.rMin <= MIN_AXIS_CLEARANCE_M ||
    scratchLaunch.apexAltM >= axisCeilingM
  ) {
    return clearInvalidPlan(
      plan,
      samples,
      'axis-clearance',
      Math.min(Math.max(0, scratchLaunch.apexAltM), maxSafeAltM),
    );
  }

  const r0 = R - h0;
  const r1 = R - h1;
  const dx = scratchLaunch.dx;
  const dy = scratchLaunch.dy;
  const vx = dx / flightTimeS;
  const vy = dy / flightTimeS;
  const vu = scratchLaunch.velU;
  // Conserved specific inertial angular momentum L = r * v_theta = r0 * vy.
  const angMom = r0 * vy;
  const isZeroGPhi = Math.abs(scratchLaunch.phi) < 1e-13;

  let peakSpeedMps = 0;
  let minEffectiveG = Number.POSITIVE_INFINITY;
  const lastIdx = CHORD_ARC_SAMPLES - 1;

  for (let i = 0; i < CHORD_ARC_SAMPLES; i++) {
    const s = samples[i];
    if (!s) continue;
    const tNorm = i / lastIdx;
    const t = tNorm * flightTimeS;
    const x = r0 + tNorm * dx;
    const y = tNorm * dy;
    const r = Math.max(MIN_AXIS_CLEARANCE_M, Math.hypot(x, y));
    const hTilde = h0 - tNorm * dx;
    const hSample =
      i === 0
        ? h0
        : i === lastIdx
          ? h1
          : Math.min(maxSafeAltM, (2 * R * hTilde - hTilde * hTilde - y * y) / (R + r));

    const uSample = plan.launchPos.u + tNorm * deltaUM;
    if (i === 0) {
      s.pos.ts0 = plan.launchPos.ts0;
      s.pos.s = plan.launchPos.s;
      s.pos.u = plan.launchPos.u;
      s.pos.h = h0;
    } else if (i === lastIdx) {
      s.pos.ts0 = plan.targetPos.ts0;
      s.pos.s = plan.targetPos.s;
      s.pos.u = plan.targetPos.u;
      s.pos.h = h1;
    } else {
      const phiSample = Math.atan2(y, x);
      const dsSample = R * (phiSample - omega * t);
      offsetPosSInPlace(plan.launchPos, dsSample, uSample, hSample, C, s.pos);
    }

    const vTheta = isZeroGPhi ? 0 : angMom / r;
    const vS = i === 0 ? scratchLaunch.velS : vTheta - omega * r;
    const vH = i === 0 ? scratchLaunch.velH : -(x * vx + y * vy) / r;
    const effG = isZeroGPhi ? 0 : (vTheta * vTheta) / (r * STANDARD_GRAVITY_MPS2);

    s.tNorm = tNorm;
    s.timeS = t;
    s.velS = vS === 0 ? 0 : vS;
    s.velU = vu === 0 ? 0 : vu;
    s.velH = vH === 0 ? 0 : vH;
    s.effectiveG = effG === 0 ? 0 : effG;

    const speed = Math.hypot(s.velS, s.velU, s.velH);
    if (speed > peakSpeedMps) peakSpeedMps = speed;
    if (s.effectiveG < minEffectiveG) minEffectiveG = s.effectiveG;
  }

  // Analytical endpoint minimum for effectiveG (r is maximised at endpoints of a chord).
  const rMax = Math.max(r0, r1);
  let analyticalMinG = 0;
  if (!isZeroGPhi && rMax > 0) {
    const angMomSq = angMom * angMom;
    const rMaxSq = rMax * rMax;
    const denomG = rMaxSq * (rMax * STANDARD_GRAVITY_MPS2);
    if (Number.isFinite(angMomSq) && angMomSq > 0 && Number.isFinite(denomG) && denomG > 0) {
      analyticalMinG = angMomSq / denomG;
    } else {
      const vThetaMax = angMom / rMax;
      analyticalMinG = (vThetaMax * vThetaMax) / (rMax * STANDARD_GRAVITY_MPS2);
    }
  }
  if (Number.isFinite(analyticalMinG) && analyticalMinG < minEffectiveG) {
    minEffectiveG = analyticalMinG;
  }

  plan.valid = true;
  plan.rejectReason = undefined;
  plan.deltaS_m = deltaSM === 0 ? 0 : deltaSM;
  plan.deltaU_m = deltaUM === 0 ? 0 : deltaUM;
  plan.apexAltM = Math.min(scratchLaunch.apexAltM, maxSafeAltM);
  plan.flightTimeS = flightTimeS;
  plan.launchVelS = scratchLaunch.velS;
  plan.launchVelU = scratchLaunch.velU;
  plan.launchVelH = scratchLaunch.velH;
  plan.peakMachApprox = peakSpeedMps / CHORD_SPEED_OF_SOUND_MPS;
  plan.minEffectiveG = minEffectiveG === 0 ? 0 : minEffectiveG;
  return plan;
}
