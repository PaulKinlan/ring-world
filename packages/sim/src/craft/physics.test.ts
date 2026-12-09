import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import {
  airDensityAt,
  craftAirThicknessM,
  ringGravityMps2,
  ringOmegaRadS,
  rotatingFrameAccel,
  safeGravityG,
} from './physics.ts';
import { AIR_THICKNESS_1G_M, MIN_AXIS_CLEARANCE_M } from './tuning.ts';

describe('craft physics — ring gravity, spin omega, atmosphere, rotating-frame accel', () => {
  it('matches docs/design/01-physics-and-scale.md reference presets and guards bad inputs', () => {
    const expectedOmega: Record<string, number> = {
      bishop: Math.sqrt(STANDARD_GRAVITY_MPS2 / 1e6),
      small: Math.sqrt(STANDARD_GRAVITY_MPS2 / 5e6),
      tuned: Math.sqrt(STANDARD_GRAVITY_MPS2 / 1e8),
      orbital: Math.sqrt(STANDARD_GRAVITY_MPS2 / 1.86e9),
      great: Math.sqrt(STANDARD_GRAVITY_MPS2 / 1.53e11),
    };

    for (const [id, overrides] of Object.entries(presets)) {
      const { spec } = ringSpecFromName(`craft-${id}`, { ...overrides, gravityG: 1 });
      expect(ringGravityMps2(spec)).toBeCloseTo(STANDARD_GRAVITY_MPS2, 9);
      const omega = ringOmegaRadS(spec);
      const ref = expectedOmega[id];
      if (ref !== undefined) {
        expect(Math.abs(omega - ref) / ref).toBeLessThan(1e-3);
      }
      expect(omega * spec.radiusM).toBeCloseTo(spec.spinMps, 4);
    }

    // Safe fallbacks on non-positive or non-finite values.
    expect(ringGravityMps2({ gravityG: 0 })).toBe(STANDARD_GRAVITY_MPS2);
    expect(ringGravityMps2({ gravityG: -2 })).toBe(STANDARD_GRAVITY_MPS2);
    expect(ringGravityMps2({ gravityG: Number.NaN })).toBe(STANDARD_GRAVITY_MPS2);
    expect(ringOmegaRadS({ radiusM: 0, gravityG: 1, spinMps: 100 })).toBe(0);
    expect(ringOmegaRadS({ radiusM: Number.NaN, gravityG: 1, spinMps: 100 })).toBe(0);
    // Falls back to sqrt(g / R) when spinMps is non-positive/non-finite.
    expect(ringOmegaRadS({ radiusM: 1e6, gravityG: 1, spinMps: 0 })).toBeCloseTo(
      Math.sqrt(STANDARD_GRAVITY_MPS2 / 1e6),
      12,
    );
    expect(ringOmegaRadS({ radiusM: 1e6, gravityG: Number.NaN, spinMps: Number.NaN })).toBeCloseTo(
      Math.sqrt(STANDARD_GRAVITY_MPS2 / 1e6),
      12,
    );
  });

  it('computes craftAirThicknessM and smooth cubic-tapered airDensityAt', () => {
    const atmo = (density: number) => ({
      density,
      tintRGB: [0.45, 0.7, 1.0] as [number, number, number],
      haze: 0.2,
    });
    const refRing = {
      atmosphere: atmo(1),
      gravityG: 1,
      rimWallHeightM: 50_000,
    };
    expect(craftAirThicknessM(refRing)).toBe(AIR_THICKNESS_1G_M);
    expect(airDensityAt(refRing, 0)).toBeCloseTo(1, 12);
    expect(airDensityAt(refRing, -500)).toBeCloseTo(1, 12);

    // Strictly monotonic decay with altitude and exact 0 at/above topM.
    const topM = craftAirThicknessM(refRing);
    let prev = airDensityAt(refRing, 0);
    for (const h of [2_000, 8_500, 17_000, 25_500, 27_000, 29_000, 29_900]) {
      const rho = airDensityAt(refRing, h);
      expect(rho).toBeGreaterThan(0);
      expect(rho).toBeLessThan(prev);
      prev = rho;
    }
    expect(airDensityAt(refRing, topM)).toBe(0);
    expect(airDensityAt(refRing, topM + 10_000)).toBe(0);

    // Rim wall cap when rimWallHeightM * 0.95 < 30_000 / g.
    expect(craftAirThicknessM({ gravityG: 1, rimWallHeightM: 10_000 })).toBe(9_500);
    expect(airDensityAt({ atmosphere: atmo(1), gravityG: 1, rimWallHeightM: 10_000 }, 9_500)).toBe(
      0,
    );

    // Vacuum ring returns exact 0 everywhere.
    const vacuum = { atmosphere: atmo(0), gravityG: 1, rimWallHeightM: 50_000 };
    expect(airDensityAt(vacuum, 0)).toBe(0);
    expect(airDensityAt(vacuum, 100)).toBe(0);
    expect(
      airDensityAt({ atmosphere: atmo(Number.NaN), gravityG: 1, rimWallHeightM: 50_000 }, 0),
    ).toBe(0);

    // Inverse gravity scaling: 2 g halves atmosphere thickness and scale height.
    const heavy = { atmosphere: atmo(1), gravityG: 2, rimWallHeightM: 50_000 };
    expect(craftAirThicknessM(heavy)).toBe(AIR_THICKNESS_1G_M / 2);
    expect(airDensityAt(heavy, 4_250)).toBeCloseTo(Math.exp(-1), 6);
    expect(airDensityAt(heavy, AIR_THICKNESS_1G_M / 2)).toBe(0);
  });

  it('has exact rotating-frame cylindrical acceleration signs and anti-spin zero-g cancellation', () => {
    const R = 1e6;
    const g = STANDARD_GRAVITY_MPS2;
    const omega = Math.sqrt(g / R);
    const out = { aS: 0, aU: 0, aH: 0 };

    // At rest on datum: outward acceleration = -g, zero Coriolis.
    rotatingFrameAccel(R, omega, 0, 0, 0, out);
    expect(out.aS).toBe(0);
    expect(out.aU).toBe(0);
    expect(out.aH).toBeCloseTo(-g, 10);

    // Spinward flight (velS > 0): heavier apparent weight (|aH| > g).
    rotatingFrameAccel(R, omega, 0, 500, 0, out);
    expect(Math.abs(out.aH)).toBeGreaterThan(g);
    expect(out.aH).toBeLessThan(-g);

    // Anti-spinward flight cancelling omega * rEff: exact 0 outward acceleration!
    const h = 5_000;
    const rEff = R - h;
    rotatingFrameAccel(R, omega, h, -omega * rEff, 0, out);
    expect(out.aH).toBe(-0);
    expect(Math.abs(out.aH)).toBe(0);

    // Ascending toward axis (velH > 0): drifts spinward (+s).
    rotatingFrameAccel(R, omega, 0, 0, 100, out);
    expect(out.aS).toBeGreaterThan(0);
    expect(out.aS).toBeCloseTo(2 * omega * 100, 12);

    // Descending toward floor (velH < 0): lags anti-spinward (-s).
    rotatingFrameAccel(R, omega, 0, 0, -100, out);
    expect(out.aS).toBeLessThan(0);
    expect(out.aS).toBeCloseTo(-2 * omega * 100, 12);

    // Axial motion experiences zero Coriolis acceleration (aU === 0).
    expect(out.aU).toBe(0);

    // Axis singularity guard clamps rEff to MIN_AXIS_CLEARANCE_M.
    rotatingFrameAccel(R, omega, R + 500, 0, 0, out);
    expect(Number.isFinite(out.aH)).toBe(true);
    expect(out.aH).toBeCloseTo(-omega * omega * MIN_AXIS_CLEARANCE_M, 10);
  });

  it('guards nullish ring and out parameters cleanly', () => {
    expect(safeGravityG(null)).toBe(1);
    expect(ringGravityMps2(null)).toBeCloseTo(STANDARD_GRAVITY_MPS2, 10);
    expect(ringOmegaRadS(null)).toBe(0);
    expect(craftAirThicknessM(null)).toBeGreaterThan(0);
    expect(airDensityAt(null, 0)).toBe(0);
    const out = rotatingFrameAccel(
      1e6,
      0.003,
      0,
      0,
      0,
      null as unknown as { aS: number; aU: number; aH: number },
    );
    expect(Number.isFinite(out.aH)).toBe(true);
  });
});
