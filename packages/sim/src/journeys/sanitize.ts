// Reading stored journeys back (#4947). A snapshot comes from the browser's storage or a world
// file, so nothing in it is trusted: every field is checked and only known fields are copied.
import { FEATURE_KIND_IDS, type FeatureKind, type RingKey, type RingPos } from '@arcward/core';
import type { Journey, JourneyStage, JourneyStageKind } from '@arcward/worldgen';
import type { JourneyRecord } from './types.ts';

const MAX_ID_LENGTH = 96;
const MAX_NAME_LENGTH = 64;
const MAX_STAGES = 8;
const MAX_COORD_M = 1e15;
const MAX_TIME_S = 1e12;
const STAGE_KINDS: readonly JourneyStageKind[] = [
  'wintering',
  'crossing',
  'pass',
  'gathering',
  'summer-grounds',
  'winter-refuge',
];

export function isFinitePos(pos: unknown): pos is RingPos {
  if (pos == null || typeof pos !== 'object') return false;
  const p = pos as RingPos;
  return (
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h) &&
    Math.abs(p.ts0) <= MAX_COORD_M &&
    Math.abs(p.s) <= MAX_COORD_M &&
    Math.abs(p.u) <= MAX_COORD_M &&
    Math.abs(p.h) <= MAX_COORD_M
  );
}

/** Ring time: finite, and not absurd. May be negative on a free clock. */
export function isValidTime(t: unknown): t is number {
  return typeof t === 'number' && Number.isFinite(t) && Math.abs(t) <= MAX_TIME_S;
}

function isText(v: unknown, max: number): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) return false;
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function sanitizeStage(raw: unknown, index: number): JourneyStage | null {
  if (raw == null || typeof raw !== 'object') return null;
  const s = raw as JourneyStage;
  if (s.index !== index || !STAGE_KINDS.includes(s.kind) || !isFinitePos(s.pos)) return null;
  if (!isValidTime(s.startS) || !isValidTime(s.endS) || !(s.endS > s.startS)) return null;
  if (!isText(s.province, MAX_NAME_LENGTH)) return null;
  const stage: {
    -readonly [K in keyof JourneyStage]: JourneyStage[K];
  } = {
    index,
    kind: s.kind,
    pos: { ts0: s.pos.ts0, s: s.pos.s, u: s.pos.u, h: s.pos.h },
    startS: s.startS,
    endS: s.endS,
    province: s.province,
    crossesWater: s.crossesWater === true,
  };
  const f = s.feature;
  if (
    f != null &&
    typeof f === 'object' &&
    Number.isSafeInteger(f.i) &&
    Number.isSafeInteger(f.j) &&
    Number.isSafeInteger(f.id) &&
    typeof s.featureKind === 'string' &&
    Object.hasOwn(FEATURE_KIND_IDS, s.featureKind) &&
    Number.isFinite(s.nameSeed)
  ) {
    // `+ 0` turns a stored -0 into 0, so a snapshot equals its own JSON round trip.
    stage.feature = { i: f.i + 0, j: f.j + 0, id: f.id + 0 };
    stage.featureKind = s.featureKind as FeatureKind;
    stage.nameSeed = s.nameSeed as number;
  }
  return stage;
}

/**
 * A checked copy of a journey for this ring, or null. Use it on anything that did not come
 * straight from `migrationJourneys`.
 */
export function sanitizeJourney(
  raw: unknown,
  ringKey: RingKey,
  circumferenceM: number,
): Journey | null {
  if (raw == null || typeof raw !== 'object') return null;
  const j = raw as Journey;
  if (j.v !== 1 || !isText(j.id, MAX_ID_LENGTH) || !isText(j.speciesId, MAX_NAME_LENGTH)) {
    return null;
  }
  if (j.ringKey !== ringKey || j.circumferenceM !== circumferenceM) return null;
  if (!Number.isSafeInteger(j.year) || !Number.isSafeInteger(j.lineageIndex)) return null;
  if (!isValidTime(j.startS) || !isValidTime(j.endS) || !(j.endS > j.startS)) return null;
  if (!(j.periodS > 0) || !Number.isFinite(j.periodS)) return null;
  if (!(j.withinM > 0) || !Number.isFinite(j.withinM) || j.withinM > 100_000) return null;
  if (!Array.isArray(j.stages) || j.stages.length === 0 || j.stages.length > MAX_STAGES) {
    return null;
  }
  const stages: JourneyStage[] = [];
  let prevEnd = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < j.stages.length; i++) {
    const stage = sanitizeStage(j.stages[i], i);
    if (!stage || stage.startS < prevEnd) return null;
    prevEnd = stage.endS;
    stages.push(stage);
  }
  return {
    v: 1,
    id: j.id,
    ringKey,
    year: j.year,
    speciesId: j.speciesId,
    lineageIndex: j.lineageIndex,
    startS: j.startS,
    endS: j.endS,
    periodS: j.periodS,
    circumferenceM,
    withinM: j.withinM,
    stages,
  };
}

/** A checked copy of a list of witness times for `stageCount` stages, or null. */
export function sanitizeWitnessed(raw: unknown, stageCount: number): (number | null)[] | null {
  if (!Array.isArray(raw) || raw.length !== stageCount) return null;
  const out: (number | null)[] = [];
  for (const w of raw) {
    if (w === null) out.push(null);
    else if (isValidTime(w)) out.push(w);
    else return null;
  }
  return out;
}

export function sanitizeRecord(raw: unknown): JourneyRecord | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as JourneyRecord;
  if (!isText(r.journeyId, MAX_ID_LENGTH) || !isText(r.speciesId, MAX_NAME_LENGTH)) return null;
  if (!Number.isSafeInteger(r.year)) return null;
  if (!Number.isSafeInteger(r.stageCount) || r.stageCount < 1 || r.stageCount > MAX_STAGES) {
    return null;
  }
  const witnessedS = sanitizeWitnessed(r.witnessedS, r.stageCount);
  if (!witnessedS) return null;
  return {
    journeyId: r.journeyId,
    speciesId: r.speciesId,
    year: r.year,
    stageCount: r.stageCount,
    witnessedS,
    completed: witnessedS.every((w) => w !== null),
  };
}
