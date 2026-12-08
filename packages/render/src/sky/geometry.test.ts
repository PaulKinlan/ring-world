// Tests for sky/geometry.ts (docs/tasks/render-sky.md Step 1):
// - elevation and apparent arch width at angle phi match docs/design/01-physics-and-scale.md
// - hit sNorm is continuous across s = 0
// - precision on a great ring near s = 0, C/2, and C (including float32 GPU evaluation!)
// - rim walls, air path lengths, shadow plate cylinder, inertial starfield, and 2 m .. 100,000 km heights
import { TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  airPathAirmasses,
  airPathAirmassesF32,
  archApparentWidthRad,
  archDistanceM,
  archElevationRad,
  centralStarVector,
  clampSkyBasinHeightM,
  intersectPlateRing,
  intersectRimWalls,
  intersectRing,
  intersectRingF32,
  localToInertial,
  makeSkyCameraSetup,
  SKY_BASIN_MIN_EH,
  SKY_BASIN_MIN_H_M,
} from './geometry.ts';
import { SKY_PRESETS, skyPresetById } from './presets.ts';

const TWO_PI = 2 * Math.PI;

/** Shortest wrapped difference between two sNorm values in [0, 1). */
function wrappedDiff(a: number, b: number): number {
  let d = (b - a) % 1;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  return d;
}

describe('sky geometry against 01-physics-and-scale formulas', () => {
  it('matches arch elevation phi/2 and distance 2*r*sin(phi/2) across all presets', () => {
    const phis = [0.15, 0.5, 1.0, Math.PI / 2, 2.2, Math.PI];
    for (const preset of SKY_PRESETS) {
      const ring = preset.spec;
      // Camera on the floor at u = 0, h = 0 (exact geometric ideal of 01).
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 0);
      for (const phi of phis) {
        const el = archElevationRad(phi);
        expect(el).toBeCloseTo(phi / 2, 12);
        const dx = Math.cos(el);
        const dz = Math.sin(el);
        const hit = intersectRing(setup, dx, 0, dz);
        expect(hit).not.toBeNull();
        if (!hit) continue;
        expect(hit.side).toBe('inner');
        // At phi = pi, atan2(0, -1) = pi.
        expect(Math.abs(hit.phiRad - phi)).toBeLessThan(1e-9);
        const expectedDist = archDistanceM(phi, ring.radiusM);
        expect(Math.abs(hit.distanceM - expectedDist) / expectedDist).toBeLessThan(1e-9);
        expect(hit.uNorm).toBeCloseTo(0, 12);
      }
    }
  });

  it('matches apparent arch width w / (2*r*sin(phi/2)) at angle phi', () => {
    // Check narrow-to-moderate arch presets where small-angle approximation w/(2r sin(phi/2))
    // is accurate within 1% (exact edge angle is 2 * atan(w / (4 * r * sin(phi/2)))).
    const testCases = [
      { id: 'great' as const, phis: [0.3, 1.0, Math.PI] },
      { id: 'orbital' as const, phis: [0.3, 1.0, Math.PI] },
      { id: 'tuned' as const, phis: [0.8, Math.PI / 2, Math.PI] },
      { id: 'small' as const, phis: [0.5, Math.PI / 2, Math.PI] },
    ];
    for (const { id, phis } of testCases) {
      const ring = skyPresetById(id).spec;
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 0);
      for (const phi of phis) {
        const el = archElevationRad(phi);
        // Binary search the half-angle beta (in the plane perpendicular to the ray at elevation el)
        // where the ray leaves the arch (|uNorm| === 1).
        const fx = Math.cos(el);
        const fz = Math.sin(el);
        let lo = 0;
        let hi = Math.PI / 2 - 1e-4;
        for (let iter = 0; iter < 60; iter++) {
          const mid = 0.5 * (lo + hi);
          const cb = Math.cos(mid);
          const sb = Math.sin(mid);
          const hit = intersectRing(setup, fx * cb, sb, fz * cb);
          if (hit !== null) lo = mid;
          else hi = mid;
        }
        const measuredWidthRad = 2 * lo;
        const formula01 = archApparentWidthRad(phi, ring.widthM, ring.radiusM);
        // Exact spherical-tangent edge width is 2 * atan(formula01 / 2); for small angles both agree closely.
        const exactWidth = 2 * Math.atan(formula01 / 2);
        expect(Math.abs(measuredWidthRad - exactWidth) / exactWidth).toBeLessThan(1e-5);
        expect(Math.abs(measuredWidthRad - formula01) / formula01).toBeLessThan(0.01);
      }
    }
  });

  it('matches 01 ground rise d^2 / (2*r) for horizontal ray from height h', () => {
    const great = skyPresetById('great').spec;
    const h = 100; // 100 m above floor
    const setup = makeSkyCameraSetup(great, 0, 0, 0, h);
    // Horizontal ray along +s: hits cylinder when d^2 / (2r) = h -> d = sqrt(2*r*h).
    const hit = intersectRing(setup, 1, 0, 0);
    expect(hit).not.toBeNull();
    if (!hit) return;
    const expected = Math.sqrt(2 * great.radiusM * h);
    expect(Math.abs(hit.distanceM - expected) / expected).toBeLessThan(1e-6);
  });
});

describe('sky geometry continuity and precision on a great ring (21 rule 5)', () => {
  const great = skyPresetById('great').spec;
  const tiles = great.circumferenceM / TILE_BASE_M;

  it('keeps sNorm continuous across the s = 0 seam', () => {
    // 10 m before s = C and 10 m after s = 0
    const before = makeSkyCameraSetup(great, tiles - 1, TILE_BASE_M - 10, 0, 2);
    const after = makeSkyCameraSetup(great, 0, 10, 0, 2);
    const el = 0.6;
    const dx = Math.cos(el);
    const dz = Math.sin(el);
    const hitBefore = intersectRing(before, dx, 0, dz);
    const hitAfter = intersectRing(after, dx, 0, dz);
    expect(hitBefore).not.toBeNull();
    expect(hitAfter).not.toBeNull();
    if (!hitBefore || !hitAfter) return;

    // 20 m step round a 9.6e11 m ring is ~2.08e-11 in sNorm.
    const expectedDelta = 20 / great.circumferenceM;
    const diff = wrappedDiff(hitBefore.sNorm, hitAfter.sNorm);
    expect(Math.abs(diff - expectedDelta)).toBeLessThan(1e-13);

    // Also test a ray crossing s = 0 directly (camera just before seam looking +s into s > 0).
    const crossBefore = makeSkyCameraSetup(great, tiles - 1, TILE_BASE_M - 1, 0, 2);
    const hitCross = intersectRing(crossBefore, Math.cos(0.2), 0, Math.sin(0.2));
    expect(hitCross).not.toBeNull();
    if (!hitCross) return;
    expect(hitCross.sNorm).toBeGreaterThanOrEqual(0);
    expect(hitCross.sNorm).toBeLessThan(1);
    // phi = 0.4 rad -> sNorm should be ~0.4 / 2pi ≈ 0.06366 (wrapped cleanly across 0).
    expect(hitCross.sNorm).toBeCloseTo(0.4 / TWO_PI, 6);
  });

  it('preserves precision at s near 0, C/2, and C on a great ring (both f64 and f32 shader mirror)', () => {
    const positions = [
      { label: 'near 0', ts0: 0, s: 1.5 },
      { label: 'near C/2', ts0: Math.floor(tiles / 2), s: 1.5 },
      { label: 'near C', ts0: tiles - 1, s: TILE_BASE_M - 1.5 },
    ];
    // Test downward ground ray (h = 2 m, 30 deg down -> exact 4 m), horizontal, and overhead arch!
    const rays: readonly { label: string; dx: number; dy: number; dz: number }[] = [
      { label: 'ground 30° down', dx: Math.sqrt(3) / 2, dy: 0, dz: -0.5 },
      { label: 'horizon', dx: 1, dy: 0, dz: 0 },
      { label: 'arch 30° up', dx: Math.sqrt(3) / 2, dy: 0, dz: 0.5 },
      { label: 'zenith arch', dx: 0, dy: 0, dz: 1 },
    ];

    const refSetup = makeSkyCameraSetup(great, 0, 1.5, 0, 2);
    for (const ray of rays) {
      const refF64 = intersectRing(refSetup, ray.dx, ray.dy, ray.dz);
      expect(refF64).not.toBeNull();
      if (!refF64) continue;

      for (const pos of positions) {
        const setup = makeSkyCameraSetup(great, pos.ts0, pos.s, 0, 2);
        const h64 = intersectRing(setup, ray.dx, ray.dy, ray.dz);
        const h32 = intersectRingF32(setup, ray.dx, ray.dy, ray.dz);
        expect(h64).not.toBeNull();
        expect(h32).not.toBeNull();
        if (!h64 || !h32) continue;

        // Relative distance & phi must be identical around the ring regardless of camera s!
        expect(Math.abs(h64.distanceM - refF64.distanceM) / refF64.distanceM).toBeLessThan(1e-12);
        expect(Math.abs(h64.phiRad - refF64.phiRad)).toBeLessThan(1e-12);
        // Float32 mirror must also hold high accuracy even at h = 2 m (eh = 1.3e-11)!
        expect(Math.abs(h32.distanceM - h64.distanceM) / h64.distanceM).toBeLessThan(1e-5);
        expect(Math.abs(h32.phiRad - h64.phiRad)).toBeLessThan(1e-5);
      }
    }

    // Specifically verify 2 m height looking 30° down hits at 4.0 m in float32 (no cancellation!).
    const lowHit = intersectRingF32(refSetup, Math.sqrt(3) / 2, 0, -0.5);
    expect(lowHit).not.toBeNull();
    expect(lowHit?.distanceM).toBeCloseTo(4.0, 4);
  });
});

describe('rim walls, high altitude (2 m to 100,000 km), atmosphere paths, plates, and starfield', () => {
  it('intersects analytic rim walls at u = ±W/2 up to rimWallHeightM and misses above', () => {
    const small = skyPresetById('small').spec; // R = 5,000 km, W = 320 km, wall = 220 km
    const setup = makeSkyCameraSetup(small, 0, 0, 0, 1000);
    // Looking straight across toward +W/2 (dy = 1, dx = 0, dz = 0): wall is 160 km away, height 1 km < 220 km.
    const hitPlus = intersectRimWalls(setup, 0, 1, 0);
    expect(hitPlus).not.toBeNull();
    expect(hitPlus?.sideSign).toBe(1);
    expect(hitPlus?.distanceM).toBeCloseTo(small.widthM / 2, -1);
    expect(hitPlus?.wallHNorm).toBeCloseTo(1000 / small.rimWallHeightM, 3);

    // Looking across toward -W/2
    const hitMinus = intersectRimWalls(setup, 0, -1, 0);
    expect(hitMinus).not.toBeNull();
    expect(hitMinus?.sideSign).toBe(-1);

    // Looking steep enough to clear the 220 km rim wall at 160 km distance (atan(220/160) ≈ 54 deg)
    const highAngle = 1.25; // ~71.6 deg up
    const missWall = intersectRimWalls(setup, 0, Math.cos(highAngle), Math.sin(highAngle));
    expect(missWall).toBeNull();
  });

  it('handles camera heights from 2 m up to 100,000 km (including past the axis on small rings)', () => {
    const small = skyPresetById('small').spec; // R = 5,000 km -> h = 100,000 km is eh = 20 (outside!)
    // At the axis (h = R)
    const atAxis = makeSkyCameraSetup(small, 0, 0, 0, small.radiusM);
    const downFromAxis = intersectRing(atAxis, 0, 0, -1);
    expect(downFromAxis).not.toBeNull();
    expect(downFromAxis?.side).toBe('inner');
    expect(downFromAxis?.distanceM).toBeCloseTo(small.radiusM, -1);

    // Far past the axis (h = 100,000 km = 1e8 m, eh = 20) looking straight back toward the ring (-z)
    const farOut = makeSkyCameraSetup(small, 0, 0, 0, 1e8);
    // Straight down hits the near outer hull at distance h - 2R = 90,000 km
    const outerHit = intersectRing(farOut, 0, 0, -1);
    expect(outerHit).not.toBeNull();
    expect(outerHit?.side).toBe('outer');
    expect(outerHit?.distanceM).toBeCloseTo(1e8 - 2 * small.radiusM, -2);

    // Offset in +u by 2,000 km aiming at u = 0 on the far inner surface (distance 100,000 km):
    // at the near hull (90,000 km away), u = 200 km > W/2 (160 km), so the ray clears the near
    // hull and lands on the sunlit inner surface on the far side!
    const offsetOut = makeSkyCameraSetup(small, 0, 0, 2_000_000, 1e8);
    const dirY = -2_000_000;
    const dirZ = -1e8;
    const len = Math.hypot(dirY, dirZ);
    const farInner = intersectRing(offsetOut, 0, dirY / len, dirZ / len);
    expect(farInner).not.toBeNull();
    expect(farInner?.side).toBe('inner');
  });

  it('computes physically consistent airmasses inside and above the atmosphere', () => {
    const great = skyPresetById('great').spec;
    // Standing on the floor looking straight up: 1 airmass near + 1 airmass on the far arch.
    const onGround = makeSkyCameraSetup(great, 0, 0, 0, 0);
    const zenithHit = intersectRing(onGround, 0, 0, 1);
    expect(zenithHit).not.toBeNull();
    const zenithAir = airPathAirmasses(onGround, 0, 0, 1, zenithHit?.tRadius ?? 1e9, 1e9, true);
    expect(zenithAir.m1).toBeCloseTo(1.0, 4);
    expect(zenithAir.m2).toBeCloseTo(1.0, 4);

    // Looking at 30 deg elevation: ~2 airmasses near (1/sin(30°)) and ~2 airmasses on far arch.
    const el = Math.PI / 6;
    const hit30 = intersectRing(onGround, Math.cos(el), 0, Math.sin(el));
    const air30 = airPathAirmasses(
      onGround,
      Math.cos(el),
      0,
      Math.sin(el),
      hit30?.tRadius ?? 1e9,
      1e9,
      true,
    );
    expect(air30.m1).toBeCloseTo(2.0, 2);
    expect(air30.m2).toBeCloseTo(2.0, 2);

    // Above atmosphere (h = 100 km > 30 km): m1 = 0 (vacuum), looking straight down has m2 = 1.
    const inSpace = makeSkyCameraSetup(great, 0, 0, 0, 100_000);
    const downHit = intersectRing(inSpace, 0, 0, -1);
    const downAir = airPathAirmasses(inSpace, 0, 0, -1, downHit?.tRadius ?? 1e9, 1e9, true);
    expect(downAir.m1).toBe(0);
    expect(downAir.m2).toBeCloseTo(1.0, 4);

    // Float32 cancellation regression (Copilot #139): at the great-ring zenith, airOverR ~ 1.96e-7
    // is smaller than float32 ULP at t = 2.0 (2.38e-7), so naive tEnd - tReenter jumps in 0.61 steps.
    // The rationalized far-shell formula must keep f32 m2 accurate across zenith, 30°, and 100 km.
    const onGround2m = makeSkyCameraSetup(great, 0, 0, 0, 2);
    const f32Zenith = airPathAirmassesF32(
      onGround2m,
      0,
      1,
      intersectRingF32(onGround2m, 0, 0, 1)?.tRadius ?? 2,
      1e20,
      true,
    );
    expect(Math.abs(f32Zenith.m2 - 1.0)).toBeLessThan(1e-4);

    const f32El30 = airPathAirmassesF32(
      onGround2m,
      Math.cos(el),
      Math.sin(el),
      intersectRingF32(onGround2m, Math.cos(el), 0, Math.sin(el))?.tRadius ?? 1,
      1e20,
      true,
    );
    expect(Math.abs(f32El30.m2 - 2.0)).toBeLessThan(2e-3);

    const f32Space = airPathAirmassesF32(
      inSpace,
      0,
      -1,
      intersectRingF32(inSpace, 0, 0, -1)?.tRadius ?? 1,
      1e20,
      true,
    );
    expect(f32Space.m1).toBe(0);
    expect(Math.abs(f32Space.m2 - 1.0)).toBeLessThan(1e-4);
  });

  it('transitions airmasses smoothly across the discAir = 0 tangent on compact bishop rings (#608)', () => {
    const base = skyPresetById('small').spec;
    const bishop = {
      ...base,
      radiusM: 1_000_000,
      circumferenceM: TWO_PI * 1_000_000,
      widthM: 500_000,
      rimWallHeightM: 200_000,
    };
    const setup = makeSkyCameraSetup(bishop, 0, 0, 0, 46);
    const tangentEl = Math.asin(Math.sqrt(setup.cAir) / setup.rc);
    const eps = 1e-4;

    // On-arch ray crossing from discAir < 0 to discAir > 0 must show no jump in m1 or m2.
    const belowEl = tangentEl - eps;
    const aboveEl = tangentEl + eps;
    const hitBelow = intersectRing(setup, Math.cos(belowEl), 0, Math.sin(belowEl));
    const hitAbove = intersectRing(setup, Math.cos(aboveEl), 0, Math.sin(aboveEl));
    expect(hitBelow).not.toBeNull();
    expect(hitAbove).not.toBeNull();
    const archBelow = airPathAirmasses(
      setup,
      Math.cos(belowEl),
      0,
      Math.sin(belowEl),
      hitBelow?.tRadius ?? 0,
      Number.POSITIVE_INFINITY,
      true,
    );
    const archAbove = airPathAirmasses(
      setup,
      Math.cos(aboveEl),
      0,
      Math.sin(aboveEl),
      hitAbove?.tRadius ?? 0,
      Number.POSITIVE_INFINITY,
      true,
    );
    expect(Math.abs(archAbove.m1 - archBelow.m1)).toBeLessThan(0.05);
    expect(Math.abs(archAbove.m2 - archBelow.m2)).toBeLessThan(0.05);

    // Off-arch open-sky ray capped by tWallPlane beyond tReenter must also cross seamlessly.
    const tWall = 0.42;
    const openBelow = airPathAirmasses(
      setup,
      Math.cos(belowEl),
      0,
      Math.sin(belowEl),
      Number.POSITIVE_INFINITY,
      tWall,
      false,
    );
    const openAbove = airPathAirmasses(
      setup,
      Math.cos(aboveEl),
      0,
      Math.sin(aboveEl),
      Number.POSITIVE_INFINITY,
      tWall,
      false,
    );
    expect(Math.abs(openAbove.m1 - openBelow.m1)).toBeLessThan(0.05);
    expect(openAbove.m2).toBe(0);

    // Float32 mirror tracks float64 tightly just above the tangent.
    const f32Above = airPathAirmassesF32(
      setup,
      Math.cos(aboveEl),
      Math.sin(aboveEl),
      hitAbove?.tRadius ?? 0,
      1e20,
      true,
    );
    expect(Math.abs(f32Above.m1 - archAbove.m1)).toBeLessThan(1e-3);
    expect(Math.abs(f32Above.m2 - archAbove.m2)).toBeLessThan(1e-3);

    // Steep zenith ray clears the 12 * airOverR grazing band completely and keeps exact remaining airmass.
    const zenithHit = intersectRing(setup, 0, 0, 1);
    const zenithAir = airPathAirmasses(
      setup,
      0,
      0,
      1,
      zenithHit?.tRadius ?? 2,
      Number.POSITIVE_INFINITY,
      true,
    );
    expect(zenithAir.m1).toBeCloseTo(1 - setup.eh / setup.airOverR, 6);
    expect(zenithAir.m2).toBeCloseTo(1.0, 6);
  });

  it('tilts the central star direction toward u = 0 when camera is offset toward a rim wall', () => {
    const great = skyPresetById('great').spec;
    const atRim = makeSkyCameraSetup(great, 0, 0, great.widthM * 0.5, 100);
    const star = centralStarVector(atRim);
    const expectedAngle = Math.atan2(-great.widthM * 0.5, great.radiusM - 100);
    // ~-0.00523 rad (~-0.30°), larger than the star's 0.27° radius and matching @arcward/light.
    expect(Math.atan2(star.dir[1], star.dir[2])).toBeCloseTo(expectedAngle, 9);
    expect(star.dir[1]).toBeLessThan(-0.005);
    expect(star.distRadius).toBeGreaterThan(1 - 1e-6);
  });

  it('aligns shadow plate zenith intersection with light phase and turns starfield inertially', () => {
    const great = skyPresetById('great').spec;
    if (great.light.kind !== 'squares') throw new Error('expected squares');
    const { count, plateRadiusM, angularLength, periodS } = great.light.plates;
    const dayS = periodS / count;

    // At timeS = 0, phase = 0, plate 0 is centred at sNorm = 0 -> looking straight up from s = 0 hits plate!
    const setupEclipse = makeSkyCameraSetup(great, 0, 0, 0, 10, 0);
    const plateHit = intersectPlateRing(
      setupEclipse,
      0,
      0,
      1,
      plateRadiusM / great.radiusM,
      great.star.angularRadiusRad,
      0,
      count,
      0.5 * angularLength,
    );
    expect(plateHit.nearHit).toBe(true);

    // Half a day later (timeS = dayS / 2), slotPhase0 = 0.5 -> zenith is centred in the sunlit gap!
    const setupNoon = makeSkyCameraSetup(great, 0, 0, 0, 10, dayS * 0.5);
    const noonHit = intersectPlateRing(
      setupNoon,
      0,
      0,
      1,
      plateRadiusM / great.radiusM,
      great.star.angularRadiusRad,
      0.5,
      count,
      0.5 * angularLength,
    );
    expect(noonHit.nearHit).toBe(false);

    // Inertial starfield invariance: an orbital sun direction transforms to a constant celestial vector
    // regardless of camera position sNorm and ring spin timeS.
    const orbital = skyPresetById('orbital').spec;
    if (orbital.light.kind !== 'orbital') throw new Error('expected orbital');
    const tilt = orbital.light.orbit.tiltRad;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const samples = [
      { ts0: 0, s: 0, t: 0 },
      { ts0: 12345, s: 17.5, t: orbital.rotationS * 0.37 },
      {
        ts0: Math.floor(orbital.circumferenceM / TILE_BASE_M) - 1,
        s: 63.1,
        t: orbital.rotationS * 12.8,
      },
    ];
    for (const { ts0, s, t } of samples) {
      const stp = makeSkyCameraSetup(orbital, ts0, s, 0, 10, t);
      const psi = stp.camAngleRad + stp.spinPhaseRad;
      const sx = ct * Math.sin(psi);
      const sy = st;
      const sz = ct * Math.cos(psi);
      const inertial = localToInertial(sx, sy, sz, stp.inertialAngleRad);
      expect(inertial[0]).toBeCloseTo(0, 9);
      expect(inertial[1]).toBeCloseTo(st, 9);
      expect(inertial[2]).toBeCloseTo(ct, 9);
    }
  });

  it('clamps below-datum habitable basin heights above datum while preserving deep-space views (#793)', () => {
    const orbital = skyPresetById('orbital').spec;
    const halfW = 0.5 * orbital.widthM;

    // Below-datum basin heights inside rim walls clamp to SKY_BASIN_MIN_H_M so cCyl > 0 and
    // upward rays hit the inner arch instead of the dark exterior hull.
    for (const h of [0, -0.05, -0.1, -203.4, -5000]) {
      const clamped = clampSkyBasinHeightM(orbital, 0, h);
      expect(clamped).toBe(SKY_BASIN_MIN_H_M);
      const setup = makeSkyCameraSetup(orbital, 0, 0, 0, clamped, 0);
      expect(setup.eh).toBeGreaterThan(0);
      expect(setup.cCyl).toBeGreaterThan(0);
      const upHit = intersectRing(setup, 0, 0, 1);
      expect(upHit?.side).toBe('inner');
    }

    // Above-datum heights pass through unchanged.
    for (const h of [1.7, 22, 40_000, 1e8]) {
      expect(clampSkyBasinHeightM(orbital, 0, h)).toBe(h);
    }

    // Cameras outside rim walls or far below the ring hull (<= SKY_BASIN_MIN_EH * R) stay unclamped.
    expect(clampSkyBasinHeightM(orbital, halfW + 1000, -50)).toBe(-50);
    const deepBelow = SKY_BASIN_MIN_EH * orbital.radiusM - 1000;
    expect(clampSkyBasinHeightM(orbital, 0, deepBelow)).toBe(deepBelow);
    expect(Number.isNaN(clampSkyBasinHeightM(orbital, 0, Number.NaN))).toBe(true);
  });
});
