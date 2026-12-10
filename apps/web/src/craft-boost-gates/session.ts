// Deterministic valley boost-gate course session, segment crossing math,
// boost timers, and private per-ring best-time persistence (`?flags=craft-boost-gates`).
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { BoostGateRenderInput, BoostGateState } from './render-bridge.ts';

export const BOOST_COURSE_MIN_GATES = 8;
export const BOOST_COURSE_MAX_GATES = 12;
export const BOOST_GATE_CHARGE_DURATION_S = 2.5;
export const BOOST_STORAGE_PREFIX = 'arcward:craft-boost-gates:v1:';
export const MAX_BOOST_GATES_STORAGE_BYTES = 256;

export interface BoostCourseGate {
  readonly id: number;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly fwdS: number;
  readonly fwdU: number;
}

export interface BoostCourseSession {
  readonly courseId: number;
  gates: readonly BoostCourseGate[];
  nextIndex: number;
  startedSimS: number | null;
  boostUntilSimS: number;
  lastSplitS: number | null;
  lastCompletionS: number | null;
  bestTimeS: number | null;
  completedCount: number;
}

export interface BoostStepOutcome {
  readonly clearedGateIndex: number | null;
  readonly completedCourse: boolean;
  readonly isNewBest: boolean;
  readonly boostActive: boolean;
  readonly boostRemainingS: number;
}

function clampFinite(v: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function unit2(dx: number, dy: number): [number, number] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return [1, 0];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 1e-10) || !Number.isFinite(l2)) return [1, 0];
  const inv = 1 / Math.sqrt(l2);
  return [dx * inv, dy * inv];
}

/**
 * Deterministically places 8–12 slalom airborne boost rings ahead of `origin` along ridges
 * and valleys with terrain + water altitude clearance.
 */
function nextCourseRand01(state: { value: number }): number {
  let z = (state.value + 0x9e37_79b9) | 0;
  state.value = z;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35);
  return ((z ^ (z >>> 16)) >>> 0) / 4_294_967_296;
}

function mixCourseSeed(seed: bigint | undefined, originS: number, courseIndex: number): number {
  const lo = typeof seed === 'bigint' ? Number(BigInt.asUintN(32, seed)) : 0x517c_c1b7;
  const hi = typeof seed === 'bigint' ? Number(BigInt.asUintN(32, seed >> 32n)) : 0x9e37_79b9;
  const bucket = Math.floor(floorMod(originS, 1e9) / 250) | 0;
  return (lo ^ Math.imul(hi | 1, 0x27d4_eb2d) ^ bucket ^ (courseIndex | 0)) >>> 0;
}

function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapBoostGateAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed delta along `s` (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeBoostGateDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapBoostGateAbsS(from, circM);
  const b = wrapBoostGateAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

export function buildBoostCourse(
  spec: Readonly<RingSpec> | null | undefined,
  origin: Readonly<RingPos> | null | undefined,
  groundHeightAt?: (pos: RingPos) => number,
  courseIndex = 0,
): BoostCourseGate[] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [];
  const circM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 100 ? spec.circumferenceM : 1e6;
  const widthM = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 4000;
  const waterM = 0;
  const halfRimSafe = Math.max(0, widthM * 0.42);
  const safeOrigin =
    origin && typeof origin === 'object' && !Array.isArray(origin) ? origin : undefined;
  const originS = safeOrigin ? wrapBoostGateAbsS(safeOrigin, circM) : 0;
  const originU = clampFinite(safeOrigin?.u, -halfRimSafe, halfRimSafe, 0);

  const prng = {
    value: mixCourseSeed(spec.seed, originS, Number.isFinite(courseIndex) ? courseIndex : 0),
  };
  const span = BOOST_COURSE_MAX_GATES - BOOST_COURSE_MIN_GATES + 1;
  const count =
    BOOST_COURSE_MIN_GATES + Math.min(span - 1, Math.floor(nextCourseRand01(prng) * span));
  const slalomAmp = Math.min(halfRimSafe * 0.65, 480 + nextCourseRand01(prng) * 420);
  const dir = nextCourseRand01(prng) < 0.5 ? -1 : 1;

  const rawPts: Array<{ pos: RingPos; radiusM: number; u: number; s: number }> = [];
  let cursorS = originS + 140;
  for (let i = 0; i < count; i++) {
    if (i > 0) cursorS += 165 + nextCourseRand01(prng) * 115;
    const sWrapped = floorMod(cursorS, circM);
    const wave = ((i + 0.5) / count) * Math.PI * 2.5;
    const uRaw =
      originU * 0.35 + dir * Math.sin(wave) * slalomAmp + (nextCourseRand01(prng) - 0.5) * 90;
    const u = Math.max(-halfRimSafe, Math.min(halfRimSafe, uRaw));
    const probePos = fromAbsS(sWrapped, circM, u, waterM);
    let groundH = waterM;
    if (typeof groundHeightAt === 'function') {
      try {
        const g = groundHeightAt(probePos);
        if (Number.isFinite(g)) groundH = g;
      } catch {
        groundH = waterM;
      }
    }
    const baseSurfaceH = Math.max(groundH, waterM);
    const h = baseSurfaceH + 34 + nextCourseRand01(prng) * 42 + (i % 2 === 1 ? 14 : 0);
    const radiusM = 16 + nextCourseRand01(prng) * 6;
    rawPts.push({ pos: fromAbsS(sWrapped, circM, u, h), radiusM, u, s: sWrapped });
  }

  return rawPts.map((pt, i) => {
    let dsTan = 1;
    let duTan = 0;
    const next = i + 1 < rawPts.length ? rawPts[i + 1] : undefined;
    const prev = i > 0 ? rawPts[i - 1] : undefined;
    if (next) {
      dsTan = deltaPosS(pt.pos, next.pos, circM);
      duTan = next.u - pt.u;
    } else if (prev) {
      dsTan = deltaPosS(prev.pos, pt.pos, circM);
      duTan = pt.u - prev.u;
    }
    const [fwdS, fwdU] = unit2(dsTan, duTan);
    return {
      id: i,
      pos: pt.pos,
      radiusM: pt.radiusM,
      fwdS,
      fwdU,
    };
  });
}

export function createBoostCourseSession(
  gates: readonly BoostCourseGate[],
  bestTimeS: number | null,
  courseId = 0,
): BoostCourseSession {
  return {
    courseId,
    gates,
    nextIndex: 0,
    startedSimS: null,
    boostUntilSimS: Number.NEGATIVE_INFINITY,
    lastSplitS: null,
    lastCompletionS: null,
    bestTimeS: bestTimeS !== null && Number.isFinite(bestTimeS) && bestTimeS > 0 ? bestTimeS : null,
    completedCount: 0,
  };
}

/** Projects a motion segment `prev -> cur` against `gate` using shortest `deltaPosS` chord distance. */
export function segmentPassesThroughGate(
  prev: Readonly<RingPos>,
  cur: Readonly<RingPos>,
  gate: Readonly<BoostCourseGate>,
  circumferenceM: number,
): boolean {
  if (
    !prev ||
    typeof prev !== 'object' ||
    Array.isArray(prev) ||
    !cur ||
    typeof cur !== 'object' ||
    Array.isArray(cur) ||
    !gate ||
    typeof gate !== 'object' ||
    Array.isArray(gate) ||
    !gate.pos ||
    typeof gate.pos !== 'object' ||
    Array.isArray(gate.pos)
  ) {
    return false;
  }
  const circM = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const ax = safeBoostGateDeltaS(gate.pos, prev, circM);
  const ay =
    (Number.isFinite(prev.u) ? prev.u : 0) - (Number.isFinite(gate.pos.u) ? gate.pos.u : 0);
  const az =
    (Number.isFinite(prev.h) ? prev.h : 0) - (Number.isFinite(gate.pos.h) ? gate.pos.h : 0);

  const dsMove = safeBoostGateDeltaS(prev, cur, circM);
  const duMove = (Number.isFinite(cur.u) ? cur.u : 0) - (Number.isFinite(prev.u) ? prev.u : 0);
  const dhMove = (Number.isFinite(cur.h) ? cur.h : 0) - (Number.isFinite(prev.h) ? prev.h : 0);

  if (
    !Number.isFinite(ax) ||
    !Number.isFinite(ay) ||
    !Number.isFinite(az) ||
    !Number.isFinite(dsMove) ||
    !Number.isFinite(duMove) ||
    !Number.isFinite(dhMove)
  ) {
    return false;
  }

  const segLenSq = dsMove * dsMove + duMove * duMove + dhMove * dhMove;
  let t = 0;
  if (segLenSq > 1e-8) {
    t = Math.max(0, Math.min(1, -(ax * dsMove + ay * duMove + az * dhMove) / segLenSq));
  }
  const cx = ax + dsMove * t;
  const cy = ay + duMove * t;
  const cz = az + dhMove * t;
  const distSq = cx * cx + cy * cy + cz * cz;
  const passRadius = Math.max(4, gate.radiusM * 1.15);
  return distSq <= passRadius * passRadius;
}

/** Advances the active course session across a `(prevPos, nextPos)` step at `nowSimS`. */
export function stepBoostCourse(
  session: BoostCourseSession,
  prevPos: Readonly<RingPos>,
  nextPos: Readonly<RingPos>,
  circumferenceM: number,
  nowSimS: number,
): BoostStepOutcome {
  const safeNow = Number.isFinite(nowSimS) ? nowSimS : 0;
  const idx = session.nextIndex;
  const gate = idx >= 0 && idx < session.gates.length ? session.gates[idx] : undefined;

  let clearedGateIndex: number | null = null;
  let completedCourse = false;
  let isNewBest = false;

  if (gate && segmentPassesThroughGate(prevPos, nextPos, gate, circumferenceM)) {
    clearedGateIndex = idx;
    if (session.startedSimS === null) {
      session.startedSimS = safeNow;
      session.lastSplitS = 0;
    } else {
      session.lastSplitS = Math.max(0, safeNow - session.startedSimS);
    }
    session.boostUntilSimS = safeNow + BOOST_GATE_CHARGE_DURATION_S;
    session.nextIndex = idx + 1;

    if (session.nextIndex >= session.gates.length) {
      completedCourse = true;
      const elapsed = Math.max(0, safeNow - (session.startedSimS ?? safeNow));
      session.lastCompletionS = elapsed;
      session.completedCount++;
      if (session.bestTimeS === null || elapsed < session.bestTimeS) {
        session.bestTimeS = elapsed;
        isNewBest = true;
      }
    }
  }

  const boostRemainingS = Math.max(0, session.boostUntilSimS - safeNow);
  return {
    clearedGateIndex,
    completedCourse,
    isNewBest,
    boostActive: boostRemainingS > 0,
    boostRemainingS,
  };
}

/** Converts current session gates into GPU bridge render inputs with state badges (`cleared`/`next`/`upcoming`). */
export function toRenderGates(session: BoostCourseSession): BoostGateRenderInput[] {
  return session.gates.map((g, i) => {
    const state: BoostGateState =
      i < session.nextIndex ? 'cleared' : i === session.nextIndex ? 'next' : 'upcoming';
    return {
      id: g.id,
      pos: g.pos,
      radiusM: g.radiusM,
      fwdS: g.fwdS,
      fwdU: g.fwdU,
      state,
    };
  });
}

export function loadBestCourseTimeS(
  ringKeyStr: string,
  storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage,
): number | null {
  if (
    !storage ||
    typeof storage.getItem !== 'function' ||
    typeof ringKeyStr !== 'string' ||
    !ringKeyStr
  ) {
    return null;
  }
  try {
    const raw = storage.getItem(`${BOOST_STORAGE_PREFIX}${ringKeyStr}`);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BOOST_GATES_STORAGE_BYTES) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const val = Object.hasOwn(rec, 'bestTimeS') ? rec.bestTimeS : undefined;
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

export function saveBestCourseTimeS(
  ringKeyStr: string,
  bestTimeS: number,
  storage: Pick<Storage, 'setItem'> | null | undefined = globalThis.localStorage,
): boolean {
  if (
    !storage ||
    typeof storage.setItem !== 'function' ||
    !ringKeyStr ||
    !Number.isFinite(bestTimeS) ||
    bestTimeS <= 0
  ) {
    return false;
  }
  try {
    storage.setItem(`${BOOST_STORAGE_PREFIX}${ringKeyStr}`, JSON.stringify({ bestTimeS }));
    return true;
  } catch {
    return false;
  }
}
