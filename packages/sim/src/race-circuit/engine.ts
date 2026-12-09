// Zero-allocation aerial gate race state tracker, wrap-safe gate-plane crossing detector,
// sector split delta computer, next-gate bearing/elevation guidance, and compact ghost recorder
// & playback interpolator (`packages/sim/src/race-circuit/engine.ts`).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  createRaceGhostTrack,
  RACE_GHOST_COORDS_STRIDE,
  RACE_GHOST_MOTION_STRIDE,
  RACE_GHOST_SAMPLE_INTERVAL_S,
  RACE_MAX_GATES,
  RACE_MAX_GHOST_SAMPLES,
  RACE_TELEPORT_GUARD_M,
  type RaceCircuitInput,
  type RaceCircuitState,
  type RaceCourse,
  type RaceGhostSample,
  type RaceGhostTrack,
  type RaceMedal,
  type RaceStepResult,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const TELEPORT_GUARD_SQ = RACE_TELEPORT_GUARD_M * RACE_TELEPORT_GUARD_M;

function sanitizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  if (!Number.isFinite(fromRad) || !Number.isFinite(toRad)) return 0;
  return sanitizeZero(floorMod(toRad - fromRad + Math.PI, TWO_PI) - Math.PI);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return Boolean(
    pos &&
      typeof pos === 'object' &&
      Number.isFinite(pos.ts0) &&
      Number.isFinite(pos.s) &&
      Number.isFinite(pos.u) &&
      Number.isFinite(pos.h),
  );
}

/** Evaluates medal award (`gold` / `silver` / `bronze` / `none`) against course par times. */
export function evaluateRaceMedal(course: RaceCourse, finishTimeS: number): RaceMedal {
  if (!Number.isFinite(finishTimeS) || finishTimeS <= 0) return 'none';
  if (finishTimeS <= course.goldTimeS) return 'gold';
  if (finishTimeS <= course.silverTimeS) return 'silver';
  if (finishTimeS <= course.bronzeTimeS) return 'bronze';
  return 'none';
}

/** Creates pre-allocated mutable `RaceCircuitState` for `course` (zero per-tick allocations thereafter). */
export function createRaceCircuitState(
  course: RaceCourse,
  ghostCapacity: number = RACE_MAX_GHOST_SAMPLES,
): RaceCircuitState {
  const bestSectorSplitsS = new Float64Array(RACE_MAX_GATES);
  bestSectorSplitsS.fill(Number.POSITIVE_INFINITY);
  return {
    course,
    phase: 'ready',
    elapsedS: 0,
    nextGateIndex: 0,
    gatesCleared: 0,
    hasPrevPos: false,
    prevPos: { ts0: 0, s: 0, u: 0, h: 0 },
    sectorSplitsS: new Float64Array(RACE_MAX_GATES),
    bestSectorSplitsS,
    bestTimeS: Number.POSITIVE_INFINITY,
    lastSplitDeltaParS: 0,
    lastSplitDeltaBestS: 0,
    medal: 'none',
    ghostSampleAccumS: 0,
    activeGhost: createRaceGhostTrack(ghostCapacity, course.id),
    bestGhost: createRaceGhostTrack(ghostCapacity, course.id),
  };
}

/** Resets run state for a fresh attempt while preserving personal-best splits and ghost track. */
export function resetRaceRun(state: RaceCircuitState): void {
  state.phase = 'ready';
  state.elapsedS = 0;
  state.nextGateIndex = 0;
  state.gatesCleared = 0;
  state.hasPrevPos = false;
  state.sectorSplitsS.fill(0);
  state.lastSplitDeltaParS = 0;
  state.lastSplitDeltaBestS = 0;
  state.medal = 'none';
  state.ghostSampleAccumS = 0;
  state.activeGhost.sampleCount = 0;
  state.activeGhost.totalTimeS = 0;
  state.activeGhost.courseId = state.course.id;
  state.activeGhost.completed = false;
}

/** Aborts an active run cleanly without altering personal-best records. */
export function abortRaceRun(state: RaceCircuitState): void {
  state.phase = 'aborted';
  state.hasPrevPos = false;
}

function recordGhostSample(
  ghost: RaceGhostTrack,
  pos: RingPos,
  timeS: number,
  yawRad: number,
  pitchRad: number,
  speedMps: number,
): void {
  const idx = ghost.sampleCount;
  if (idx >= ghost.capacity) return;
  const cOff = idx * RACE_GHOST_COORDS_STRIDE;
  ghost.coordsF64[cOff] = sanitizeZero(pos.ts0);
  ghost.coordsF64[cOff + 1] = sanitizeZero(pos.s);
  ghost.coordsF64[cOff + 2] = sanitizeZero(pos.u);
  ghost.coordsF64[cOff + 3] = sanitizeZero(timeS);

  const mOff = idx * RACE_GHOST_MOTION_STRIDE;
  ghost.motionF32[mOff] = sanitizeZero(pos.h);
  ghost.motionF32[mOff + 1] = sanitizeZero(yawRad);
  ghost.motionF32[mOff + 2] = sanitizeZero(pitchRad);
  ghost.motionF32[mOff + 3] = sanitizeZero(speedMps);

  ghost.sampleCount = idx + 1;
  ghost.totalTimeS = timeS;
}

function copyGhostInto(src: RaceGhostTrack, dst: RaceGhostTrack): void {
  const count = Math.min(src.sampleCount, dst.capacity);
  const cLen = count * RACE_GHOST_COORDS_STRIDE;
  for (let i = 0; i < cLen; i++) {
    dst.coordsF64[i] = src.coordsF64[i] ?? 0;
  }
  const mLen = count * RACE_GHOST_MOTION_STRIDE;
  for (let i = 0; i < mLen; i++) {
    dst.motionF32[i] = src.motionF32[i] ?? 0;
  }
  dst.sampleCount = count;
  dst.totalTimeS = src.totalTimeS;
  dst.courseId = src.courseId;
  dst.completed = src.completed;
}

// Reusable scratch RingPos instances for zero-alloc binary-search ghost interpolation.
const ghostPosA: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const ghostPosB: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Zero-allocation wrap-safe playback interpolation for a recorded `RaceGhostTrack` at `timeS`.
 * Mutates `out` in-place and returns `out`.
 */
export function sampleGhostAtInto(
  ghost: Readonly<RaceGhostTrack> | null | undefined,
  timeS: number,
  circumferenceM: number,
  out: RaceGhostSample,
): RaceGhostSample {
  if (
    !ghost ||
    ghost.sampleCount <= 0 ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    out.valid = false;
    out.timeS = 0;
    return out;
  }

  const n = ghost.sampleCount;
  const coords = ghost.coordsF64;
  const motion = ghost.motionF32;
  const tClamped = Math.max(0, timeS);

  // Fast boundary checks (before first or at/after last sample).
  const firstT = coords[3] ?? 0;
  if (n === 1 || tClamped <= firstT) {
    out.valid = true;
    out.pos.ts0 = coords[0] ?? 0;
    out.pos.s = coords[1] ?? 0;
    out.pos.u = coords[2] ?? 0;
    out.pos.h = motion[0] ?? 0;
    out.yawRad = motion[1] ?? 0;
    out.pitchRad = motion[2] ?? 0;
    out.speedMps = motion[3] ?? 0;
    out.timeS = firstT;
    return out;
  }

  const lastIdx = n - 1;
  const lastCOff = lastIdx * RACE_GHOST_COORDS_STRIDE;
  const lastT = coords[lastCOff + 3] ?? 0;
  if (tClamped >= lastT) {
    const lastMOff = lastIdx * RACE_GHOST_MOTION_STRIDE;
    out.valid = true;
    out.pos.ts0 = coords[lastCOff] ?? 0;
    out.pos.s = coords[lastCOff + 1] ?? 0;
    out.pos.u = coords[lastCOff + 2] ?? 0;
    out.pos.h = motion[lastMOff] ?? 0;
    out.yawRad = motion[lastMOff + 1] ?? 0;
    out.pitchRad = motion[lastMOff + 2] ?? 0;
    out.speedMps = motion[lastMOff + 3] ?? 0;
    out.timeS = lastT;
    return out;
  }

  // Binary search bracket [lo, lo + 1] such that t[lo] <= tClamped <= t[lo + 1].
  let lo = 0;
  let hi = lastIdx;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    const midT = coords[mid * RACE_GHOST_COORDS_STRIDE + 3] ?? 0;
    if (midT <= tClamped) lo = mid;
    else hi = mid;
  }

  const cA = lo * RACE_GHOST_COORDS_STRIDE;
  const cB = hi * RACE_GHOST_COORDS_STRIDE;
  const mA = lo * RACE_GHOST_MOTION_STRIDE;
  const mB = hi * RACE_GHOST_MOTION_STRIDE;

  const tA = coords[cA + 3] ?? 0;
  const tB = coords[cB + 3] ?? tA;
  const span = tB - tA;
  const alpha = span > 1e-9 ? Math.max(0, Math.min(1, (tClamped - tA) / span)) : 0;

  ghostPosA.ts0 = coords[cA] ?? 0;
  ghostPosA.s = coords[cA + 1] ?? 0;
  ghostPosA.u = coords[cA + 2] ?? 0;
  ghostPosA.h = motion[mA] ?? 0;

  ghostPosB.ts0 = coords[cB] ?? 0;
  ghostPosB.s = coords[cB + 1] ?? 0;
  ghostPosB.u = coords[cB + 2] ?? 0;
  ghostPosB.h = motion[mB] ?? 0;

  // Wrap-safe tile-relative interpolation across s = 0 / C seams (matches normalisePos semantics).
  const ds = deltaPosS(ghostPosA, ghostPosB, circumferenceM) * alpha;
  const ts0Floor = Math.floor(ghostPosA.ts0);
  const sTotal = ghostPosA.s + (ghostPosA.ts0 - ts0Floor) * TILE_BASE_M + ds;
  let carry = Math.floor(sTotal / TILE_BASE_M);
  let sWrapped = sTotal - carry * TILE_BASE_M;
  if (sWrapped >= TILE_BASE_M) {
    sWrapped = 0;
    carry += 1;
  } else if (sWrapped < 0) {
    sWrapped = 0;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0
      ? floorMod(ts0Floor + carry, tilesAround)
      : ts0Floor + carry;

  out.valid = true;
  out.pos.ts0 = sanitizeZero(wrappedTs0);
  out.pos.s = sanitizeZero(sWrapped);
  out.pos.u = sanitizeZero(ghostPosA.u + (ghostPosB.u - ghostPosA.u) * alpha);
  out.pos.h = sanitizeZero(ghostPosA.h + (ghostPosB.h - ghostPosA.h) * alpha);
  const yawA = motion[mA + 1] ?? 0;
  const yawB = motion[mB + 1] ?? yawA;
  out.yawRad = sanitizeZero(yawA + shortestAngleDelta(yawA, yawB) * alpha);
  const pitchA = motion[mA + 2] ?? 0;
  const pitchB = motion[mB + 2] ?? pitchA;
  out.pitchRad = sanitizeZero(pitchA + (pitchB - pitchA) * alpha);
  const spdA = motion[mA + 3] ?? 0;
  const spdB = motion[mB + 3] ?? spdA;
  out.speedMps = sanitizeZero(spdA + (spdB - spdA) * alpha);
  out.timeS = sanitizeZero(tClamped);
  return out;
}

/**
 * Zero-allocation fixed-tick race step: updates elapsed clock, detects wrap-safe sequential
 * gate-plane crossings (with teleport/antipode guard), updates sector splits, personal-best
 * ghost recording & live ghost playback, and writes next-gate guidance into `resultOut`.
 */
export function stepRaceCircuitInto(
  state: RaceCircuitState,
  input: RaceCircuitInput | null | undefined,
  resultOut: RaceStepResult,
): RaceStepResult {
  const course = state.course;
  const totalGates = course.gates.length;
  const C = course.circumferenceM;

  resultOut.gateJustCleared = false;
  resultOut.clearedGateIndex = -1;
  resultOut.boostImpulseMps = 0;
  resultOut.finishedJustNow = false;
  resultOut.newPersonalBest = false;
  resultOut.teleportedSkipped = false;
  resultOut.totalGates = totalGates;

  if (totalGates === 0 || !input || !isFinitePos(input.pos) || !Number.isFinite(C) || C <= 0) {
    resultOut.phase = state.phase;
    resultOut.elapsedS = state.elapsedS;
    resultOut.nextGateIndex = state.nextGateIndex;
    resultOut.gatesCleared = state.gatesCleared;
    resultOut.lastSplitDeltaParS = state.lastSplitDeltaParS;
    resultOut.lastSplitDeltaBestS = state.lastSplitDeltaBestS;
    resultOut.distanceToNextGateM = 0;
    resultOut.bearingToNextGateRad = 0;
    resultOut.relativeBearingRad = 0;
    resultOut.elevationDeltaM = 0;
    resultOut.elevationAngleRad = 0;
    resultOut.medal = state.medal;
    resultOut.ghostSample.valid = false;
    return resultOut;
  }

  const dtS = Number.isFinite(input.dtS) && input.dtS > 0 ? Math.min(0.5, input.dtS) : 0;
  const yawRad = Number.isFinite(input.yawRad) ? (input.yawRad as number) : 0;
  const pitchRad = Number.isFinite(input.pitchRad) ? (input.pitchRad as number) : 0;
  const speedMps =
    Number.isFinite(input.speedMps) && (input.speedMps as number) >= 0
      ? (input.speedMps as number)
      : 0;
  const pos = input.pos;

  const prevElapsedS = state.elapsedS;
  if (state.phase === 'racing') {
    state.elapsedS += dtS;
  }

  let startedThisTick = false;

  if (state.phase === 'ready' || state.phase === 'racing') {
    const gate = course.gates[state.nextGateIndex];
    if (gate) {
      let cleared = false;
      let crossTimeS = state.elapsedS;
      let startResidualS = 0;

      if (state.hasPrevPos) {
        const segS = deltaPosS(state.prevPos, pos, C);
        const segU = pos.u - state.prevPos.u;
        const segH = pos.h - state.prevPos.h;
        const segLenSq = segS * segS + segU * segU + segH * segH;

        if (segLenSq > TELEPORT_GUARD_SQ) {
          resultOut.teleportedSkipped = true;
        } else {
          const p0S = deltaPosS(gate.pos, state.prevPos, C);
          const p0U = state.prevPos.u - gate.pos.u;
          const p0H = state.prevPos.h - gate.pos.h;

          const p1S = deltaPosS(gate.pos, pos, C);
          const p1U = pos.u - gate.pos.u;
          const p1H = pos.h - gate.pos.h;

          const d0 = p0S * gate.normalS + p0U * gate.normalU + p0H * gate.normalH;
          const d1 = p1S * gate.normalS + p1U * gate.normalU + p1H * gate.normalH;
          const denom = d1 - d0;

          // Forward plane crossing from behind (<= 0) to ahead (>= 0).
          if (d0 <= 0 && d1 >= 0 && denom > 1e-6) {
            const alpha = Math.max(0, Math.min(1, -d0 / denom));
            const ixS = p0S + segS * alpha;
            const ixU = p0U + segU * alpha;
            const ixH = p0H + segH * alpha;
            const radSq = ixS * ixS + ixU * ixU + ixH * ixH;
            if (radSq <= gate.radiusM * gate.radiusM) {
              cleared = true;
              if (state.phase === 'ready') {
                crossTimeS = 0;
                startResidualS = sanitizeZero(dtS * (1 - alpha));
              } else {
                crossTimeS = prevElapsedS + dtS * alpha;
              }
            }
          }
        }
      } else if (state.phase === 'ready' && state.nextGateIndex === 0) {
        // Allow immediate launch only when spawning directly on gate 0's start plane (within ±2.5 m).
        const p1S = deltaPosS(gate.pos, pos, C);
        const p1U = pos.u - gate.pos.u;
        const p1H = pos.h - gate.pos.h;
        const d1 = p1S * gate.normalS + p1U * gate.normalU + p1H * gate.normalH;
        const planeRadSq = p1S * p1S + p1U * p1U + p1H * p1H - d1 * d1;
        if (Math.abs(d1) <= 2.5 && planeRadSq <= gate.radiusM * gate.radiusM) {
          cleared = true;
          crossTimeS = 0;
        }
      }

      if (cleared) {
        const clearedIdx = gate.index;
        resultOut.gateJustCleared = true;
        resultOut.clearedGateIndex = clearedIdx;
        resultOut.boostImpulseMps = gate.boostImpulseMps;

        if (state.phase === 'ready' && clearedIdx === 0) {
          startedThisTick = true;
          state.phase = 'racing';
          state.elapsedS = startResidualS;
          state.ghostSampleAccumS = startResidualS;
          state.activeGhost.sampleCount = 0;
          state.activeGhost.totalTimeS = 0;
          state.activeGhost.courseId = course.id;
          state.activeGhost.completed = false;
          recordGhostSample(state.activeGhost, gate.pos, 0, yawRad, pitchRad, speedMps);
          crossTimeS = 0;
        }

        if (clearedIdx < state.sectorSplitsS.length) {
          state.sectorSplitsS[clearedIdx] = crossTimeS;
        }
        state.lastSplitDeltaParS = sanitizeZero(crossTimeS - gate.parSplitS);
        const prevBestSplit =
          clearedIdx < state.bestSectorSplitsS.length
            ? (state.bestSectorSplitsS[clearedIdx] ?? Number.POSITIVE_INFINITY)
            : Number.POSITIVE_INFINITY;
        state.lastSplitDeltaBestS = Number.isFinite(prevBestSplit)
          ? sanitizeZero(crossTimeS - prevBestSplit)
          : 0;

        state.gatesCleared = clearedIdx + 1;
        state.nextGateIndex = clearedIdx + 1;

        // Check finish on final gate!
        if (state.nextGateIndex >= totalGates) {
          state.phase = 'finished';
          state.elapsedS = crossTimeS;
          state.medal = evaluateRaceMedal(course, crossTimeS);
          resultOut.finishedJustNow = true;

          // Capture exact finish frame in ghost recording.
          recordGhostSample(state.activeGhost, pos, crossTimeS, yawRad, pitchRad, speedMps);
          state.activeGhost.completed = true;

          if (crossTimeS > 0 && crossTimeS < state.bestTimeS) {
            state.bestTimeS = crossTimeS;
            for (let k = 0; k < totalGates && k < state.bestSectorSplitsS.length; k++) {
              state.bestSectorSplitsS[k] = state.sectorSplitsS[k] ?? 0;
            }
            copyGhostInto(state.activeGhost, state.bestGhost);
            resultOut.newPersonalBest = true;
          }
        }
      }
    }

    // Record compact 10 Hz ghost telemetry while racing (skip on start tick since t=0 was just recorded).
    if (state.phase === 'racing' && !startedThisTick) {
      state.ghostSampleAccumS += dtS;
      if (state.ghostSampleAccumS >= RACE_GHOST_SAMPLE_INTERVAL_S) {
        state.ghostSampleAccumS -= RACE_GHOST_SAMPLE_INTERVAL_S;
        if (state.ghostSampleAccumS >= RACE_GHOST_SAMPLE_INTERVAL_S) {
          state.ghostSampleAccumS = 0;
        }
        recordGhostSample(state.activeGhost, pos, state.elapsedS, yawRad, pitchRad, speedMps);
      }
    }
  }

  // Update prevPos in-place (zero allocation).
  state.prevPos.ts0 = sanitizeZero(pos.ts0);
  state.prevPos.s = sanitizeZero(pos.s);
  state.prevPos.u = sanitizeZero(pos.u);
  state.prevPos.h = sanitizeZero(pos.h);
  state.hasPrevPos = true;

  // Next-gate bearing & elevation guidance.
  const targetGate =
    state.nextGateIndex < totalGates
      ? course.gates[state.nextGateIndex]
      : course.gates[totalGates - 1];
  if (targetGate) {
    const gDs = deltaPosS(pos, targetGate.pos, C);
    const gDu = targetGate.pos.u - pos.u;
    const gDh = targetGate.pos.h - pos.h;
    const horiz = Math.hypot(gDs, gDu);
    const dist3d = Math.hypot(horiz, gDh);
    const bearing = Math.atan2(gDu, gDs);

    resultOut.distanceToNextGateM = sanitizeZero(dist3d);
    resultOut.bearingToNextGateRad = sanitizeZero(bearing);
    resultOut.relativeBearingRad = shortestAngleDelta(yawRad, bearing);
    resultOut.elevationDeltaM = sanitizeZero(gDh);
    resultOut.elevationAngleRad = sanitizeZero(Math.atan2(gDh, Math.max(1e-6, horiz)));
  }

  // Live playback of personal-best ghost at current elapsed time.
  if (state.bestGhost.sampleCount > 0 && (state.phase === 'racing' || state.phase === 'finished')) {
    sampleGhostAtInto(state.bestGhost, state.elapsedS, C, resultOut.ghostSample);
  } else {
    resultOut.ghostSample.valid = false;
  }

  resultOut.phase = state.phase;
  resultOut.elapsedS = sanitizeZero(state.elapsedS);
  resultOut.nextGateIndex = state.nextGateIndex;
  resultOut.gatesCleared = state.gatesCleared;
  resultOut.lastSplitDeltaParS = state.lastSplitDeltaParS;
  resultOut.lastSplitDeltaBestS = state.lastSplitDeltaBestS;
  resultOut.medal = state.medal;

  return resultOut;
}
