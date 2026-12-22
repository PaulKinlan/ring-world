// Pure deterministic state machine, spectacle timing, and nearby landmark vista framing for
// `?flags=first-light` (docs/design/31-onboarding.md, Lens 1 #2). Zero DOM dependencies.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpectacles, type SpectacleDescriptor, timeForDayFraction } from '@arcward/light';
import {
  type FirstLightTarget,
  isFiniteRingPos as isFinitePos,
  safeFirstLightDeltaS as safeDeltaS,
  wrapFirstLightAbsS,
} from './targets.ts';

export {
  FIRST_LIGHT_ARCH_PITCH_RAD,
  FIRST_LIGHT_OPTION_B_SEAM_MARGIN,
  FIRST_LIGHT_SEARCH_RADIUS_M,
  type FirstLightTarget,
  type FirstLightTargetKind,
  type FirstLightTargetSource,
  isFirstLightPosInOptionBWindow,
  pickFirstLightTarget,
  resolveFirstLightOptionBPairs,
  wrapFirstLightAbsS,
} from './targets.ts';

/** Default lead seconds before optical contact so dawn/eclipse sweeps in during the first 30 s. */
export const FIRST_LIGHT_SPECTACLE_LEAD_S = 24;

/** Maximum sanitized label length for arrival/survey/discovery text rendered in the 1-line pill. */
export const MAX_FIRST_LIGHT_LABEL_LEN = 120;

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

function isMonumentTarget(target: FirstLightTarget | null | undefined): boolean {
  if (!target) return false;
  return (
    target.source === 'hero-landmark' ||
    target.source === 'model-site' ||
    target.kind === 'monolith' ||
    target.kind === 'portal' ||
    target.kind === 'spire' ||
    target.kind === 'ruin' ||
    target.kind === 'station'
  );
}

/**
 * Formats the single-line, non-blocking reactive prompt text for the active step. The coming dawn
 * or eclipse is named only until it arrives, so pass the time now.
 */
export function formatFirstLightPrompt(state: FirstLightState, nowMs = state.startedAtMs): string {
  switch (state.step) {
    case 'look_up': {
      const lead =
        nowMs - state.startedAtMs < state.spectacleLeadS * 1000
          ? ` — ${state.spectacleLabel} is near`
          : '';
      if (isMonumentTarget(state.target)) {
        return `Look up at the arch · Approach the ${state.target?.label ?? 'monolith'} ahead${lead}`;
      }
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
