import { CIRC_QUANTUM_M, deltaPosS, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  type CapsuleState,
  createCapsuleState,
  createFlatGround,
  createHeightFieldGround,
  getFootPos,
  isWalkableNormal,
  JUMP_HEIGHT_AT_1G_M,
  localToRingPos,
  MAX_WALKABLE_SLOPE_RAD,
  REBASE_DISTANCE_M,
  RUN_SPEED_MPS,
  ringPosToLocal,
  stepCapsule,
  WALK_SPEED_MPS,
} from './capsule.ts';

const SMALL_C = 16 * CIRC_QUANTUM_M; // ~4,194 km
const GREAT_C = 3_662_109 * CIRC_QUANTUM_M; // ~9.6e11 m (Niven-scale great ring)
const DT = 1 / 60;

/** Signed distance from s = 0 along a ring for small test coordinates near the origin. */
function signedS(ts0: number, s: number, C: number): number {
  return deltaPosS({ ts0: 0, s: 0, u: 0, h: 0 }, { ts0, s, u: 0, h: 0 }, C);
}

/** Creates a ramp: flat at h = 0 for s <= startS, then rising at `angleDeg` for s > startS. */
function rampGround(startS: number, angleDeg: number, C = SMALL_C): Ground {
  const slope = Math.tan((angleDeg * Math.PI) / 180);
  return createHeightFieldGround((ts0, s) => {
    const x = signedS(ts0, s, C);
    return x > startS ? (x - startS) * slope : 0;
  }, C);
}

/** Creates an infinite tilted plane h(s) = s * tan(angleDeg) near s = 0. */
function tiltedPlaneGround(angleDeg: number, C = SMALL_C): Ground {
  const slope = Math.tan((angleDeg * Math.PI) / 180);
  return createHeightFieldGround((ts0, s) => signedS(ts0, s, C) * slope, C);
}

function stepMany(
  state: CapsuleState,
  ground: Ground,
  C: number,
  ticks: number,
  opts: { moveS?: number; moveU?: number; gravityG?: number; jumpOnTick?: number } = {},
): RingPos[] {
  const trace: RingPos[] = [];
  const moveS = opts.moveS ?? 0;
  const moveU = opts.moveU ?? 0;
  const gravityG = opts.gravityG ?? 1;
  for (let i = 0; i < ticks; i++) {
    stepCapsule(state, ground, C, gravityG, moveS, moveU, opts.jumpOnTick === i, DT);
    trace.push(getFootPos(state, C));
  }
  return trace;
}

describe('kinematic capsule controller', () => {
  it('golden walk across s = 0 forwards and backwards with no jump in position (small and great ring)', () => {
    for (const C of [SMALL_C, GREAT_C]) {
      const ground = createFlatGround(C, 0);
      const lastTs0 = C / TILE_BASE_M - 1;
      for (const dir of [1, -1] as const) {
        const start: RingPos =
          dir > 0
            ? { ts0: lastTs0, s: TILE_BASE_M - 1.5, u: 5, h: 0 }
            : { ts0: 0, s: 1.5, u: 5, h: 0 };
        const state = createCapsuleState(start, C);
        let prev = getFootPos(state, C);
        let crossed = false;
        const expectedStep = WALK_SPEED_MPS * DT;

        for (let t = 0; t < 200; t++) {
          stepCapsule(state, ground, C, 1, dir * WALK_SPEED_MPS, 0, false, DT);
          const cur = getFootPos(state, C);
          const ds = deltaPosS(prev, cur, C);
          expect(ds * dir).toBeCloseTo(expectedStep, 9);
          expect(cur.s).toBeGreaterThanOrEqual(0);
          expect(cur.s).toBeLessThan(TILE_BASE_M);
          expect(cur.u).toBeCloseTo(5, 9);
          expect(Math.abs(cur.h)).toBeLessThan(1e-3);
          if (dir > 0 && prev.ts0 === lastTs0 && cur.ts0 === 0) crossed = true;
          if (dir < 0 && prev.ts0 === 0 && cur.ts0 === lastTs0) crossed = true;
          prev = cur;
        }
        expect(crossed).toBe(true);
      }
    }
  });

  it('walks at 1.4 m/s and runs at 5 m/s on flat ground', () => {
    const ground = createFlatGround(SMALL_C, 0);
    const walkState = createCapsuleState({ ts0: 10, s: 0, u: 0, h: 0 }, SMALL_C);
    stepMany(walkState, ground, SMALL_C, 60, { moveS: WALK_SPEED_MPS });
    expect(
      deltaPosS({ ts0: 10, s: 0, u: 0, h: 0 }, getFootPos(walkState, SMALL_C), SMALL_C),
    ).toBeCloseTo(1.4, 6);

    const runState = createCapsuleState({ ts0: 10, s: 0, u: 0, h: 0 }, SMALL_C);
    stepMany(runState, ground, SMALL_C, 60, { moveS: RUN_SPEED_MPS });
    expect(
      deltaPosS({ ts0: 10, s: 0, u: 0, h: 0 }, getFootPos(runState, SMALL_C), SMALL_C),
    ).toBeCloseTo(5.0, 6);
  });

  it('climbs walkable slopes (<= 45 deg) and stays grounded going downhill', () => {
    const ground = rampGround(2, 30);
    const state = createCapsuleState({ ts0: 0, s: 0.5, u: 0, h: 0 }, SMALL_C);
    // Walk uphill onto the 30-degree ramp for 3 seconds.
    stepMany(state, ground, SMALL_C, 180, { moveS: WALK_SPEED_MPS });
    const peak = getFootPos(state, SMALL_C);
    expect(peak.s).toBeGreaterThan(3.5);
    expect(peak.h).toBeGreaterThan(0.8);
    expect(state.grounded).toBe(true);

    // Walk back downhill for 2 seconds and stay grounded the whole time.
    for (let t = 0; t < 120; t++) {
      stepCapsule(state, ground, SMALL_C, 1, -WALK_SPEED_MPS, 0, false, DT);
      expect(state.grounded).toBe(true);
    }
    const afterDown = getFootPos(state, SMALL_C);
    expect(afterDown.s).toBeLessThan(peak.s - 1.5);
  });

  it('blocks slopes steeper than 45 deg (cannot walk or jump-spam up, slides laterally)', () => {
    expect(MAX_WALKABLE_SLOPE_RAD).toBeCloseTo(Math.PI / 4, 12);
    const ground = rampGround(3, 60);
    const state = createCapsuleState({ ts0: 0, s: 1, u: 0, h: 0 }, SMALL_C);

    // Run straight into the 60-degree slope for 2 seconds.
    stepMany(state, ground, SMALL_C, 120, { moveS: RUN_SPEED_MPS });
    const stopped = getFootPos(state, SMALL_C);
    // Cannot climb past the base of the 60-degree slope.
    expect(stopped.s).toBeLessThanOrEqual(3.05);
    expect(stopped.h).toBeLessThan(0.25);

    // Pushing diagonally slides laterally along +u without climbing the 60-degree slope.
    const uBefore = stopped.u;
    const diag = RUN_SPEED_MPS * Math.SQRT1_2;
    stepMany(state, ground, SMALL_C, 60, { moveS: diag, moveU: diag });
    const slid = getFootPos(state, SMALL_C);
    expect(slid.s).toBeLessThanOrEqual(3.05);
    expect(slid.h).toBeLessThan(0.25);
    expect(slid.u - uBefore).toBeGreaterThan(2.0);

    // Jump-spamming while pushing straight into the 60-degree slope cannot climb above a single jump,
    // and slides back to the base once falling.
    let maxH = 0;
    for (let t = 0; t < 240; t++) {
      stepCapsule(state, ground, SMALL_C, 1, RUN_SPEED_MPS, 0, t % 20 === 0, DT);
      const h = getFootPos(state, SMALL_C).h;
      if (h > maxH) maxH = h;
    }
    expect(maxH).toBeLessThanOrEqual(JUMP_HEIGHT_AT_1G_M + 0.2);
    stepMany(state, ground, SMALL_C, 90);
    const settledBase = getFootPos(state, SMALL_C);
    expect(settledBase.s).toBeLessThanOrEqual(3.05);
    expect(settledBase.h).toBeLessThan(0.25);
  });

  it('handles cross-ring (+u) walkable and steep slopes symmetrically', () => {
    const uRamp30 = createHeightFieldGround(
      (_ts0, _s, u) => (u > 2 ? (u - 2) * Math.tan((30 * Math.PI) / 180) : 0),
      SMALL_C,
    );
    const s1 = createCapsuleState({ ts0: 0, s: 10, u: 0.5, h: 0 }, SMALL_C);
    stepMany(s1, uRamp30, SMALL_C, 180, { moveU: WALK_SPEED_MPS });
    expect(getFootPos(s1, SMALL_C).u).toBeGreaterThan(3.5);
    expect(getFootPos(s1, SMALL_C).h).toBeGreaterThan(0.8);

    // Stand still on the 30-degree +u slope: zero slide.
    const settled = getFootPos(s1, SMALL_C);
    stepMany(s1, uRamp30, SMALL_C, 300);
    const after = getFootPos(s1, SMALL_C);
    expect(Math.abs(after.u - settled.u)).toBeLessThan(1e-9);
    expect(Math.abs(after.h - settled.h)).toBeLessThan(1e-9);

    // Steep 60-degree +u rim slope blocks climbing.
    const uRamp60 = createHeightFieldGround(
      (_ts0, _s, u) => (u > 3 ? (u - 3) * Math.tan((60 * Math.PI) / 180) : 0),
      SMALL_C,
    );
    const s2 = createCapsuleState({ ts0: 0, s: 10, u: 1, h: 0 }, SMALL_C);
    stepMany(s2, uRamp60, SMALL_C, 120, { moveU: RUN_SPEED_MPS });
    expect(getFootPos(s2, SMALL_C).u).toBeLessThanOrEqual(3.05);
  });

  it('wall contacts against a vertical cliff step stay on the swept path and never lift onto the cliff', () => {
    const cliff = createHeightFieldGround(
      (ts0, s) => (signedS(ts0, s, SMALL_C) >= 3 ? 2 : 0),
      SMALL_C,
    );
    // Direct sweepCapsule check approaching from outside radius (s = 2.6 -> 2.7 toward wall at s = 3).
    const approach = cliff.sweepCapsule(
      { ts0: 0, s: 2.6, u: 0, h: 0 },
      { ts0: 0, s: 2.7, u: 0, h: 0 },
      CAPSULE_RADIUS_M,
      CAPSULE_HEIGHT_M,
    );
    expect(approach.hitNormal).toBeDefined();
    expect(approach.hitNormal?.[2]).toBeCloseTo(0, 6);
    expect(approach.pos.h).toBeCloseTo(0, 6);
    expect(approach.pos.s).toBeCloseTo(2.65, 2);
    expect(approach.pos.s).toBeLessThanOrEqual(2.651);

    // Direct sweepCapsule check: horizontal sweep from s=2.7 to 2.8 at h=0 toward the 2 m step at s=3.
    const hit = cliff.sweepCapsule(
      { ts0: 0, s: 2.7, u: 0, h: 0 },
      { ts0: 0, s: 2.8, u: 0, h: 0 },
      CAPSULE_RADIUS_M,
      CAPSULE_HEIGHT_M,
    );
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeCloseTo(0, 6);
    expect(hit.pos.h).toBeCloseTo(0, 6);
    expect(hit.pos.s).toBeGreaterThanOrEqual(2.7 - 1e-6);
    expect(hit.pos.s).toBeLessThanOrEqual(2.8 + 1e-6);

    // Running straight into the 2 m vertical step stays at h=0 and cannot climb it.
    const state = createCapsuleState({ ts0: 0, s: 1, u: 0, h: 0 }, SMALL_C);
    stepMany(state, cliff, SMALL_C, 120, { moveS: RUN_SPEED_MPS });
    const pos = getFootPos(state, SMALL_C);
    expect(pos.s).toBeLessThan(3);
    expect(pos.h).toBeLessThan(0.05);
  });

  it('slides downhill when dropped onto a steep (> 45 deg) slope and is not grounded', () => {
    const ground = tiltedPlaneGround(60);
    // Drop from slightly above the 60-degree slope at s = 10.
    const hAt10 = ground.heightAt(0, 10, 0);
    const state = createCapsuleState({ ts0: 0, s: 10, u: 0, h: hAt10 + 1 }, SMALL_C, false);
    stepMany(state, ground, SMALL_C, 90);
    const pos = getFootPos(state, SMALL_C);
    // Must slide downhill (toward smaller s and lower h) and never become grounded on 60 deg.
    expect(state.grounded).toBe(false);
    expect(pos.s).toBeLessThan(9.5);
    expect(pos.h).toBeLessThan(hAt10);
  });

  it('standing still on a walkable slope does not slide', () => {
    for (const angleDeg of [20, 35, 44]) {
      const ground = tiltedPlaneGround(angleDeg);
      const startH = ground.heightAt(0, 10, 0);
      const state = createCapsuleState({ ts0: 0, s: 10, u: 0, h: startH + 0.5 }, SMALL_C, false);
      // Let the capsule settle onto the slope first.
      stepMany(state, ground, SMALL_C, 60);
      expect(state.grounded).toBe(true);
      const settled = getFootPos(state, SMALL_C);

      // Stand completely still for 10 seconds (600 ticks).
      stepMany(state, ground, SMALL_C, 600);
      const after = getFootPos(state, SMALL_C);
      expect(state.grounded).toBe(true);
      expect(Math.abs(deltaPosS(settled, after, SMALL_C))).toBeLessThan(1e-9);
      expect(Math.abs(after.u - settled.u)).toBeLessThan(1e-9);
      expect(Math.abs(after.h - settled.h)).toBeLessThan(1e-9);
    }
  });

  it('jump apex scales with 1/g (1 g -> ~1 m, 0.5 g -> ~2 m, 2 g -> ~0.5 m)', () => {
    const ground = createFlatGround(SMALL_C, 0);

    function measureJump(gravityG: number): { apexM: number; airTicks: number } {
      const state = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
      let apexM = 0;
      let airTicks = 0;
      let launched = false;
      for (let t = 0; t < 400; t++) {
        stepCapsule(state, ground, SMALL_C, gravityG, 0, 0, t === 1, DT);
        const h = getFootPos(state, SMALL_C).h;
        if (h > apexM) apexM = h;
        if (t >= 1 && !state.grounded) {
          launched = true;
          airTicks++;
        } else if (launched && state.grounded) {
          break;
        }
      }
      return { apexM, airTicks };
    }

    const j1 = measureJump(1.0);
    const jHalf = measureJump(0.5);
    const jDouble = measureJump(2.0);

    expect(j1.apexM).toBeCloseTo(JUMP_HEIGHT_AT_1G_M, 2);
    expect(jHalf.apexM).toBeCloseTo(2 * JUMP_HEIGHT_AT_1G_M, 2);
    expect(jDouble.apexM).toBeCloseTo(0.5 * JUMP_HEIGHT_AT_1G_M, 2);
    // Half gravity also stays airborne ~twice as long (21).
    expect(jHalf.airTicks / j1.airTicks).toBeCloseTo(2, 1);
    expect(j1.airTicks / jDouble.airTicks).toBeCloseTo(2, 1);
  });

  it('runs physics in a local frame rebased every 1 km with zero jump on a great ring', () => {
    const ground = createFlatGround(GREAT_C, 0);
    const start: RingPos = { ts0: GREAT_C / TILE_BASE_M - 10, s: 32, u: 0, h: 0 };
    const state = createCapsuleState(start, GREAT_C);
    const expectedStep = RUN_SPEED_MPS * DT;
    let prev = getFootPos(state, GREAT_C);

    // Run 1,250 m (250 s = 15,000 ticks at 5 m/s) to cross both REBASE_DISTANCE_M and s = 0.
    for (let t = 0; t < 15_000; t++) {
      stepCapsule(state, ground, GREAT_C, 1, RUN_SPEED_MPS, 0, false, DT);
      const cur = getFootPos(state, GREAT_C);
      const ds = deltaPosS(prev, cur, GREAT_C);
      expect(ds).toBeCloseTo(expectedStep, 9);
      expect(Math.abs(state.localS)).toBeLessThanOrEqual(REBASE_DISTANCE_M);
      expect(Math.abs(state.localU)).toBeLessThanOrEqual(REBASE_DISTANCE_M);
      expect(Math.abs(state.localH)).toBeLessThanOrEqual(REBASE_DISTANCE_M);
      prev = cur;
    }

    expect(state.rebaseCount).toBeGreaterThanOrEqual(1);
    expect(deltaPosS(start, prev, GREAT_C)).toBeCloseTo(1250, 6);
  });

  it('walks smoothly across a convex bank lip without rising or stalling', () => {
    const topH = 4;
    const lipS = 2;
    const bankSlope = 0.8;
    const ground = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s, SMALL_C);
      return x <= lipS ? topH : topH - (x - lipS) * bankSlope;
    }, SMALL_C);
    const state = createCapsuleState({ ts0: 0, s: 0.5, u: 0, h: topH }, SMALL_C);

    let maxH = -Infinity;
    let minTickAdvanceM = Infinity;
    let prev = getFootPos(state, SMALL_C);

    for (let t = 0; t < 180; t++) {
      stepCapsule(state, ground, SMALL_C, 1, WALK_SPEED_MPS, 0, false, DT);
      const cur = getFootPos(state, SMALL_C);
      maxH = Math.max(maxH, cur.h);
      minTickAdvanceM = Math.min(minTickAdvanceM, deltaPosS(prev, cur, SMALL_C));
      prev = cur;
    }

    // Walking off the flat top onto a 0.8 m/m downward bank must stay at topH (no phantom lift)
    // and maintain forward progress across the lip without stalling.
    expect(maxH).toBeLessThanOrEqual(topH + 0.005);
    expect(minTickAdvanceM).toBeGreaterThan(WALK_SPEED_MPS * DT * 0.5);
    // Horizontal advance on flat top (1.4 m/s) followed by 0.8 m/m bank (1.4 * cos(atan(0.8)) m/s).
    expect(deltaPosS({ ts0: 0, s: 0.5, u: 0, h: topH }, prev, SMALL_C)).toBeCloseTo(3.645, 1);
  });

  it('capsule geometry constants are positive human-scale values', () => {
    expect(CAPSULE_RADIUS_M).toBeGreaterThan(0.2);
    expect(CAPSULE_RADIUS_M).toBeLessThan(0.6);
    expect(CAPSULE_HEIGHT_M).toBeGreaterThan(1.5);
    expect(CAPSULE_HEIGHT_M).toBeLessThan(2.2);
  });

  it('guards non-positive/non-finite circumferenceM, normals, and ground returns without NaN corruption (#900)', () => {
    expect(isWalkableNormal([Number.NaN, 0, 1])).toBe(false);
    expect(isWalkableNormal([0, Number.POSITIVE_INFINITY, 1])).toBe(false);

    const local: [number, number, number] = [0, 0, 0];
    for (const badC of [0, -128, Number.NaN, Number.POSITIVE_INFINITY]) {
      ringPosToLocal({ ts0: 0, s: 10, u: 2, h: 1 }, { ts0: 0, s: 14, u: 5, h: 3 }, badC, local);
      expect(local.every(Number.isFinite)).toBe(true);

      const flat = createFlatGround(badC, 0);
      const flatHit = flat.sweepCapsule(
        { ts0: 0, s: 1, u: 0, h: 1 },
        { ts0: 0, s: 2, u: 0, h: -1 },
        CAPSULE_RADIUS_M,
        CAPSULE_HEIGHT_M,
      );
      expect(Number.isFinite(flatHit.pos.ts0)).toBe(true);
      expect(Number.isFinite(flatHit.pos.s)).toBe(true);

      const hf = createHeightFieldGround(() => 0, badC);
      expect(Number.isFinite(hf.heightAt(0, -10, 0))).toBe(true);
      const hfHit = hf.sweepCapsule(
        { ts0: 0, s: 1, u: 0, h: 1 },
        { ts0: 0, s: 2, u: 0, h: -1 },
        CAPSULE_RADIUS_M,
        CAPSULE_HEIGHT_M,
      );
      expect(Number.isFinite(hfHit.pos.s)).toBe(true);
    }

    // stepCapsule ignores bad circumference or corrupted Ground.sweepCapsule NaN positions/normals.
    const state = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    const badPosGround: Ground = {
      heightAt: () => Number.NaN,
      sweepCapsule: () => ({
        pos: { ts0: 0, s: Number.NaN, u: Number.POSITIVE_INFINITY, h: Number.NaN },
        hitNormal: [Number.NaN, 0, 1],
      }),
    };
    stepCapsule(state, badPosGround, 0, 1, WALK_SPEED_MPS, 0, false, DT);
    stepCapsule(state, badPosGround, SMALL_C, Number.NaN, Number.NaN, 0, false, DT);
    expect(Number.isFinite(state.localS)).toBe(true);
    expect(Number.isFinite(state.localU)).toBe(true);
    expect(Number.isFinite(state.localH)).toBe(true);
    expect(state.groundNormal.every(Number.isFinite)).toBe(true);

    // localToRingPos never produces NaN even on non-finite inputs.
    const posOut = localToRingPos(
      { ts0: 0, s: 10, u: 0, h: 0 },
      Number.NaN,
      0,
      Number.POSITIVE_INFINITY,
      0,
    );
    expect(Number.isFinite(posOut.s)).toBe(true);
    expect(Number.isFinite(posOut.h)).toBe(true);
  });

  it('normalises hit normals in isWalkableNormal and probe/snap paths (#967)', () => {
    expect(isWalkableNormal([4, 0, 1])).toBe(false);
    expect(isWalkableNormal([0, 0, 0.5])).toBe(true);
    expect(isWalkableNormal([0, 0, 0])).toBe(false);
    expect(isWalkableNormal([Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY])).toBe(false);

    const unnormalisedProbeGround: Ground = {
      heightAt: () => 0,
      sweepCapsule: (_from, to) => ({
        pos: { ts0: to.ts0, s: to.s, u: to.u, h: 0 },
        hitNormal: [1, 0, 5],
      }),
    };
    const standing = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    stepCapsule(standing, unnormalisedProbeGround, SMALL_C, 1, 0, 0, false, DT);
    expect(standing.grounded).toBe(true);
    expect(Math.hypot(...standing.groundNormal)).toBeCloseTo(1, 6);

    const walkingSnapGround: Ground = {
      heightAt: () => 0,
      sweepCapsule: (_from, to) => ({
        pos: { ts0: to.ts0, s: to.s, u: to.u, h: Math.max(0, to.h) },
        hitNormal: to.h < -0.01 ? [0, 0, 5] : undefined,
      }),
    };
    const snapState = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    stepCapsule(snapState, walkingSnapGround, SMALL_C, 1, WALK_SPEED_MPS, 0, false, DT);
    expect(snapState.grounded).toBe(true);
    expect(Math.hypot(...snapState.groundNormal)).toBeCloseTo(1, 6);
  });

  it('sanitizes NaN inputs before flat WASM fast-path and caps pathological heightfield sweep steps', () => {
    const flat = createFlatGround(SMALL_C, 0);
    const st = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, false);
    st.velS = Number.NaN;
    st.velU = Number.POSITIVE_INFINITY;
    st.velH = Number.NaN;
    stepCapsule(st, flat, SMALL_C, Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, false, DT);
    expect(Number.isFinite(st.localS)).toBe(true);
    expect(Number.isFinite(st.localU)).toBe(true);
    expect(Number.isFinite(st.localH)).toBe(true);
    expect(Number.isFinite(st.velS)).toBe(true);
    expect(Number.isFinite(st.velU)).toBe(true);
    expect(Number.isFinite(st.velH)).toBe(true);

    // Extreme 1e12 m heightfield sweep must terminate immediately via MAX_SWEEP_STEPS cap (no hang).
    let heightCalls = 0;
    const hf = createHeightFieldGround(() => {
      heightCalls++;
      return 0;
    }, SMALL_C);
    const hit = hf.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 10 },
      { ts0: 0, s: 10, u: 0, h: 1e12 },
      CAPSULE_RADIUS_M,
      1.8,
    );
    expect(Number.isFinite(hit.pos.h)).toBe(true);
    expect(heightCalls).toBeLessThan(1_000_000);

    // Extreme ts0 + s carry overflow in evalHeight stays finite.
    expect(Number.isFinite(hf.heightAt(1e308, 1e308, 0))).toBe(true);
  });

  it('glides up small walkable curbs when maxStepHeightM > 0 while still blocking tall ledges and 60 deg slopes', () => {
    // 1. 0.25 m curb at s = 3 m: blocked when maxStepHeightM = 0, stepped cleanly when maxStepHeightM = 0.32.
    const curb25 = createHeightFieldGround(
      (ts0, s) => (signedS(ts0, s, SMALL_C) >= 3 ? 0.25 : 0),
      SMALL_C,
    );
    const blocked = createCapsuleState({ ts0: 0, s: 1.5, u: 0, h: 0 }, SMALL_C, true);
    for (let t = 0; t < 120; t++) {
      stepCapsule(blocked, curb25, SMALL_C, 1, WALK_SPEED_MPS, 0, false, DT);
    }
    expect(getFootPos(blocked, SMALL_C).s).toBeLessThan(3);
    expect(getFootPos(blocked, SMALL_C).h).toBeLessThan(0.05);

    const stepped = createCapsuleState({ ts0: 0, s: 1.5, u: 0, h: 0 }, SMALL_C, true);
    for (let t = 0; t < 120; t++) {
      stepCapsule(stepped, curb25, SMALL_C, 1, 4.0, 0, false, DT, undefined, 0.32);
    }
    const steppedPos = getFootPos(stepped, SMALL_C);
    expect(steppedPos.s).toBeGreaterThan(4.5);
    expect(steppedPos.h).toBeCloseTo(0.25, 2);
    expect(stepped.grounded).toBe(true);

    // 2. 0.50 m ledge (> maxStepHeightM 0.32 m) must STILL block walking.
    const ledge50 = createHeightFieldGround(
      (ts0, s) => (signedS(ts0, s, SMALL_C) >= 3 ? 0.5 : 0),
      SMALL_C,
    );
    const tallSt = createCapsuleState({ ts0: 0, s: 1.5, u: 0, h: 0 }, SMALL_C, true);
    for (let t = 0; t < 120; t++) {
      stepCapsule(tallSt, ledge50, SMALL_C, 1, 4.0, 0, false, DT, undefined, 0.32);
    }
    expect(getFootPos(tallSt, SMALL_C).s).toBeLessThan(3);
    expect(getFootPos(tallSt, SMALL_C).h).toBeLessThan(0.05);

    // 3. 60-degree steep cliff ramp must NEVER be climbed even with maxStepHeightM = 0.32.
    const steep60 = rampGround(3, 60);
    const steepSt = createCapsuleState({ ts0: 0, s: 1.0, u: 0, h: 0 }, SMALL_C, true);
    for (let t = 0; t < 120; t++) {
      stepCapsule(steepSt, steep60, SMALL_C, 1, RUN_SPEED_MPS, 0, false, DT, undefined, 0.32);
    }
    expect(getFootPos(steepSt, SMALL_C).s).toBeLessThanOrEqual(3.05);
    expect(getFootPos(steepSt, SMALL_C).h).toBeLessThan(0.25);
  });

  it('walks and sprints across concave valleys, creases, and side-sloped downhill bowls without stalling (#4785)', () => {
    // 1. Smooth concave parabolic bowl (slope 0..31 deg): both default walk (maxStep=0) and sprint (15 m/s).
    const bowl = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s, SMALL_C) - 4;
      return 0.15 * x * x;
    }, SMALL_C);
    for (const [speed, maxStep] of [
      [WALK_SPEED_MPS, 0],
      [4.0, 0.32],
      [15.0, 0.32],
    ] as const) {
      const st = createCapsuleState(
        { ts0: 0, s: 2.0, u: 0, h: bowl.heightAt(0, 2.0, 0) },
        SMALL_C,
        true,
      );
      let prev = getFootPos(st, SMALL_C);
      let minSpd = Infinity;
      const ticks = speed >= 10 ? 20 : 60;
      for (let t = 0; t < ticks; t++) {
        stepCapsule(st, bowl, SMALL_C, 1, speed, 0, false, DT, undefined, maxStep);
        const cur = getFootPos(st, SMALL_C);
        const spd = deltaPosS(prev, cur, SMALL_C) / DT;
        if (spd < minSpd) minSpd = spd;
        expect(st.grounded).toBe(true);
        prev = cur;
      }
      expect(minSpd).toBeGreaterThan(speed * 0.55);
    }

    // 2. Sharp C0 concave V-crease (-19.3 deg into +19.3 deg): must cross cleanly with zero stall.
    const vCrease = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s, SMALL_C);
      return Math.abs(x - 3) * 0.35;
    }, SMALL_C);
    const vSt = createCapsuleState(
      { ts0: 0, s: 1.5, u: 0, h: vCrease.heightAt(0, 1.5, 0) },
      SMALL_C,
      true,
    );
    let vPrev = getFootPos(vSt, SMALL_C);
    let vMinSpd = Infinity;
    for (let t = 0; t < 90; t++) {
      stepCapsule(vSt, vCrease, SMALL_C, 1, 4.0, 0, false, DT, undefined, 0.32);
      const cur = getFootPos(vSt, SMALL_C);
      const spd = deltaPosS(vPrev, cur, SMALL_C) / DT;
      if (spd < vMinSpd) vMinSpd = spd;
      expect(vSt.grounded).toBe(true);
      vPrev = cur;
    }
    expect(vPrev.s).toBeGreaterThan(6.0);
    expect(vMinSpd).toBeGreaterThan(2.0);

    // 3. Side-sloped undulating downhill bowl (reproduces concave downhill chord-dive stall):
    const sideBowl = createHeightFieldGround((ts0, s, u) => {
      const x = signedS(ts0, s, SMALL_C);
      return 10 - 0.25 * x + 0.3 * u + 0.06 * Math.sin(x * 2.5);
    }, SMALL_C);
    const sbSt = createCapsuleState(
      { ts0: 0, s: 1.0, u: 0, h: sideBowl.heightAt(0, 1.0, 0) + 0.05 },
      SMALL_C,
      true,
    );
    let sbPrev = getFootPos(sbSt, SMALL_C);
    let sbMinSpd = Infinity;
    for (let t = 0; t < 120; t++) {
      stepCapsule(sbSt, sideBowl, SMALL_C, 1, 4.0, 0, false, DT, undefined, 0.32);
      const cur = getFootPos(sbSt, SMALL_C);
      if (t > 2) {
        const spd = deltaPosS(sbPrev, cur, SMALL_C) / DT;
        if (spd < sbMinSpd) sbMinSpd = spd;
      }
      expect(sbSt.grounded).toBe(true);
      sbPrev = cur;
    }
    expect(sbPrev.s).toBeGreaterThan(7.0);
    expect(sbMinSpd).toBeGreaterThan(2.5);
  });

  it('breaks redundant same-face micro-chatter sweeps on steep slopes while keeping multi-wall corner slides (#5831)', () => {
    // 1. Curved steep ridge (~46 deg): airborne steep slide must cap at <= 2 sweeps/tick
    // instead of spinning through MAX_SLIDE_ITERS + redundant ground probe.
    const steepSlope = createHeightFieldGround((ts0, s, u) => {
      const x = signedS(ts0, s, SMALL_C);
      return 30 - 1.04 * x - 0.02 * u * u;
    }, SMALL_C);
    let sweepCalls = 0;
    const countedGround: Ground = {
      heightAt: (ts0, s, u) => steepSlope.heightAt(ts0, s, u),
      sweepCapsule(from, to, radiusM, heightM) {
        sweepCalls++;
        return steepSlope.sweepCapsule(from, to, radiusM, heightM);
      },
    };
    const st = createCapsuleState(
      { ts0: 0, s: 4, u: 0.5, h: steepSlope.heightAt(0, 4, 0.5) },
      SMALL_C,
      false,
    );
    st.velH = -0.5;
    for (let t = 0; t < 30; t++) {
      stepCapsule(st, countedGround, SMALL_C, 1, RUN_SPEED_MPS, 0, false, DT);
    }
    sweepCalls = 0;
    for (let t = 0; t < 20; t++) {
      stepCapsule(st, countedGround, SMALL_C, 1, RUN_SPEED_MPS, 0, false, DT);
    }
    expect(sweepCalls / 20).toBeLessThanOrEqual(2.5);
    expect(getFootPos(st, SMALL_C).s).toBeGreaterThan(4.5);

    // 2. Two distinct orthogonal vertical walls (dot = 0) still resolve corner sliding cleanly.
    const cornerGround: Ground = {
      heightAt: () => 0,
      sweepCapsule(from, to) {
        if (to.s > 2 && from.s <= 2.001) {
          return { pos: { ...from, s: Math.min(from.s, 2) }, hitNormal: [-1, 0, 0] };
        }
        if (to.u > 2 && from.u <= 2.001) {
          return { pos: { ...from, u: Math.min(from.u, 2) }, hitNormal: [0, -1, 0] };
        }
        if (to.h < 0) {
          return { pos: { ...to, h: 0 }, hitNormal: [0, 0, 1] };
        }
        return { pos: to };
      },
    };
    const cSt = createCapsuleState({ ts0: 0, s: 2, u: 1.9, h: 0 }, SMALL_C, true);
    stepCapsule(cSt, cornerGround, SMALL_C, 1, 4, 4, false, DT);
    expect(getFootPos(cSt, SMALL_C).s).toBeLessThanOrEqual(2.01);
    expect(getFootPos(cSt, SMALL_C).u).toBeGreaterThan(1.9);
  });

  it('transitions concave uphill walk chatter directly to terrain-conform in <= 4.5 sweeps/tick (#6473)', () => {
    const concaveUphill = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s, SMALL_C);
      return 0.25 * x + 0.04 * x * x;
    }, SMALL_C);
    let sweeps = 0;
    const counted: Ground = {
      heightAt: (ts0, s, u) => concaveUphill.heightAt(ts0, s, u),
      sweepCapsule(from, to, radiusM, heightM) {
        sweeps++;
        return concaveUphill.sweepCapsule(from, to, radiusM, heightM);
      },
    };
    for (const maxStep of [0, 0.32] as const) {
      const st = createCapsuleState(
        { ts0: 0, s: 1.0, u: 0, h: concaveUphill.heightAt(0, 1.0, 0) },
        SMALL_C,
        true,
      );
      sweeps = 0;
      for (let t = 0; t < 20; t++) {
        stepCapsule(st, counted, SMALL_C, 1, RUN_SPEED_MPS, 0, false, DT, undefined, maxStep);
        expect(st.grounded).toBe(true);
      }
      expect(sweeps / 20).toBeLessThanOrEqual(4.5);
      const end = getFootPos(st, SMALL_C);
      expect(end.s).toBeGreaterThan(2.2);
      expect(end.h).toBeGreaterThan(concaveUphill.heightAt(0, 1.0, 0) + 0.3);
    }
  });
});
