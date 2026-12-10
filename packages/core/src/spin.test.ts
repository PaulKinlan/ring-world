import { describe, expect, it } from 'vitest';
import type { RingSpec } from './ring-spec.ts';
import {
  applySpinToRingSpec,
  clampSpinSpeedMps,
  effectiveSpinGravityG,
  isZeroSpinRing,
  MAX_SPIN_GRAVITY_G,
  rotatingFrameAcceleration,
  STANDARD_GRAVITY_MPS2,
  spinGravityG,
  spinOmegaRadS,
  spinRotationPeriodS,
  spinRpmFromSpeed,
  spinSpeedForGravity,
  spinSpeedFromRpm,
} from './spin.ts';

function sampleRing(lightKind: 'orbital' | 'artificial' = 'artificial'): RingSpec {
  const C = 24_576;
  const R = C / (2 * Math.PI);
  const v = Math.sqrt(STANDARD_GRAVITY_MPS2 * R);
  const rotS = C / v;
  return {
    gen: '1',
    name: 'spin-test',
    seed: 1n,
    ringClass: lightKind === 'orbital' ? 'small' : 'oneill',
    radiusM: R,
    widthM: 32_768,
    circumferenceM: C,
    gravityG: 1,
    spinMps: v,
    rotationS: rotS,
    star: {
      starClass: 'G2V',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.95],
      angularRadiusRad: 0.00465,
    },
    light:
      lightKind === 'orbital'
        ? { kind: 'orbital', orbit: { tiltRad: 0.25, dayLengthS: rotS, phase: 0.4 } }
        : {
            kind: 'artificial',
            artificial: { kind: 'axis-line', dayLengthS: 86_400, phase: 0, condition: 1 },
          },
    oceanFraction: 0.2,
    atmosphere: { density: 1, tintRGB: [0.45, 0.7, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 0,
  };
}

describe('spin-gravity core contract', () => {
  it('converts between spin speed, RPM, omega, period, and quadratic centrifugal gravity', () => {
    const R = 3911.39;
    const C = 2 * Math.PI * R;
    const v1g = spinSpeedForGravity(R, 1);

    expect(spinGravityG(R, v1g)).toBeCloseTo(1, 12);
    expect(spinGravityG(R, 0.5 * v1g)).toBeCloseTo(0.25, 12);
    expect(spinGravityG(R, 2 * v1g)).toBeCloseTo(4, 12);
    expect(spinGravityG(R, 0)).toBe(0);
    expect(spinSpeedForGravity(R, 0)).toBe(0);
    expect(spinRotationPeriodS(C, 0)).toBe(0);
    expect(spinRotationPeriodS(C, v1g)).toBeCloseTo(C / v1g, 9);

    const rpm = spinRpmFromSpeed(R, v1g);
    expect(spinSpeedFromRpm(R, rpm)).toBeCloseTo(v1g, 10);
    expect(clampSpinSpeedMps(R, -10)).toBe(0);
    expect(clampSpinSpeedMps(R, Number.NaN)).toBe(0);
    expect(clampSpinSpeedMps(R, v1g * 10)).toBeCloseTo(
      spinSpeedForGravity(R, MAX_SPIN_GRAVITY_G),
      10,
    );
  });

  it('computes exact rotating-frame centrifugal, altitude, Eötvös, and Coriolis accelerations', () => {
    const R = 4000;
    const v = spinSpeedForGravity(R, 1);
    const omega = spinOmegaRadS(R, v);

    // Rest on rim -> 1g inward normal.
    const rest = rotatingFrameAcceleration(R, omega, 0, 0, 0);
    expect(rest.aS).toBe(0);
    expect(rest.aU).toBe(0);
    expect(rest.aH).toBeCloseTo(-STANDARD_GRAVITY_MPS2, 9);
    expect(effectiveSpinGravityG(R, omega, 0, 0)).toBeCloseTo(1, 10);

    // Mid-radius (h = R/2) -> g scales linearly as (1 - h/R) = 0.5 g.
    expect(effectiveSpinGravityG(R, omega, R * 0.5, 0)).toBeCloseTo(0.5, 10);

    // Axis (h = R - 1) -> ~0 g.
    expect(effectiveSpinGravityG(R, omega, R, 0)).toBeCloseTo(spinGravityG(1, omega), 10);

    // Anti-spinward tangential velocity cancelling omega * rEff yields exact weightlessness.
    expect(effectiveSpinGravityG(R, omega, 100, -omega * (R - 100))).toBe(0);
    // Spinward tangential velocity increases effective gravity (Eötvös).
    expect(effectiveSpinGravityG(R, omega, 0, 20)).toBeGreaterThan(1);

    // Climbing (+velH > 0) produces +aS prograde Coriolis; falling (-velH < 0) produces -aS retrograde Coriolis.
    const climb = rotatingFrameAcceleration(R, omega, 0, 0, 5);
    expect(climb.aS).toBeGreaterThan(0);
    const fall = rotatingFrameAcceleration(R, omega, 0, 0, -5);
    expect(fall.aS).toBeLessThan(0);
  });

  it('updates RingSpec spin/gravity cleanly and preserves orbital illumination phase continuously', () => {
    const orb = sampleRing('orbital');
    const t = 37;
    const oldFrac =
      orb.light.kind === 'orbital'
        ? (orb.light.orbit.phase / (2 * Math.PI) + t / orb.light.orbit.dayLengthS) % 1
        : 0;

    const spun = applySpinToRingSpec(orb, orb.spinMps * 0.5, t);
    expect(spun.gravityG).toBeCloseTo(0.25, 9);
    expect(spun.rotationS).toBeCloseTo(orb.rotationS * 2, 9);
    expect(spun.light.kind).toBe('orbital');
    if (spun.light.kind === 'orbital') {
      const newFrac =
        (spun.light.orbit.phase / (2 * Math.PI) + t / spun.light.orbit.dayLengthS) % 1;
      expect(newFrac).toBeCloseTo(oldFrac, 9);
    }

    const stopped = applySpinToRingSpec(spun, 0, t);
    expect(isZeroSpinRing(stopped)).toBe(true);
    expect(stopped.gravityG).toBe(0);
    expect(stopped.rotationS).toBe(0);
    if (stopped.light.kind === 'orbital' && spun.light.kind === 'orbital') {
      const fracBeforeStop =
        (spun.light.orbit.phase / (2 * Math.PI) + t / spun.light.orbit.dayLengthS) % 1;
      const fracAfterStop =
        (stopped.light.orbit.phase / (2 * Math.PI) + t / stopped.light.orbit.dayLengthS) % 1;
      expect(fracAfterStop).toBeCloseTo(fracBeforeStop, 6);
    }
  });
});
