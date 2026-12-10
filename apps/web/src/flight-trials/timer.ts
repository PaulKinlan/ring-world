// Pure split-timer, medal evaluator & safe localStorage persistence for `?flags=flight-trials`.
import { cleanZero, type FlightCourseSpec } from './courses.ts';

export const FLIGHT_TRIALS_STORAGE_KEY = 'arcward.flight-trials.pb.v1';
/** Pre-`JSON.parse` byte/character cap for localStorage PB persistence to prevent storage DoS. */
export const MAX_FLIGHT_TRIALS_STORAGE_BYTES = 16_384;

export type TrialMedal = 'gold' | 'silver' | 'bronze' | 'none';

export interface CoursePbRecord {
  readonly courseId: string;
  readonly bestTimeS: number;
  readonly medal: TrialMedal;
  readonly splitsS: readonly number[];
}

export interface TrialRunState {
  readonly courseId: string;
  readonly active: boolean;
  readonly finished: boolean;
  readonly startedAtS: number | null;
  readonly elapsedS: number;
  readonly nextGateIndex: number;
  readonly splitsS: readonly number[];
  readonly medal: TrialMedal;
  readonly isNewPb: boolean;
}

export interface TrialStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function awardMedalForTime(elapsedS: number, course: FlightCourseSpec): TrialMedal {
  if (!Number.isFinite(elapsedS) || elapsedS <= 0) return 'none';
  if (elapsedS <= course.goldS) return 'gold';
  if (elapsedS <= course.silverS) return 'silver';
  if (elapsedS <= course.bronzeS) return 'bronze';
  return 'none';
}

export function createTrialRunState(
  courseId: string,
  startedAtS: number | null = null,
): TrialRunState {
  const safeStart =
    typeof startedAtS === 'number' && Number.isFinite(startedAtS) ? cleanZero(startedAtS) : null;
  return {
    courseId,
    active: safeStart !== null,
    finished: false,
    startedAtS: safeStart,
    elapsedS: 0,
    nextGateIndex: 0,
    splitsS: [],
    medal: 'none',
    isNewPb: false,
  };
}

/** Advances split timer and records gate crossings cleanly (without `-0` or NaN drift). */
export function advanceTrialTimer(
  state: TrialRunState,
  nowS: number,
  gatePassed: boolean,
  gateCount: number,
  course: FlightCourseSpec,
  existingPb: CoursePbRecord | undefined,
): {
  readonly next: TrialRunState;
  readonly passedGateIndex: number;
  readonly completedNow: boolean;
} {
  if (!state.active || state.finished || state.startedAtS === null || !Number.isFinite(nowS)) {
    return { next: state, passedGateIndex: -1, completedNow: false };
  }
  const elapsedS = cleanZero(Math.max(0, nowS - state.startedAtS));
  if (!gatePassed || state.nextGateIndex >= gateCount) {
    return {
      next: { ...state, elapsedS },
      passedGateIndex: -1,
      completedNow: false,
    };
  }

  const passedGateIndex = state.nextGateIndex;
  const splitsS = [...state.splitsS, elapsedS];
  const nextGateIndex = passedGateIndex + 1;
  const completedNow = nextGateIndex >= gateCount;

  if (!completedNow) {
    return {
      next: {
        ...state,
        elapsedS,
        nextGateIndex,
        splitsS,
      },
      passedGateIndex,
      completedNow: false,
    };
  }

  const medal = awardMedalForTime(elapsedS, course);
  const isNewPb =
    existingPb === undefined ||
    !Number.isFinite(existingPb.bestTimeS) ||
    elapsedS < existingPb.bestTimeS;

  return {
    next: {
      ...state,
      active: false,
      finished: true,
      elapsedS,
      nextGateIndex,
      splitsS,
      medal,
      isNewPb,
    },
    passedGateIndex,
    completedNow: true,
  };
}

function isMedal(v: unknown): v is TrialMedal {
  return v === 'gold' || v === 'silver' || v === 'bronze' || v === 'none';
}

/**
 * Loads personal-best course records (`globalThis.localStorage` evaluated strictly inside `try/catch`).
 * Rejects non-objects, arrays, and prototype-pollution keys via `Object.hasOwn`.
 */
export function loadTrialRecords(
  storage?: TrialStorageLike | null,
): Record<string, CoursePbRecord> {
  const out: Record<string, CoursePbRecord> = Object.create(null) as Record<string, CoursePbRecord>;
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return out;
    const raw = store.getItem(FLIGHT_TRIALS_STORAGE_KEY);
    if (!raw || raw.length > MAX_FLIGHT_TRIALS_STORAGE_BYTES) return out;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    let count = 0;
    for (const [k, rec] of Object.entries(parsed)) {
      if (count >= 32) break;
      if (
        !k ||
        k === '__proto__' ||
        k === 'constructor' ||
        k === 'prototype' ||
        !Object.hasOwn(parsed, k)
      ) {
        continue;
      }
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      const r = rec as Record<string, unknown>;
      const bestTimeS = Object.hasOwn(r, 'bestTimeS') ? r.bestTimeS : undefined;
      if (typeof bestTimeS !== 'number' || !Number.isFinite(bestTimeS) || bestTimeS <= 0) continue;
      const rawMedal = Object.hasOwn(r, 'medal') ? r.medal : undefined;
      const medal = isMedal(rawMedal) ? rawMedal : 'none';
      const maybeSplits = Object.hasOwn(r, 'splitsS') ? r.splitsS : undefined;
      const rawSplits = Array.isArray(maybeSplits) ? maybeSplits : [];
      const splitsS: number[] = [];
      for (const sp of rawSplits) {
        if (typeof sp === 'number' && Number.isFinite(sp) && sp >= 0 && splitsS.length < 32) {
          splitsS.push(cleanZero(sp));
        }
      }
      out[k] = {
        courseId: k,
        bestTimeS: cleanZero(bestTimeS),
        medal,
        splitsS,
      };
      count++;
    }
    return out;
  } catch {
    return out;
  }
}

/** Persists personal-best records (`globalThis.localStorage` evaluated strictly inside `try/catch`). */
export function saveTrialRecords(
  records: Readonly<Record<string, CoursePbRecord>>,
  storage?: TrialStorageLike | null,
): boolean {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    const clean: Record<string, CoursePbRecord> = Object.create(null) as Record<
      string,
      CoursePbRecord
    >;
    let count = 0;
    for (const [k, rec] of Object.entries(records)) {
      if (count >= 32) break;
      if (
        !k ||
        k === '__proto__' ||
        k === 'constructor' ||
        k === 'prototype' ||
        !Object.hasOwn(records, k) ||
        !rec ||
        !Number.isFinite(rec.bestTimeS)
      ) {
        continue;
      }
      const splitsS = Array.isArray(rec.splitsS)
        ? rec.splitsS
            .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0)
            .slice(0, 32)
            .map((s) => cleanZero(s))
        : [];
      clean[k] = {
        courseId: k,
        bestTimeS: cleanZero(rec.bestTimeS),
        medal: isMedal(rec.medal) ? rec.medal : 'none',
        splitsS,
      };
      count++;
    }
    store.setItem(FLIGHT_TRIALS_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}
