// Pure Compute Pressure decision logic for web-pressure-governor (#4903, design 45):
//   - critical sustained >= 3 s  -> -2 (step down two levels)
//   - serious  sustained >= 10 s -> -1 (step down one level)
//   - nominal / fair sustained >= 60 s -> +1 (eligible to step up one level, subject to frame headroom)
//   - otherwise -> 0 (hold current quality)
import { type PressureSample, type PressureState, pressureLevel } from '../pressure/watch.ts';

export const SERIOUS_HOLD_MS = 10_000;
export const CRITICAL_HOLD_MS = 3_000;
export const CALM_HOLD_MS = 60_000;

export type PressureAdvice = -2 | -1 | 0 | 1;

export type PressureHistorySample = Pick<PressureSample, 'state' | 'at'>;

interface IndexedSample {
  readonly state: PressureState;
  readonly at: number;
  readonly idx: number;
}

function isCalmState(state: PressureState): boolean {
  return state === 'nominal' || state === 'fair';
}

function isHeavyState(state: PressureState): boolean {
  return state === 'serious' || state === 'critical';
}

/**
 * Evaluates a history of `PressureSample` readings up to `now` (ms) and advises whether
 * automatic quality should step down (`-1` or `-2`), recover (`+1`), or hold (`0`).
 */
export function pressureAdvice(
  history: readonly PressureHistorySample[],
  now: number,
): PressureAdvice {
  if (!Array.isArray(history) || typeof now !== 'number' || !Number.isFinite(now)) {
    return 0;
  }

  const valid: IndexedSample[] = [];
  for (let i = 0; i < history.length; i++) {
    const raw = history[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const stateVal = Object.hasOwn(raw, 'state') ? (raw as { state: unknown }).state : undefined;
    const atVal = Object.hasOwn(raw, 'at') ? (raw as { at: unknown }).at : undefined;
    if (typeof stateVal !== 'string' || pressureLevel(stateVal) === undefined) continue;
    if (typeof atVal !== 'number' || !Number.isFinite(atVal) || atVal > now) continue;
    valid.push({ state: stateVal as PressureState, at: atVal, idx: i });
  }

  if (valid.length === 0) return 0;

  valid.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.idx - b.idx));

  const last = valid[valid.length - 1];
  if (!last) return 0;

  if (last.state === 'critical') {
    let criticalStart = last.at;
    for (let i = valid.length - 2; i >= 0; i--) {
      const entry = valid[i];
      if (entry?.state !== 'critical') break;
      criticalStart = entry.at;
    }
    if (now - criticalStart >= CRITICAL_HOLD_MS) return -2;

    let heavyStart = last.at;
    for (let i = valid.length - 2; i >= 0; i--) {
      const entry = valid[i];
      if (!entry || !isHeavyState(entry.state)) break;
      heavyStart = entry.at;
    }
    if (now - heavyStart >= SERIOUS_HOLD_MS) return -1;
    return 0;
  }

  if (last.state === 'serious') {
    let heavyStart = last.at;
    for (let i = valid.length - 2; i >= 0; i--) {
      const entry = valid[i];
      if (!entry || !isHeavyState(entry.state)) break;
      heavyStart = entry.at;
    }
    return now - heavyStart >= SERIOUS_HOLD_MS ? -1 : 0;
  }

  if (isCalmState(last.state)) {
    let calmStart = last.at;
    for (let i = valid.length - 2; i >= 0; i--) {
      const entry = valid[i];
      if (!entry || !isCalmState(entry.state)) break;
      calmStart = entry.at;
    }
    return now - calmStart >= CALM_HOLD_MS ? 1 : 0;
  }

  return 0;
}
