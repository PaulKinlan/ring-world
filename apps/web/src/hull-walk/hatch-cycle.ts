// The airlock cycle between the undercroft and the hull (task web-hull-walk, design 60):
// seal the inner door, pump the air out, open the outer door (and the reverse coming back).
import type { HullWalkComfortSettings } from './types.ts';

export const HATCH_CYCLE_DURATION_S = { standard: 3.0, reduced: 0.9 } as const;

export type HatchCyclePhase = 'idle' | 'cycling-out' | 'outside' | 'cycling-in';
export type HatchCycleStageName =
  | 'closed'
  | 'seal'
  | 'depressurise'
  | 'repressurise'
  | 'open'
  | 'outside';

export interface HatchCycleState {
  phase: HatchCyclePhase;
  startedS: number;
  durationS: number;
}

export type HatchCycleTransition = 'entered-hull' | 'returned-inside';

export function createHatchCycle(): HatchCycleState {
  return { phase: 'idle', startedS: 0, durationS: HATCH_CYCLE_DURATION_S.standard };
}

function durationFor(comfort: HullWalkComfortSettings): number {
  return comfort.reducedMotion ? HATCH_CYCLE_DURATION_S.reduced : HATCH_CYCLE_DURATION_S.standard;
}

/** Starts cycling out from the undercroft. False unless idle inside. */
export function beginHatchCycleOut(
  state: HatchCycleState,
  nowS: number,
  comfort: HullWalkComfortSettings,
): boolean {
  if (state.phase !== 'idle' || !Number.isFinite(nowS)) return false;
  state.phase = 'cycling-out';
  state.startedS = nowS;
  state.durationS = durationFor(comfort);
  return true;
}

/** Starts cycling back in from the hull. False unless outside. */
export function beginHatchCycleIn(
  state: HatchCycleState,
  nowS: number,
  comfort: HullWalkComfortSettings,
): boolean {
  if (state.phase !== 'outside' || !Number.isFinite(nowS)) return false;
  state.phase = 'cycling-in';
  state.startedS = nowS;
  state.durationS = durationFor(comfort);
  return true;
}

/** Abandons any cycle in progress (ring change, teardown). */
export function resetHatchCycle(state: HatchCycleState): void {
  state.phase = 'idle';
  state.startedS = 0;
}

function progressOf(state: HatchCycleState, nowS: number): number {
  if (!Number.isFinite(nowS) || state.durationS <= 0) return 1;
  return Math.max(0, Math.min(1, (nowS - state.startedS) / state.durationS));
}

/** The visible stage of the cycle at `nowS`, with 0..1 progress through the whole cycle. */
export function hatchCycleStage(
  state: HatchCycleState,
  nowS: number,
): { phase: HatchCyclePhase; stage: HatchCycleStageName; progress: number } {
  if (state.phase === 'idle') return { phase: 'idle', stage: 'closed', progress: 0 };
  if (state.phase === 'outside') return { phase: 'outside', stage: 'outside', progress: 1 };
  const p = progressOf(state, nowS);
  let stage: HatchCycleStageName;
  if (p < 0.25) stage = 'seal';
  else if (p < 0.75) stage = state.phase === 'cycling-out' ? 'depressurise' : 'repressurise';
  else stage = 'open';
  return { phase: state.phase, stage, progress: p };
}

/** Advances the cycle; returns a transition on the tick it completes. */
export function stepHatchCycle(state: HatchCycleState, nowS: number): HatchCycleTransition | null {
  if (state.phase !== 'cycling-out' && state.phase !== 'cycling-in') return null;
  if (progressOf(state, nowS) < 1) return null;
  if (state.phase === 'cycling-out') {
    state.phase = 'outside';
    return 'entered-hull';
  }
  state.phase = 'idle';
  return 'returned-inside';
}
