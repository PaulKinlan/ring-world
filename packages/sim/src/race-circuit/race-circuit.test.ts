import {
  absS,
  deltaPosS,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  abortRaceRun,
  createEmptyRaceGhostSample,
  createEmptyRaceStepResult,
  createRaceCircuitState,
  createRaceGhostTrack,
  evaluateRaceMedal,
  generateAllRaceCourses,
  generateRaceCourse,
  isRaceOneillWindowStrip,
  RACE_COURSE_KINDS,
  RACE_CYLINDER_MAX_ALT_FRAC,
  RACE_CYLINDER_MAX_U_FRAC,
  RACE_MAX_GATES,
  RACE_MIN_CLEARANCE_M,
  RACE_MIN_GATES,
  type RaceCourse,
  type RaceGate,
  resetRaceRun,
  resolveRaceBandPairs,
  sampleGhostAtInto,
  stepRaceCircuitInto,
} from './index.ts';

function makeSpec(seed: bigint, overrides = presets.small): RingSpec {
  return ringSpecFromSeed(seed, `test-ring-${seed}`, overrides ?? {}).spec;
}

/** Shifts a RingPos by `(ds, du, dh)` with tile-relative precision. */
function shiftPos(
  pos: RingPos,
  ds: number,
  du: number,
  dh: number,
  circumferenceM: number,
): RingPos {
  return normalisePos(
    {
      ts0: pos.ts0,
      s: pos.s + ds,
      u: pos.u + du,
      h: pos.h + dh,
    },
    circumferenceM,
  );
}

/** Flies smoothly along a course's exact gate sequence at `speedMps` using fixed `dtS` ticks. */
function flyCourseAtSpeed(
  state: ReturnType<typeof createRaceCircuitState>,
  speedMps: number,
  dtS = 0.05,
): {
  ticks: number;
  finishResult: ReturnType<typeof createEmptyRaceStepResult>;
  boostCount: number;
} {
  const course = state.course;
  const C = course.circumferenceM;
  const res = createEmptyRaceStepResult();
  const g0 = course.gates[0] as RaceGate;

  // Approach gate 0 cleanly from 20 m behind its entry plane.
  let curPos = shiftPos(g0.pos, -g0.normalS * 20, -g0.normalU * 20, -g0.normalH * 20, C);
  stepRaceCircuitInto(state, { pos: curPos, yawRad: 0, pitchRad: 0, speedMps, dtS }, res);

  let ticks = 0;
  let boostCount = 0;
  const maxTicks = 20_000;

  while (state.phase !== 'finished' && ticks < maxTicks) {
    const target = course.gates[state.nextGateIndex];
    if (!target) break;

    const ds = deltaPosS(curPos, target.pos, C);
    const du = target.pos.u - curPos.u;
    const dh = target.pos.h - curPos.h;
    const dist = Math.hypot(ds, du, dh);
    const stepDist = speedMps * dtS;

    // Move along the unit vector to the target (overshooting past plane on crossing tick).
    let dirS = target.normalS;
    let dirU = target.normalU;
    let dirH = target.normalH;
    if (dist > 1e-4) {
      dirS = ds / dist;
      dirU = du / dist;
      dirH = dh / dist;
    }

    const moveDist = dist < stepDist ? dist + 5 : stepDist;
    curPos = shiftPos(curPos, dirS * moveDist, dirU * moveDist, dirH * moveDist, C);
    const yaw = Math.atan2(dirU, dirS);
    const pitch = Math.atan2(dirH, Math.max(1e-6, Math.hypot(dirS, dirU)));

    stepRaceCircuitInto(state, { pos: curPos, yawRad: yaw, pitchRad: pitch, speedMps, dtS }, res);
    if (res.gateJustCleared) boostCount += 1;
    ticks += 1;
  }

  return { ticks, finishResult: res, boostCount };
}

describe('sim/race-circuit deterministic course generation', () => {
  it('generates 3 deterministic courses per ring seed with valid gate counts, unit normals, terrain clearance, and par tiers', () => {
    const specA = makeSpec(42n, presets.small);
    const specB = makeSpec(43n, presets.small);

    const coursesA1 = generateAllRaceCourses(specA);
    const coursesA2 = generateAllRaceCourses(specA);
    const coursesB = generateAllRaceCourses(specB);

    expect(coursesA1).toHaveLength(3);
    expect(coursesA1.map((c) => c.kind)).toEqual([...RACE_COURSE_KINDS]);
    expect(coursesA1).toEqual(coursesA2);
    expect(coursesA1[0]?.gates[0]?.pos).not.toEqual(coursesB[0]?.gates[0]?.pos);

    for (const course of coursesA1) {
      expect(course.gates.length).toBeGreaterThanOrEqual(RACE_MIN_GATES);
      expect(course.gates.length).toBeLessThanOrEqual(RACE_MAX_GATES);
      expect(course.totalLengthM).toBeGreaterThan(500);
      expect(course.goldTimeS).toBeGreaterThan(0);
      expect(course.silverTimeS).toBeGreaterThan(course.goldTimeS);
      expect(course.bronzeTimeS).toBeGreaterThan(course.silverTimeS);

      let prevPar = -1;
      for (const gate of course.gates) {
        const nLen = Math.hypot(gate.normalS, gate.normalU, gate.normalH);
        expect(nLen).toBeCloseTo(1, 5);
        expect(gate.radiusM).toBeGreaterThan(0);
        expect(gate.boostImpulseMps).toBeGreaterThan(0);
        expect(gate.pos.h).toBeGreaterThanOrEqual(Math.max(0, gate.groundH) + RACE_MIN_CLEARANCE_M);
        expect(gate.parSplitS).toBeGreaterThan(prevPar);
        prevPar = gate.parSplitS;
      }

      const lastGate = course.gates[course.gates.length - 1];
      expect(lastGate?.parSplitS).toBeCloseTo(course.goldTimeS, 6);
    }
  });

  it('enforces >= 22 m clearance over both deep negative oceans and 6,500 m mountain peaks on open rings', () => {
    const spec = makeSpec(777n, presets.small);

    const oceanCourse = generateRaceCourse(spec, 'coastal-skimmer', {
      groundSampler: () => -1_200,
    });
    for (const gate of oceanCourse.gates) {
      expect(gate.groundH).toBe(-1_200);
      expect(gate.pos.h).toBeGreaterThanOrEqual(RACE_MIN_CLEARANCE_M);
    }

    const alpineCourse = generateRaceCourse(spec, 'canyon-slalom', {
      groundSampler: () => 6_500,
    });
    for (const gate of alpineCourse.gates) {
      expect(gate.groundH).toBe(6_500);
      expect(gate.pos.h).toBeGreaterThanOrEqual(6_500 + RACE_MIN_CLEARANCE_M);
    }
  });
});

describe('sim/race-circuit O-Neill Option B glass window exclusion & corridor safety', () => {
  it('matches oneill.ts odd/even band-pair parity in resolveRaceBandPairs', () => {
    expect(resolveRaceBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveRaceBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolveRaceBandPairs({ ends: 'caps', bands: 4 })).toBe(2);
    expect(resolveRaceBandPairs({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolveRaceBandPairs({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolveRaceBandPairs({ ends: 'caps', bands: Number.NaN })).toBe(0);
    expect(resolveRaceBandPairs(undefined)).toBe(0);
  });

  it('strictly excludes glass window strips and obeys h <= 0.82*R and |u| <= 0.38*W on Option B bands:6 and bands:3', () => {
    const banded6 = makeSpec(101n, cylinderPresets.islandThreeBanded);
    // Construct an odd-banded Option B cylinder (`bands: 3` -> 3 land+window pairs per oneill.ts).
    const banded3: RingSpec = { ...makeSpec(202n, cylinderPresets.islandThreeBanded), bands: 3 };
    const optionA = makeSpec(303n, cylinderPresets.islandThree);

    expect(resolveRaceBandPairs(banded6)).toBe(3);
    expect(resolveRaceBandPairs(banded3)).toBe(3);
    expect(resolveRaceBandPairs(optionA)).toBe(0);

    for (const spec of [banded6, banded3]) {
      // Intentionally pass a hostile origin right inside a transparent glass window strip (phase = 0.72).
      const pairs = resolveRaceBandPairs(spec);
      const hostileWindowOrigin = fromAbsS(
        (0.72 / pairs) * spec.circumferenceM,
        spec.circumferenceM,
        0,
        50,
      );
      const courses = generateAllRaceCourses(spec, {
        origin: hostileWindowOrigin,
        groundSampler: () => 80,
      });

      for (const course of courses) {
        expect(course.isCylinder).toBe(true);
        expect(course.bandPairs).toBe(pairs);
        expect(course.gates.length).toBeGreaterThanOrEqual(RACE_MIN_GATES);
        expect(course.gates.length).toBeLessThanOrEqual(RACE_MAX_GATES);

        for (let i = 0; i < course.gates.length; i++) {
          const gate = course.gates[i] as RaceGate;
          const sNorm = absS(gate.pos) / spec.circumferenceM;
          expect(isRaceOneillWindowStrip(spec, sNorm, 0.03)).toBe(false);
          expect(gate.pos.h).toBeLessThanOrEqual(spec.radiusM * RACE_CYLINDER_MAX_ALT_FRAC + 1e-6);
          expect(Math.abs(gate.pos.u)).toBeLessThanOrEqual(
            spec.widthM * RACE_CYLINDER_MAX_U_FRAC + 1e-6,
          );
          expect(gate.pos.h).toBeGreaterThanOrEqual(
            Math.max(0, gate.groundH) + RACE_MIN_CLEARANCE_M,
          );
          if (i > 0) {
            expect(gate.sectorDistanceM).toBeGreaterThan(50);
          }
        }
      }
    }

    // Option A continuous cylinder still enforces cylinder roof & lateral corridor safety.
    const optionACourses = generateAllRaceCourses(optionA, { groundSampler: () => 50 });
    for (const course of optionACourses) {
      expect(course.bandPairs).toBe(0);
      for (const gate of course.gates) {
        expect(gate.pos.h).toBeLessThanOrEqual(optionA.radiusM * RACE_CYLINDER_MAX_ALT_FRAC + 1e-6);
        expect(Math.abs(gate.pos.u)).toBeLessThanOrEqual(
          optionA.widthM * RACE_CYLINDER_MAX_U_FRAC + 1e-6,
        );
      }
    }
  });
});

describe('sim/race-circuit wrap seam (s = 0 / C) & Great Ringworld (9.42e11 m) precision', () => {
  it('wraps courses, gate-plane crossings, and ghost interpolation cleanly across the s = 0 / C seam', () => {
    const spec = makeSpec(55n, presets.small);
    const C = spec.circumferenceM;
    // Start 250 m before the seam so consecutive gates straddle s = C -> 0.
    const seamOrigin = fromAbsS(C - 250, C, 0, 50);
    const course = generateRaceCourse(spec, 'arch-sprint', {
      origin: seamOrigin,
      groundSampler: () => 20,
    });

    const firstAbs = absS((course.gates[0] as RaceGate).pos);
    const lastAbs = absS((course.gates[course.gates.length - 1] as RaceGate).pos);
    expect(firstAbs).toBeGreaterThan(C * 0.9);
    expect(lastAbs).toBeLessThan(C * 0.1);

    // Fly entire seam-crossing circuit cleanly to completion.
    const state = createRaceCircuitState(course);
    const run = flyCourseAtSpeed(state, 160, 0.05);
    expect(state.phase).toBe('finished');
    expect(run.boostCount).toBe(course.gates.length);
    expect(state.bestGhost.completed).toBe(true);

    // Direct wrap-seam ghost interpolation test across C - 5 m -> +5 m.
    const track = createRaceGhostTrack(8, 'seam-test');
    const pA = fromAbsS(C - 5, C, -10, 100);
    const pB = fromAbsS(5, C, 10, 120);
    track.coordsF64.set([pA.ts0, pA.s, pA.u, 0, pB.ts0, pB.s, pB.u, 1]);
    track.motionF32.set([pA.h, Math.PI - 0.1, 0, 100, pB.h, -Math.PI + 0.1, 0.2, 120]);
    track.sampleCount = 2;
    track.totalTimeS = 1;

    const sample = createEmptyRaceGhostSample();
    sampleGhostAtInto(track, 0.5, C, sample);
    expect(sample.valid).toBe(true);
    // Midpoint between C - 5 and +5 must be at s = 0 (within 1e-6 m).
    const errFromZero = Math.abs(deltaPosS(fromAbsS(0, C, 0, 0), sample.pos, C));
    expect(errFromZero).toBeLessThan(1e-6);
    expect(sample.pos.u).toBeCloseTo(0, 6);
    expect(sample.pos.h).toBeCloseTo(110, 4);
    // Shortest-angle yaw across ±pi passes through ±pi, not 0.
    expect(Math.abs(Math.abs(sample.yawRad) - Math.PI)).toBeLessThan(1e-4);
  });

  it('maintains sub-meter precision on a Great Ringworld (C ≈ 9.42e11 m)', () => {
    const greatSpec = makeSpec(9001n, presets.great);
    expect(greatSpec.circumferenceM).toBeGreaterThan(9e11);
    const C = greatSpec.circumferenceM;

    // Anchor right beside the seam on the ~9.42e11 m ring.
    const origin = fromAbsS(C - 400, C, 100, 100);
    const course = generateRaceCourse(greatSpec, 'coastal-skimmer', {
      origin,
      groundSampler: () => 15,
    });
    expect(course.gates.length).toBeGreaterThanOrEqual(RACE_MIN_GATES);

    const state = createRaceCircuitState(course);
    const run = flyCourseAtSpeed(state, 110, 0.05);
    expect(state.phase).toBe('finished');
    expect(run.boostCount).toBe(course.gates.length);
    expect(run.finishResult.medal).toBe('gold');
    expect(state.elapsedS).toBeGreaterThan(0);
    expect(state.elapsedS).toBeLessThan(course.goldTimeS);

    // Sample PB ghost mid-run and ensure finite tile-relative position near the seam.
    const ghostOut = createEmptyRaceGhostSample();
    sampleGhostAtInto(state.bestGhost, state.elapsedS * 0.5, C, ghostOut);
    expect(ghostOut.valid).toBe(true);
    expect(Number.isFinite(ghostOut.pos.ts0)).toBe(true);
    expect(ghostOut.pos.s).toBeGreaterThanOrEqual(0);
    expect(ghostOut.pos.s).toBeLessThan(64);
  });
});

describe('sim/race-circuit state machine, guards, splits, medals & ghost playback', () => {
  const spec = makeSpec(2026n, presets.small);
  const course: RaceCourse = generateRaceCourse(spec, 'canyon-slalom', {
    groundSampler: () => 40,
  });

  it('enforces sequential gate order, hoop radius, forward direction, and teleport/antipode guard', () => {
    const C = course.circumferenceM;
    const state = createRaceCircuitState(course);
    const out = createEmptyRaceStepResult();
    const g0 = course.gates[0] as RaceGate;
    const g1 = course.gates[1] as RaceGate;
    const g2 = course.gates[2] as RaceGate;

    // 1. Flying through gate 2 while nextGateIndex === 0 must NOT trigger clearance.
    const beforeG2 = shiftPos(g2.pos, -g2.normalS * 10, -g2.normalU * 10, -g2.normalH * 10, C);
    const afterG2 = shiftPos(g2.pos, g2.normalS * 10, g2.normalU * 10, g2.normalH * 10, C);
    stepRaceCircuitInto(state, { pos: beforeG2, dtS: 0.05 }, out);
    stepRaceCircuitInto(state, { pos: afterG2, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(false);
    expect(state.phase).toBe('ready');
    expect(state.nextGateIndex).toBe(0);

    // 2. Teleport / antipode jump (> 1,500 m) across gate 0 sets teleportedSkipped and ignores crossing.
    const antipode = shiftPos(g0.pos, C * 0.5, 0, 0, C);
    const afterG0 = shiftPos(g0.pos, g0.normalS * 10, g0.normalU * 10, g0.normalH * 10, C);
    stepRaceCircuitInto(state, { pos: antipode, dtS: 0.05 }, out);
    stepRaceCircuitInto(state, { pos: afterG0, dtS: 0.05 }, out);
    expect(out.teleportedSkipped).toBe(true);
    expect(out.gateJustCleared).toBe(false);
    expect(state.phase).toBe('ready');

    // 3. Passing gate 0 outside hoop radius misses cleanly.
    const wideBefore = shiftPos(g0.pos, -g0.normalS * 10, -g0.normalU * 10, g0.radiusM + 15, C);
    const wideAfter = shiftPos(g0.pos, g0.normalS * 10, g0.normalU * 10, g0.radiusM + 15, C);
    stepRaceCircuitInto(state, { pos: wideBefore, dtS: 0.05 }, out);
    stepRaceCircuitInto(state, { pos: wideAfter, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(false);
    expect(state.phase).toBe('ready');

    // 4. Clean forward pass through gate 0 starts the race.
    const startBefore = shiftPos(g0.pos, -g0.normalS * 10, -g0.normalU * 10, -g0.normalH * 10, C);
    const startAfter = shiftPos(g0.pos, g0.normalS * 10, g0.normalU * 10, g0.normalH * 10, C);
    stepRaceCircuitInto(state, { pos: startBefore, dtS: 0.05, speedMps: 100 }, out);
    stepRaceCircuitInto(state, { pos: startAfter, dtS: 0.05, speedMps: 100 }, out);
    expect(out.gateJustCleared).toBe(true);
    expect(out.clearedGateIndex).toBe(0);
    expect(out.boostImpulseMps).toBe(g0.boostImpulseMps);
    expect(state.phase).toBe('racing');
    expect(state.nextGateIndex).toBe(1);

    // 5. Flying around gate 1 to approach from ahead, then crossing backwards, does NOT trigger clearance.
    const g1Bypass = shiftPos(g1.pos, g1.normalS * 10, 0, g1.radiusM + 40, C);
    const g1Ahead = shiftPos(g1.pos, g1.normalS * 10, g1.normalU * 10, g1.normalH * 10, C);
    const g1Behind = shiftPos(g1.pos, -g1.normalS * 10, -g1.normalU * 10, -g1.normalH * 10, C);
    stepRaceCircuitInto(state, { pos: g1Bypass, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(false);
    stepRaceCircuitInto(state, { pos: g1Ahead, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(false);
    stepRaceCircuitInto(state, { pos: g1Behind, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(false);
    expect(state.nextGateIndex).toBe(1);

    // 6. Flying forward through gate 1 clears it cleanly.
    stepRaceCircuitInto(state, { pos: g1Ahead, dtS: 0.05 }, out);
    expect(out.gateJustCleared).toBe(true);
    expect(out.clearedGateIndex).toBe(1);
    expect(state.nextGateIndex).toBe(2);
  });

  it('tracks sector splits, medals, PB persistence across reset/abort, and live ghost playback', () => {
    expect(evaluateRaceMedal(course, course.goldTimeS)).toBe('gold');
    expect(evaluateRaceMedal(course, (course.goldTimeS + course.silverTimeS) * 0.5)).toBe('silver');
    expect(evaluateRaceMedal(course, course.bronzeTimeS)).toBe('bronze');
    expect(evaluateRaceMedal(course, course.bronzeTimeS + 5)).toBe('none');
    expect(evaluateRaceMedal(course, Number.NaN)).toBe('none');

    const state = createRaceCircuitState(course);

    // Run 1 (slower, Silver/Bronze pace): establishes initial PB and ghost track.
    const slowRun = flyCourseAtSpeed(state, 82, 0.05);
    expect(slowRun.finishResult.finishedJustNow).toBe(true);
    expect(slowRun.finishResult.newPersonalBest).toBe(true);
    const firstPb = state.bestTimeS;
    expect(firstPb).toBeGreaterThan(course.goldTimeS);
    expect(state.bestGhost.sampleCount).toBeGreaterThan(10);
    expect(state.bestGhost.completed).toBe(true);

    // Verify ghost timestamps are monotonically non-decreasing.
    for (let i = 1; i < state.bestGhost.sampleCount; i++) {
      const tPrev = state.bestGhost.coordsF64[(i - 1) * 4 + 3] ?? 0;
      const tCur = state.bestGhost.coordsF64[i * 4 + 3] ?? 0;
      expect(tCur).toBeGreaterThanOrEqual(tPrev);
    }

    // Abort preserves PB and ghost track.
    resetRaceRun(state);
    abortRaceRun(state);
    expect(state.phase).toBe('aborted');
    expect(state.bestTimeS).toBe(firstPb);
    expect(state.bestGhost.sampleCount).toBeGreaterThan(10);

    // Run 2 (faster Gold pace): live PB ghost playback active & beats PB with negative split delta.
    resetRaceRun(state);
    const fastRun = flyCourseAtSpeed(state, 130, 0.05);
    expect(fastRun.finishResult.finishedJustNow).toBe(true);
    expect(fastRun.finishResult.medal).toBe('gold');
    expect(fastRun.finishResult.newPersonalBest).toBe(true);
    expect(fastRun.finishResult.lastSplitDeltaBestS).toBeLessThan(0);
    expect(fastRun.finishResult.ghostSample.valid).toBe(true);
    expect(state.bestTimeS).toBeLessThan(firstPb);
  });

  it('sanitizes hostile NaN, ±Infinity, -0, and null inputs without throwing or corrupting state', () => {
    const hostileCourse = generateRaceCourse(spec, 'coastal-skimmer', {
      groundSampler: () => Number.NaN,
    });
    expect(hostileCourse.gates.length).toBeGreaterThanOrEqual(RACE_MIN_GATES);
    for (const g of hostileCourse.gates) {
      expect(Number.isFinite(g.pos.h)).toBe(true);
      expect(g.pos.h).toBeGreaterThanOrEqual(RACE_MIN_CLEARANCE_M);
    }

    const state = createRaceCircuitState(hostileCourse);
    const out = createEmptyRaceStepResult();
    stepRaceCircuitInto(state, null, out);
    expect(out.phase).toBe('ready');
    expect(out.distanceToNextGateM).toBe(0);

    stepRaceCircuitInto(
      state,
      {
        pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: -0, h: Number.NEGATIVE_INFINITY },
        yawRad: Number.NaN,
        pitchRad: Number.POSITIVE_INFINITY,
        speedMps: -50,
        dtS: Number.NaN,
      },
      out,
    );
    expect(Number.isFinite(out.elapsedS)).toBe(true);
    expect(Number.isFinite(out.distanceToNextGateM)).toBe(true);
    expect(Object.is(out.elapsedS, -0)).toBe(false);

    const gSample = createEmptyRaceGhostSample();
    sampleGhostAtInto(null, Number.NaN, Number.NaN, gSample);
    expect(gSample.valid).toBe(false);
  });
});

describe('sim/race-circuit Rule-9 performance budget (zero per-tick allocations)', () => {
  it('executes 1,000 active stepRaceCircuitInto ticks with PB ghost playback well under budget via measureBudget', async () => {
    const spec = makeSpec(8080n, presets.great);
    const course = generateRaceCourse(spec, 'arch-sprint', { groundSampler: () => 30 });
    const state = createRaceCircuitState(course);

    // Seed a completed PB ghost so live binary-search ghost interpolation runs on every tick.
    flyCourseAtSpeed(state, 150, 0.05);
    expect(state.bestGhost.sampleCount).toBeGreaterThan(10);

    resetRaceRun(state);
    const out = createEmptyRaceStepResult();
    const g0 = course.gates[0] as RaceGate;
    // Start inside gate 0 to enter active racing phase.
    stepRaceCircuitInto(
      state,
      { pos: g0.pos, yawRad: 0, pitchRad: 0, speedMps: 140, dtS: 0.016 },
      out,
    );
    expect(state.phase).toBe('racing');

    const probePos: RingPos = { ts0: g0.pos.ts0, s: g0.pos.s, u: g0.pos.u, h: g0.pos.h };
    const probeInput = { pos: probePos, yawRad: 0.1, pitchRad: 0.02, speedMps: 140, dtS: 0.016 };
    const TICKS = 1_000;

    const bench = await measureBudget(
      () => {
        state.elapsedS = 1.0;
        state.ghostSampleAccumS = 0;
        state.activeGhost.sampleCount = 1;
        for (let i = 0; i < TICKS; i++) {
          probePos.s = (i % 60) + 0.25;
          stepRaceCircuitInto(state, probeInput, out);
        }
      },
      { rounds: 7, warmups: 2, pauseMs: 5 },
    );

    console.info(
      `[race-circuit] 1000 ticks (with live PB ghost playback): normalisedMs=${bench.normalisedMs.toFixed(3)} ms, rawMs=${bench.ms.toFixed(3)} ms, perTick=${bench.normalisedMs.toFixed(3)} us (runnerFactor=${bench.runnerFactor.toFixed(2)})`,
    );

    // Real budget: < 0.5 ms per 1,000 ticks (< 0.5 us/tick); Rule-9 10x CI cap: < 5.0 ms.
    expect(bench.normalisedMs).toBeLessThan(5.0);
    expect(out.ghostSample.valid).toBe(true);
  });
});
