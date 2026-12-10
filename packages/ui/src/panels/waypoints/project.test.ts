import { CIRC_QUANTUM_M, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  estimateSurveyHitPos,
  projectRingPos,
  ringCircumferenceM,
  type ViewPose,
} from './project.ts';

// Quantised small ring (~1,048 km circumference, exact multiple of 262,144 m).
const SMALL_C = CIRC_QUANTUM_M * 4;
const SMALL_R = SMALL_C / (Math.PI * 2);
const SMALL_TILES = SMALL_C / TILE_BASE_M;

// Great-ring scale (~9.6e11 m circumference, exact multiple of 262,144 m).
const GREAT_C = CIRC_QUANTUM_M * 3_662_109;
const GREAT_R = GREAT_C / (Math.PI * 2);

const W = 1280;
const H = 720;
const FOV = Math.PI / 2;

const pose = (over: Partial<ViewPose> = {}): ViewPose => ({
  pos: { ts0: 0, s: 0, u: 0, h: 0 },
  yaw: 0,
  pitch: 0,
  fovRad: FOV,
  ...over,
});

describe('waypoint cylindrical ring projection', () => {
  it('projects a dead-ahead point to viewport centre and offsets right (+u) and up (+h)', () => {
    const ahead = projectRingPos(pose(), { ts0: 1, s: 36, u: 0, h: 0 }, SMALL_R, W, H, SMALL_C);
    expect(ahead.offScreen).toBe(false);
    expect(ahead.behind).toBe(false);
    expect(ahead.distanceM).toBeCloseTo(100, 1);
    expect(ahead.x).toBeCloseTo(W / 2, 1);
    // On the small ~167 km ring, 100 m ahead curves ~0.03 m (~0.11 px) upward toward the axis.
    expect(Math.abs(ahead.y - H / 2)).toBeLessThan(0.25);

    const rightUp = projectRingPos(pose(), { ts0: 1, s: 36, u: 50, h: 25 }, SMALL_R, W, H, SMALL_C);
    expect(rightUp.offScreen).toBe(false);
    expect(rightUp.x).toBeGreaterThan(W / 2);
    expect(rightUp.y).toBeLessThan(H / 2);
  });

  it('wraps cleanly across the s = 0 seam in both directions', () => {
    const forward = projectRingPos(
      pose({ pos: { ts0: SMALL_TILES - 1, s: 54, u: 0, h: 0 }, yaw: 0 }),
      { ts0: 0, s: 10, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(forward.offScreen).toBe(false);
    expect(forward.behind).toBe(false);
    expect(forward.distanceM).toBeCloseTo(20, 2);
    expect(forward.x).toBeCloseTo(W / 2, 1);

    const backwardFacing = projectRingPos(
      pose({ pos: { ts0: 0, s: 10, u: 0, h: 0 }, yaw: Math.PI }),
      { ts0: SMALL_TILES - 1, s: 54, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(backwardFacing.offScreen).toBe(false);
    expect(backwardFacing.distanceM).toBeCloseTo(20, 2);
    expect(backwardFacing.x).toBeCloseTo(W / 2, 1);
  });

  it('projects a waypoint on the overhead arch (phi = pi/2) onto centre when pitched up pi/4', () => {
    const quarter = projectRingPos(
      pose({ pitch: Math.PI / 4 }),
      { ts0: SMALL_TILES / 4, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(quarter.offScreen).toBe(false);
    expect(quarter.behind).toBe(false);
    expect(quarter.x).toBeCloseTo(W / 2, 2);
    expect(quarter.y).toBeCloseTo(H / 2, 2);
    expect(quarter.distanceM).toBeCloseTo(SMALL_R * Math.SQRT2, -1);

    // Turning away horizontally moves the arch marker left of centre.
    const turned = projectRingPos(
      pose({ yaw: 0.3, pitch: Math.PI / 4 }),
      { ts0: SMALL_TILES / 4, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(turned.x).toBeLessThan(W / 2);
  });

  it('avoids vertical cancellation on great-ring local waypoints', () => {
    const farTile = Math.floor(GREAT_C / TILE_BASE_M / 2);
    const local = projectRingPos(
      pose({ pos: { ts0: farTile, s: 10, u: 0, h: 1.7 } }),
      { ts0: farTile + 2, s: 32, u: 0, h: 1.7 },
      GREAT_R,
      W,
      H,
      GREAT_C,
    );
    expect(local.offScreen).toBe(false);
    expect(local.distanceM).toBeCloseTo(150, 3);
    expect(local.x).toBeCloseTo(W / 2, 2);
    expect(local.y).toBeCloseTo(H / 2, 2);
  });

  it('clamps off-screen and behind-camera targets without flipping left and right', () => {
    const margin = 30;
    const behindRight = projectRingPos(
      pose(),
      { ts0: SMALL_TILES - 2, s: 0, u: 80, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
      margin,
    );
    expect(behindRight.behind).toBe(true);
    expect(behindRight.offScreen).toBe(true);
    expect(behindRight.x).toBeCloseTo(W - margin, 2);
    expect(Math.abs(behindRight.arrowDeg)).toBeLessThan(20);

    const behindLeft = projectRingPos(
      pose(),
      { ts0: SMALL_TILES - 2, s: 0, u: -80, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
      margin,
    );
    expect(behindLeft.behind).toBe(true);
    expect(behindLeft.offScreen).toBe(true);
    expect(behindLeft.x).toBeCloseTo(margin, 2);
    expect(Math.abs(behindLeft.arrowDeg)).toBeGreaterThan(160);

    // Directly behind and below camera tangent clamps stably to the bottom centre (+90 deg).
    const deadBehind = projectRingPos(
      pose(),
      { ts0: SMALL_TILES - 2, s: 0, u: 0, h: -5 },
      SMALL_R,
      W,
      H,
      SMALL_C,
      margin,
    );
    expect(deadBehind.behind).toBe(true);
    expect(deadBehind.offScreen).toBe(true);
    expect(deadBehind.y).toBeCloseTo(H - margin, 2);
    expect(deadBehind.arrowDeg).toBeCloseTo(90, 2);

    // Exact tangent-axis antipode (camR = 0, camU = 0, camF < 0) also falls back cleanly to bottom centre.
    const tangentBehind = projectRingPos(
      pose(),
      { ts0: 0, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
      margin,
    );
    expect(tangentBehind.behind).toBe(true);
    expect(tangentBehind.y).toBeCloseTo(H - margin, 2);
    expect(tangentBehind.arrowDeg).toBeCloseTo(90, 2);
  });

  it('reconstructs both local seam-crossing and arch survey hit positions', () => {
    const localHit = estimateSurveyHitPos(
      { pos: { ts0: SMALL_TILES - 1, s: 54, u: 12, h: 2 }, yaw: 0, pitch: 0 },
      30,
      SMALL_R,
      SMALL_C,
    );
    expect(localHit).not.toBeNull();
    expect(localHit?.ts0).toBe(0);
    expect(localHit?.s).toBeCloseTo(20, 4);
    expect(localHit?.u).toBeCloseTo(12, 4);

    const archHit = estimateSurveyHitPos(
      { pos: { ts0: 0, s: 0, u: 0, h: 0 }, yaw: 0, pitch: Math.PI / 4 },
      SMALL_R * Math.SQRT2,
      SMALL_R,
      SMALL_C,
    );
    expect(archHit).not.toBeNull();
    expect(archHit?.ts0).toBeCloseTo(SMALL_TILES / 4, -1);
    expect(estimateSurveyHitPos(pose(), -1, SMALL_R, SMALL_C)).toBeNull();
  });

  it('guards non-finite and non-positive inputs across ringCircumferenceM, projectRingPos, and estimateSurveyHitPos', () => {
    expect(ringCircumferenceM(Number.NaN)).toBe(0);
    expect(ringCircumferenceM(Number.POSITIVE_INFINITY)).toBe(0);
    expect(ringCircumferenceM(-10)).toBe(0);

    const invalidTarget = projectRingPos(
      pose(),
      { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(Number.isNaN(invalidTarget.distanceM)).toBe(true);
    expect(invalidTarget.offScreen).toBe(true);
    expect(invalidTarget.behind).toBe(true);
    expect(Number.isFinite(invalidTarget.x)).toBe(true);
    expect(Number.isFinite(invalidTarget.y)).toBe(true);

    const invalidPose = projectRingPos(
      pose({ yaw: Number.NaN }),
      { ts0: 1, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(Number.isNaN(invalidPose.distanceM)).toBe(true);

    const invalidRing = projectRingPos(pose(), { ts0: 1, s: 0, u: 0, h: 0 }, Number.NaN, W, H);
    expect(Number.isNaN(invalidRing.distanceM)).toBe(true);

    // Non-finite fovRad/marginPx/viewport dimensions still fall back cleanly for valid geometry.
    const fallbackViewport = projectRingPos(
      pose({ fovRad: Number.NaN }),
      { ts0: 1, s: 36, u: 0, h: 0 },
      SMALL_R,
      Number.NaN,
      Number.NaN,
      SMALL_C,
      Number.NaN,
    );
    expect(Number.isFinite(fallbackViewport.distanceM)).toBe(true);
    expect(Number.isFinite(fallbackViewport.x)).toBe(true);
    expect(Number.isFinite(fallbackViewport.y)).toBe(true);

    expect(
      estimateSurveyHitPos(
        { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, yaw: 0, pitch: 0 },
        100,
        SMALL_R,
        SMALL_C,
      ),
    ).toBeNull();
    expect(
      estimateSurveyHitPos(
        { pos: { ts0: 0, s: 0, u: 0, h: 0 }, yaw: Number.NaN, pitch: 0 },
        100,
        SMALL_R,
        SMALL_C,
      ),
    ).toBeNull();
    expect(estimateSurveyHitPos(pose(), 100, Number.NaN)).toBeNull();
    expect(estimateSurveyHitPos(null as unknown as ViewPose, 100, SMALL_R, SMALL_C)).toBeNull();
    expect(
      estimateSurveyHitPos(
        { pos: null as unknown as ViewPose['pos'], yaw: 0, pitch: 0 },
        100,
        SMALL_R,
        SMALL_C,
      ),
    ).toBeNull();
    expect(
      estimateSurveyHitPos(
        { pos: { ts0: 0, s: 0, u: 1e308, h: 0 }, yaw: Math.PI / 2, pitch: 0 },
        1e308,
        SMALL_R,
        SMALL_C,
      ),
    ).toBeNull();
    const nullView = projectRingPos(
      null as unknown as ViewPose,
      { ts0: 0, s: 0, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(Number.isNaN(nullView.distanceM)).toBe(true);
    expect(nullView.offScreen).toBe(true);
  });

  it('handles non-quantised circumference, extreme ts0=1e305 wrap, prototype-only RingPos, and huge off-screen projections safely', () => {
    const nonQuantisedC = CIRC_QUANTUM_M * 4 + 123.45;
    const nonQuantisedR = nonQuantisedC / (Math.PI * 2);

    const nqProj = projectRingPos(
      pose(),
      { ts0: 1, s: 36, u: 0, h: 0 },
      nonQuantisedR,
      W,
      H,
      nonQuantisedC,
    );
    expect(nqProj.offScreen).toBe(false);
    expect(nqProj.distanceM).toBeCloseTo(100, 1);

    const extremeProj = projectRingPos(
      pose({ pos: { ts0: 1e305, s: 0, u: 0, h: 0 } }),
      { ts0: 1e305, s: 100, u: 0, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(extremeProj.offScreen).toBe(false);
    expect(extremeProj.distanceM).toBeCloseTo(100, 1);

    // Prototype-inherited RingPos coordinates and arrays are rejected safely.
    const protoPos = Object.create({ ts0: 0, s: 10, u: 0, h: 0 }) as ViewPose['pos'];
    expect(Number.isNaN(projectRingPos(pose(), protoPos, SMALL_R, W, H, SMALL_C).distanceM)).toBe(
      true,
    );
    expect(
      Number.isNaN(
        projectRingPos(pose(), [] as unknown as ViewPose['pos'], SMALL_R, W, H, SMALL_C).distanceM,
      ),
    ).toBe(true);

    // Huge off-screen projection keeps x/y/arrowDeg finite instead of Infinity/Infinity -> NaN.
    const hugeOffScreen = projectRingPos(
      pose(),
      { ts0: 0, s: 0, u: 1e307, h: 0 },
      SMALL_R,
      W,
      H,
      SMALL_C,
    );
    expect(hugeOffScreen.offScreen).toBe(true);
    expect(Number.isFinite(hugeOffScreen.x)).toBe(true);
    expect(Number.isFinite(hugeOffScreen.y)).toBe(true);
    expect(Number.isFinite(hugeOffScreen.arrowDeg)).toBe(true);

    // estimateSurveyHitPos on non-quantised C and extreme ts0 = 1e305 never throws.
    const nqHit = estimateSurveyHitPos(
      { pos: { ts0: 1, s: 0, u: 5, h: 2 }, yaw: 0, pitch: 0 },
      50,
      nonQuantisedR,
      nonQuantisedC,
    );
    expect(nqHit).not.toBeNull();
    expect(nqHit?.u).toBeCloseTo(5, 6);

    const extremeLocal = estimateSurveyHitPos(
      { pos: { ts0: 1e305, s: 0, u: 0, h: 0 }, yaw: 0, pitch: 0 },
      50,
      SMALL_R,
      SMALL_C,
    );
    expect(extremeLocal).not.toBeNull();
    expect(Number.isFinite(extremeLocal?.ts0 ?? Number.NaN)).toBe(true);

    const extremeArch = estimateSurveyHitPos(
      { pos: { ts0: 1e305, s: 0, u: 0, h: 0 }, yaw: 0, pitch: Math.PI / 4 },
      SMALL_R * Math.SQRT2,
      SMALL_R,
      SMALL_C,
    );
    expect(extremeArch).not.toBeNull();
    expect(Number.isFinite(extremeArch?.ts0 ?? Number.NaN)).toBe(true);
  });
});
