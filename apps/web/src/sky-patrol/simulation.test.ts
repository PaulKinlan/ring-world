import { absS, type Feature, TILE_BASE_M } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  bearingFromDelta,
  computeWingGlint,
  createSkyPatrolSimState,
  cycleSkyPatrolFocus,
  stepSkyPatrol,
} from './simulation.ts';

describe('sky-patrol deterministic simulation & guards', () => {
  it('produces deterministic soaring flocks and Ringwing sky-patrol traffic across identical inputs', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const observer = {
      pos: { ts0: 120, s: 12, u: 0, h: 45 },
      yawRad: 0.25,
      pitchRad: 0.18,
    };

    const s1 = createSkyPatrolSimState();
    const s2 = createSkyPatrolSimState();
    const a = stepSkyPatrol(s1, { spec, observer, timeS: 42_000, groundElevationM: 40 });
    const b = stepSkyPatrol(s2, { spec, observer, timeS: 42_000, groundElevationM: 40 });

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.flyers).toEqual(b?.flyers);
    expect(a?.thermals).toEqual(b?.thermals);
    expect(a?.telemetry.flockCount).toBeGreaterThan(0);
    expect(a?.telemetry.patrolCount).toBe(9);
    expect(a?.telemetry.leadSighting?.isFocused).toBe(true);

    const later = stepSkyPatrol(s1, { spec, observer, timeS: 42_010, groundElevationM: 40 });
    expect(later?.flyers[0]?.pos).not.toEqual(a?.flyers[0]?.pos);
  });

  it('integrates @arcward/sim feature thermal columns into soaring lift and stays seam-safe', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const tilesAround = Math.floor(spec.circumferenceM / TILE_BASE_M);
    // Stand just short of the great-ring wrap seam.
    const observerPos = { ts0: tilesAround - 2, s: 32, u: 100, h: 80 };
    const observer = { pos: observerPos, yawRad: 0, pitchRad: 0.2 };

    const spireFeature: Feature = {
      id: 'test-spire-1',
      kind: 'peak',
      pos: { ts0: 1, s: 16, u: 120, h: 90 },
      sizeM: 480,
      score: 0.9,
      placeName: 'Spire Crown',
    } as unknown as Feature;

    const state = createSkyPatrolSimState();
    const snap = stepSkyPatrol(state, {
      spec,
      observer,
      timeS: 42_500,
      features: [spireFeature],
      groundElevationM: 75,
    });

    expect(snap).not.toBeNull();
    expect(snap?.thermals.some((t) => t.id.startsWith('sim-thermal-'))).toBe(true);
    expect(snap?.telemetry.maxThermalLiftMps).toBeGreaterThan(0);
    for (const f of snap?.flyers ?? []) {
      expect(Number.isFinite(f.distanceM)).toBe(true);
      expect(Number.isFinite(f.bearingDeg)).toBe(true);
      expect(Number.isFinite(f.elevationDeg)).toBe(true);
      expect(f.distanceM).toBeGreaterThanOrEqual(0);
      expect(f.bearingDeg).toBeGreaterThanOrEqual(0);
      expect(f.bearingDeg).toBeLessThan(360);
    }

    // Extreme ts0 beyond float64 exact integer range wraps cleanly without NaN.
    const extremeSnap = stepSkyPatrol(state, {
      spec,
      observer: { pos: { ts0: 1e14, s: 5, u: 0, h: 50 }, yawRad: 0, pitchRad: 0 },
      timeS: 42_500,
    });
    expect(extremeSnap).not.toBeNull();
    expect(Number.isFinite(absS(extremeSnap?.flyers[0]?.pos ?? observerPos))).toBe(true);
  });

  it('computes specular wing sun-glint cleanly and damps under reducedMotion', () => {
    const sy = Math.sin(0.35);
    const cz = Math.cos(0.35);
    const glintAligned = computeWingGlint(0, 0.35, 0, sy, cz, [0, sy, cz], 1, 1_200, false);
    const glintReduced = computeWingGlint(0, 0.35, 0, sy, cz, [0, sy, cz], 1, 1_200, true);
    const glintDark = computeWingGlint(0, 0.35, 0, sy, cz, [0, 0, 1], 0, 1_200, false);
    const glintNaN = computeWingGlint(Number.NaN, 0, 1, 0, 1, [0, 0, 1], 1, Number.NaN, false);

    expect(glintAligned).toBeGreaterThan(0.5);
    expect(glintReduced).toBeLessThanOrEqual(0.45);
    expect(glintDark).toBe(0);
    expect(glintNaN).toBe(0);
  });

  it('guards malformed specs/poses and cycles focus deterministically', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const state = createSkyPatrolSimState();

    expect(
      stepSkyPatrol(state, {
        spec: { ...spec, circumferenceM: -1 },
        observer: { pos: { ts0: 0, s: 0, u: 0, h: 10 }, yawRad: 0, pitchRad: 0 },
        timeS: 100,
      }),
    ).toBeNull();
    expect(
      stepSkyPatrol(state, {
        spec,
        observer: { pos: { ts0: Number.NaN, s: 0, u: 0, h: 10 }, yawRad: 0, pitchRad: 0 },
        timeS: 100,
      }),
    ).toBeNull();
    expect(cycleSkyPatrolFocus(state)).toBeNull();

    const snap = stepSkyPatrol(state, {
      spec,
      observer: { pos: { ts0: 10, s: 0, u: 0, h: 20 }, yawRad: 0, pitchRad: 0.1 },
      timeS: 42_000,
    });
    expect(snap?.flyers.length).toBeGreaterThan(2);
    const firstId = snap?.telemetry.leadSighting?.id;
    const second = cycleSkyPatrolFocus(state);
    expect(second).not.toBeNull();
    expect(second?.id).not.toBe(firstId);

    expect(bearingFromDelta(0, 0)).toBe(0);
    expect(bearingFromDelta(-1, 0)).toBe(180);
    expect(bearingFromDelta(0, -1)).toBe(270);
  });
});
