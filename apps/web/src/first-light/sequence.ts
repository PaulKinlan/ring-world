// Pure deterministic state machine, spectacle timing, and nearby landmark vista framing for
// `?flags=first-light` (docs/design/31-onboarding.md, Lens 1 #2). Zero DOM dependencies.
import {
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { ringSpectacles, type SpectacleDescriptor, timeForDayFraction } from '@arcward/light';
import { featuresNear, type RingContext } from '@arcward/worldgen';

/** Default lead seconds before optical contact so dawn/eclipse sweeps in during the first 30 s. */
export const FIRST_LIGHT_SPECTACLE_LEAD_S = 24;

/** Default search radius (metres) for a nearby visible landmark on arrival. */
export const FIRST_LIGHT_SEARCH_RADIUS_M = 1_800;

/** Conservative seam margin (fraction of one Option B pair) around glass window bays. */
export const FIRST_LIGHT_OPTION_B_SEAM_MARGIN = 0.04;

/** Maximum sanitized label length for arrival/survey/discovery text rendered in the 1-line pill. */
export const MAX_FIRST_LIGHT_LABEL_LEN = 120;

/** Minimum horizontal separation (metres) so the beacon target is distinct from spawn. */
const MIN_TARGET_DIST_M = 45;

/** Gentle upward pitch framing both the horizon ridge and the rising ring arch (radians). */
export const FIRST_LIGHT_ARCH_PITCH_RAD = (12 * Math.PI) / 180;

/** Upward gaze pitch threshold that counts as looking up at the ring arch (~16 deg). */
const LOOK_UP_PITCH_RAD = 0.28;

/** Combined yaw turn + mild upward gaze threshold that also satisfies "look up". */
const LOOK_TURN_RAD = 0.35;
const LOOK_MILD_PITCH_RAD = 0.14;

/** Horizontal distance travelled (metres) that satisfies the stride/fly step. */
const STRIDE_COMPLETE_M = 35;
const FLY_COMPLETE_M = 25;

/** Free-roam distance (metres) that completes the final step if no landmark discovery fires. */
const FREE_EXPLORE_COMPLETE_M = 180;

export type FirstLightStep = 'look_up' | 'survey' | 'move_toward' | 'discover' | 'complete';

export const FIRST_LIGHT_STEPS: readonly Exclude<FirstLightStep, 'complete'>[] = [
  'look_up',
  'survey',
  'move_toward',
  'discover',
];

export interface FirstLightSpectacleChoice {
  readonly spectacle: SpectacleDescriptor;
  readonly timeS: number;
}

export interface FirstLightTarget {
  readonly kind: FeatureKind;
  readonly label: string;
  readonly pos: RingPos;
  readonly distanceM: number;
  readonly sizeM: number;
  readonly score: number;
  readonly yawRad: number;
  readonly pitchRad: number;
}

export interface FirstLightState {
  readonly step: FirstLightStep;
  readonly dismissed: boolean;
  readonly spectacleLabel: string;
  readonly spectacleLeadS: number;
  readonly target: FirstLightTarget | null;
  readonly originPos: RingPos | null;
  readonly initialYawRad: number | null;
  readonly travelledM: number;
  readonly lastSurveyNote: string | null;
  readonly discoveredName: string | null;
  readonly startedAtMs: number;
  readonly completedSteps: readonly Exclude<FirstLightStep, 'complete'>[];
}

export interface FirstLightViewSample {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
}

export interface FirstLightSurveySample {
  readonly kind?: string;
  readonly distanceM?: number;
  readonly featureName?: string;
}

export interface FirstLightTransition {
  readonly state: FirstLightState;
  readonly changed: boolean;
  readonly newlyCompleted: readonly Exclude<FirstLightStep, 'complete'>[];
}

const FEATURE_KIND_LABEL: Readonly<Record<FeatureKind, string>> = {
  peak: 'highland peak',
  ridge: 'scenic ridge',
  canyon: 'canyon rim',
  basin: 'valley basin',
  vista: 'overlook vista',
  shore: 'bright shoreline',
  waterfall: 'waterfall',
};

const LANDMARK_PRIORITY: Readonly<Record<FeatureKind, number>> = {
  vista: 0.14,
  peak: 0.12,
  ridge: 0.1,
  waterfall: 0.12,
  canyon: 0.08,
  shore: 0.05,
  basin: 0.04,
};

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveFirstLightOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapFirstLightAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies inside an O'Neill Option B glass window strip or seam margin. */
export function isFirstLightPosInOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = FIRST_LIGHT_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveFirstLightOptionBPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapFirstLightAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

function safeDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall through to overflow-safe modular delta.
  }
  if (!Number.isFinite(circ) || circ <= 0) return Number.NaN;
  const sa = wrapFirstLightAbsS(a, circ);
  const sb = wrapFirstLightAbsS(b, circ);
  let d = floorMod(sb - sa, circ);
  if (d > circ * 0.5) d -= circ;
  return d;
}

function sanitizeFirstLightLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < raw.length && out.length < MAX_FIRST_LIGHT_LABEL_LEN; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    const ch = raw[i] ?? '';
    if (ch === ' ') {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  return out.trim();
}

function wrapAngleDelta(a: number, b: number): number {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters >= 1_000_000_000) return `${(meters / 1_000_000_000).toFixed(1)}M km`;
  if (meters >= 10_000) return `${Math.round(meters / 1_000).toLocaleString('en-US')} km`;
  if (meters >= 1_000) return `${(meters / 1_000).toFixed(1)} km`;
  return `${Math.max(1, Math.round(meters))} m`;
}

/**
 * Selects the most dramatic first-30s lighting transition for `spec` via `ringSpectacles(spec)`:
 * shadow-square `eclipse` on squares rings (edge sweeping across terrain), or `dawn` on orbital
 * and artificial rings so the sky does something unmistakable within seconds of arrival.
 */
export function pickFirstLightSpectacle(
  spec: RingSpec,
  pos: RingPos,
  leadS = FIRST_LIGHT_SPECTACLE_LEAD_S,
): FirstLightSpectacleChoice | null {
  if (!spec || !isFinitePos(pos)) return null;
  const safeLead = Number.isFinite(leadS) && leadS >= 0 ? leadS : FIRST_LIGHT_SPECTACLE_LEAD_S;
  let spectacles: readonly SpectacleDescriptor[];
  try {
    spectacles = ringSpectacles(spec, safeLead);
  } catch {
    return null;
  }
  if (spectacles.length === 0) return null;

  const preferredKind = spec.light?.kind === 'squares' ? 'eclipse' : 'dawn';
  const chosen =
    spectacles.find((s) => s.kind === preferredKind) ??
    spectacles.find((s) => s.kind === 'dawn') ??
    spectacles[0];
  if (!chosen) return null;

  const sAbs = wrapFirstLightAbsS(pos, spec.circumferenceM);
  const rawTimeS = timeForDayFraction(spec, Number.isFinite(sAbs) ? sAbs : 0, chosen.dayFraction);
  const timeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
  return { spectacle: chosen, timeS };
}

/**
 * Finds the best nearby notable landmark within `radiusM` of `pos` and computes a wrap-safe
 * arrival look bearing framing both the landmark and the rising ring arch.
 */
export function pickFirstLightTarget(
  spec: RingSpec,
  ctx: RingContext | null,
  pos: RingPos,
  radiusM = FIRST_LIGHT_SEARCH_RADIUS_M,
): FirstLightTarget | null {
  if (!spec || !ctx || !isFinitePos(pos)) return null;
  const circ = spec.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return null;
  const safeRadius = Number.isFinite(radiusM) && radiusM > MIN_TARGET_DIST_M ? radiusM : 1_800;

  let nearby: Feature[];
  try {
    nearby = featuresNear(ctx, pos, safeRadius);
  } catch {
    return null;
  }

  let best: FirstLightTarget | null = null;
  let bestRank = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < nearby.length; i++) {
    const f = nearby[i];
    if (!f || !isFinitePos(f.pos)) continue;
    // Never frame a First Light landmark sitting over an O'Neill Option B glass window bay.
    if (isFirstLightPosInOptionBWindow(spec, f.pos)) continue;
    const ds = safeDeltaS(pos, f.pos, circ);
    const du = f.pos.u - pos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    const dist = Math.hypot(ds, du);
    if (!Number.isFinite(dist) || dist < MIN_TARGET_DIST_M || dist > safeRadius) continue;

    // Prefer reachable, high-notability landmarks in the sweet spot (120 m .. 900 m).
    const sweetSpot = 1 - Math.min(1, Math.abs(dist - 360) / safeRadius);
    const kindBonus = Object.hasOwn(LANDMARK_PRIORITY, f.kind) ? LANDMARK_PRIORITY[f.kind] : 0;
    const score = Number.isFinite(f.score) ? f.score : 0.5;
    const rank = score * 0.7 + sweetSpot * 0.35 + kindBonus;
    if (rank > bestRank) {
      bestRank = rank;
      const yawRad = Math.atan2(du, ds);
      const dh = f.pos.h - pos.h;
      const elevPitch = Math.atan2(dh, dist);
      // Keep an upward arch-framing pitch even if the landmark lies slightly downhill.
      const pitchRad = Math.max(FIRST_LIGHT_ARCH_PITCH_RAD * 0.8, Math.min(0.32, elevPitch + 0.14));
      best = {
        kind: f.kind,
        label: Object.hasOwn(FEATURE_KIND_LABEL, f.kind)
          ? FEATURE_KIND_LABEL[f.kind]
          : 'nearby landmark',
        pos: f.pos,
        distanceM: dist,
        sizeM: Number.isFinite(f.sizeM) && f.sizeM > 0 ? f.sizeM : 55,
        score,
        yawRad: Number.isFinite(yawRad) ? yawRad : 0,
        pitchRad: Number.isFinite(pitchRad) ? pitchRad : FIRST_LIGHT_ARCH_PITCH_RAD,
      };
    }
  }

  return best;
}

/** Creates the initial First Light arrival state. */
export function createFirstLightState(opts: {
  readonly spectacleLabel?: string;
  readonly spectacleLeadS?: number;
  readonly target?: FirstLightTarget | null;
  readonly originPos?: RingPos | null;
  readonly initialYawRad?: number | null;
  readonly startedAtMs?: number;
}): FirstLightState {
  return {
    step: 'look_up',
    dismissed: false,
    spectacleLabel: sanitizeFirstLightLabel(opts.spectacleLabel) || 'First Light',
    spectacleLeadS:
      opts.spectacleLeadS !== undefined &&
      Number.isFinite(opts.spectacleLeadS) &&
      opts.spectacleLeadS >= 0
        ? Math.round(opts.spectacleLeadS)
        : FIRST_LIGHT_SPECTACLE_LEAD_S,
    target: opts.target ?? null,
    originPos: isFinitePos(opts.originPos) ? opts.originPos : null,
    initialYawRad:
      typeof opts.initialYawRad === 'number' && Number.isFinite(opts.initialYawRad)
        ? opts.initialYawRad
        : null,
    travelledM: 0,
    lastSurveyNote: null,
    discoveredName: null,
    startedAtMs:
      typeof opts.startedAtMs === 'number' && Number.isFinite(opts.startedAtMs)
        ? opts.startedAtMs
        : 0,
    completedSteps: [],
  };
}

function withCompletedUpTo(
  state: FirstLightState,
  completedThrough: Exclude<FirstLightStep, 'complete'>,
  patch: Partial<FirstLightState> = {},
): FirstLightTransition {
  const targetIdx = FIRST_LIGHT_STEPS.indexOf(completedThrough);
  const existing = new Set(state.completedSteps);
  const newlyCompleted: Array<Exclude<FirstLightStep, 'complete'>> = [];

  for (let i = 0; i <= targetIdx; i++) {
    const s = FIRST_LIGHT_STEPS[i];
    if (s && !existing.has(s)) {
      existing.add(s);
      newlyCompleted.push(s);
    }
  }

  const nextStep: FirstLightStep = FIRST_LIGHT_STEPS.find((s) => !existing.has(s)) ?? 'complete';
  const nextCompleted = FIRST_LIGHT_STEPS.filter((s) => existing.has(s));
  const changed = newlyCompleted.length > 0 || nextStep !== state.step;

  return {
    state: {
      ...state,
      ...patch,
      step: nextStep,
      completedSteps: nextCompleted,
    },
    changed,
    newlyCompleted,
  };
}

/** Advances the First Light sequence reactively from a live view pose update. */
export function advanceFirstLightOnView(
  state: FirstLightState,
  view: FirstLightViewSample,
  circumferenceM: number,
): FirstLightTransition {
  if (!state || state.dismissed || state.step === 'complete') {
    return { state, changed: false, newlyCompleted: [] };
  }
  if (!view || !isFinitePos(view.pos) || !Array.isArray(view.look)) {
    return { state, changed: false, newlyCompleted: [] };
  }
  const yaw = Number.isFinite(view.look[0]) ? view.look[0] : 0;
  const pitch = Number.isFinite(view.look[1]) ? view.look[1] : 0;

  const originPos = state.originPos ?? view.pos;
  const initialYawRad = state.initialYawRad ?? yaw;
  const circ = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e9;
  const ds = safeDeltaS(originPos, view.pos, circ);
  const du = view.pos.u - originPos.u;
  const travelledM =
    Number.isFinite(ds) && Number.isFinite(du)
      ? Math.max(state.travelledM, Math.hypot(ds, du))
      : state.travelledM;

  const baseState: FirstLightState =
    state.originPos === null || state.initialYawRad === null || travelledM !== state.travelledM
      ? { ...state, originPos, initialYawRad, travelledM }
      : state;

  // Check proximity to the arrival landmark (can satisfy move_toward or discover).
  let distToTarget = Number.POSITIVE_INFINITY;
  if (baseState.target) {
    const tds = safeDeltaS(view.pos, baseState.target.pos, circ);
    const tdu = baseState.target.pos.u - view.pos.u;
    if (Number.isFinite(tds) && Number.isFinite(tdu)) {
      distToTarget = Math.hypot(tds, tdu);
    }
  }

  if (baseState.step === 'discover') {
    const arriveRadius = baseState.target ? Math.max(baseState.target.sizeM, 55) : 55;
    if (distToTarget <= arriveRadius || travelledM >= FREE_EXPLORE_COMPLETE_M) {
      return withCompletedUpTo(baseState, 'discover', {
        discoveredName: baseState.target?.label ?? 'horizon ridge',
      });
    }
    return { state: baseState, changed: false, newlyCompleted: [] };
  }

  if (baseState.step === 'move_toward') {
    const strideThreshold = view.mode === 'fly' ? FLY_COMPLETE_M : STRIDE_COMPLETE_M;
    const arriveRadius = baseState.target ? Math.max(baseState.target.sizeM, 65) : 65;
    if (distToTarget <= arriveRadius) {
      return withCompletedUpTo(baseState, 'discover', {
        discoveredName: baseState.target?.label ?? 'horizon ridge',
      });
    }
    if (travelledM >= strideThreshold) {
      return withCompletedUpTo(baseState, 'move_toward');
    }
    return { state: baseState, changed: false, newlyCompleted: [] };
  }

  if (baseState.step === 'look_up') {
    const turned = wrapAngleDelta(yaw, initialYawRad);
    if (pitch >= LOOK_UP_PITCH_RAD || (turned >= LOOK_TURN_RAD && pitch >= LOOK_MILD_PITCH_RAD)) {
      return withCompletedUpTo(baseState, 'look_up');
    }
  }

  return { state: baseState, changed: false, newlyCompleted: [] };
}

/** Advances the First Light sequence immediately when the player runs a Survey (`E`). */
export function advanceFirstLightOnSurvey(
  state: FirstLightState,
  survey: FirstLightSurveySample | null | undefined,
): FirstLightTransition {
  if (state.dismissed || state.step === 'complete') {
    return { state, changed: false, newlyCompleted: [] };
  }
  const distStr =
    typeof survey?.distanceM === 'number' &&
    Number.isFinite(survey.distanceM) &&
    survey.distanceM > 0
      ? formatDistanceCompact(survey.distanceM)
      : '';
  const safeFeatureName = sanitizeFirstLightLabel(survey?.featureName);
  let note = 'Survey complete';
  if (survey?.kind === 'arch' && distStr) {
    note = `Ring arch · ${distStr} across`;
  } else if (safeFeatureName && distStr) {
    note = `${safeFeatureName} · ${distStr}`;
  } else if (distStr) {
    note = `Surveyed · ${distStr}`;
  }
  return withCompletedUpTo(state, 'survey', { lastSurveyNote: note });
}

/** Completes the First Light sequence immediately when a landmark discovery fires. */
export function advanceFirstLightOnDiscovery(
  state: FirstLightState,
  landmarkName?: string | null,
): FirstLightTransition {
  if (state.dismissed || state.step === 'complete') {
    return { state, changed: false, newlyCompleted: [] };
  }
  const safeName = sanitizeFirstLightLabel(landmarkName);
  const name = safeName.length > 0 ? safeName : (state.target?.label ?? 'new landmark');
  return withCompletedUpTo(state, 'discover', { discoveredName: name });
}

/** Dismisses the First Light guide cleanly without blocking play. */
export function dismissFirstLight(state: FirstLightState): FirstLightState {
  if (state.dismissed) return state;
  return { ...state, dismissed: true };
}

/** Formats the single-line, non-blocking reactive prompt text for the active step. */
export function formatFirstLightPrompt(state: FirstLightState): string {
  switch (state.step) {
    case 'look_up': {
      const lead =
        state.spectacleLeadS > 0 ? ` — ${state.spectacleLabel} in ~${state.spectacleLeadS} s` : '';
      return `Look up at the ring arch overhead${lead}`;
    }
    case 'survey':
      return 'Aim at the arch or horizon and press E to survey';
    case 'move_toward': {
      const prefix = state.lastSurveyNote ? `${state.lastSurveyNote} · ` : '';
      if (state.target) {
        return `${prefix}Move or press F to fly toward the ${state.target.label} (${formatDistanceCompact(state.target.distanceM)})`;
      }
      return `${prefix}Stride (Shift) or press F to fly out across the ring`;
    }
    case 'discover': {
      if (state.target) {
        return `Reach the ${state.target.label} (${formatDistanceCompact(state.target.distanceM)}) to discover it`;
      }
      return 'Explore the horizon to log your first discovery';
    }
    case 'complete': {
      const found = state.discoveredName ? ` (${state.discoveredName})` : '';
      return `First Light complete${found} — the ring is yours to explore`;
    }
  }
}
