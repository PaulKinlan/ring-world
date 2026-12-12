// A scripted hull-walk source for tests, the walk-through in the log, and the preview before the
// sim worker wiring lands. It follows the same tether rules as `@arcward/sim` (#4952): drift until
// the comfort-dependent distance or time limit, then reel back to the hatch.
import { HULL_FALL_LIMITS, hullFallLimits } from './comfort.ts';
import type {
  HullReleaseReasonLike,
  HullWalkComfortSettings,
  HullWalkEventLike,
  HullWalkSource,
  HullWalkViewState,
} from './types.ts';

/** Outward drift speed of the scripted body after letting go, m/s (spin flings you off). */
const SCRIPTED_DRIFT_SPEED_MPS = 9;

export interface ScriptedHullWalkSource extends HullWalkSource {
  /** Moves scripted time forward. */
  advance(dtS: number): void;
  /** Lets go of the hull, as the sim does when the boots release. */
  release(reason: HullReleaseReasonLike): boolean;
  /** Stand at (or away from) the hatch. */
  setAtHatch(atHatch: boolean): void;
  comfort(): HullWalkComfortSettings;
}

export function createScriptedHullWalkSource(hatchId = 'hh:0:0'): ScriptedHullWalkSource {
  const listeners = new Set<(e: HullWalkEventLike) => void>();
  let comfort: HullWalkComfortSettings = {
    reducedMotion: false,
    showFloorGrid: false,
    fixedHorizon: false,
  };
  let outside = false;
  let phase: HullWalkViewState['phase'] = 'walking';
  let timeS = 0;
  let driftElapsedS = 0;
  let driftDistanceM = 0;
  let maxDrift = 0;
  let tetherElapsedS = 0;
  let atHatch = true;
  let reason: HullReleaseReasonLike | null = null;

  const emit = (e: HullWalkEventLike): void => {
    for (const fn of listeners) fn(e);
  };

  const engage = (): void => {
    phase = 'tether-returning';
    tetherElapsedS = 0;
    emit({
      type: 'tetherReturn',
      stage: 'engaged',
      hatchId,
      timeS,
      maxDriftDistanceM: maxDrift,
      driftDurationS: driftElapsedS,
      reducedMotion: comfort.reducedMotion,
    });
  };

  return {
    read() {
      if (!outside) return null;
      const limits = hullFallLimits(comfort);
      return {
        active: true,
        phase,
        driftElapsedS,
        driftDistanceM,
        radialSeparationM: driftDistanceM,
        tetherProgress:
          phase === 'tether-returning' ? Math.min(1, tetherElapsedS / limits.returnDurationS) : 0,
        lastReleaseReason: reason,
        canExitAtHatch: phase === 'walking' && atHatch,
        outwardGravityG: 1,
        holdLoad: phase === 'walking' ? 0.45 : 1,
        lastHatchId: hatchId,
        surfaceMaterial: 'plate',
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    enter() {
      if (outside) return false;
      outside = true;
      phase = 'walking';
      atHatch = true;
      reason = null;
      return true;
    },
    exit() {
      if (!outside || phase !== 'walking' || !atHatch) return false;
      outside = false;
      return true;
    },
    recall() {
      if (!outside || phase !== 'drifting') return false;
      engage();
      return true;
    },
    setComfort(next) {
      comfort = next;
    },
    comfort() {
      return comfort;
    },
    setAtHatch(v) {
      atHatch = v;
    },
    release(r) {
      if (!outside || phase !== 'walking') return false;
      phase = 'drifting';
      reason = r;
      driftElapsedS = 0;
      driftDistanceM = 0;
      maxDrift = 0;
      emit({ type: 'released', reason: r, hatchId, timeS });
      return true;
    },
    advance(dtS) {
      if (!Number.isFinite(dtS) || dtS <= 0) return;
      timeS += dtS;
      if (!outside) return;
      const limits = hullFallLimits(comfort);
      if (phase === 'drifting') {
        driftElapsedS += dtS;
        driftDistanceM = Math.min(
          HULL_FALL_LIMITS.standard.maxDriftDistanceM * 2,
          driftElapsedS * SCRIPTED_DRIFT_SPEED_MPS,
        );
        maxDrift = Math.max(maxDrift, driftDistanceM);
        if (
          driftDistanceM >= limits.maxDriftDistanceM ||
          driftElapsedS >= limits.maxDriftDurationS
        ) {
          engage();
        }
      } else if (phase === 'tether-returning') {
        tetherElapsedS += dtS;
        if (tetherElapsedS >= limits.returnDurationS) {
          phase = 'walking';
          atHatch = true;
          driftDistanceM = 0;
          emit({
            type: 'tetherReturn',
            stage: 'arrived',
            hatchId,
            timeS,
            maxDriftDistanceM: maxDrift,
            driftDurationS: driftElapsedS,
            reducedMotion: comfort.reducedMotion,
          });
        }
      }
    },
  };
}
