// The first-lap model (task web-first-lap, #4929, design 53): one `LapTracker` for the ring the
// player is on, what the page knows about how they are travelling, the cairns in reach, and
// private persistence. No DOM in here; `ui.ts` draws `FirstLapState`, `boot.ts` feeds it.
import type { RingPos, RingSpec } from '@arcward/core';
import { deltaPosS } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  estimateLapTimes,
  type LapMode,
  type LapProgress,
  type LapRecord,
  type LapTimeEstimate,
  LapTracker,
  lapModeFor,
} from '@arcward/sim';

export const FIRST_LAP_STORAGE_PREFIX = 'arcward.first-lap.v1:';
/** A stored snapshot larger than this is ignored without parsing. */
export const FIRST_LAP_MAX_STORED_BYTES = 64 * 1024;
/** "Start a lap here" uses an existing cairn within this distance, metres. */
export const LAP_CAIRN_REACH_M = 12;
/** A step faster than this with no craft or fly camera is fast travel, m/s. */
export const LAP_TELEPORT_SPEED_MPS = 400;
/** Progress is written to storage at most this often while walking, ms. */
export const LAP_SAVE_INTERVAL_MS = 5_000;

export interface LapCairnCandidate {
  readonly id: string;
  readonly pos: RingPos;
}

export type FirstLapState =
  | { readonly phase: 'unavailable'; readonly reason: 'no-ring' | 'too-large' }
  | {
      readonly phase: 'idle';
      readonly estimate: LapTimeEstimate;
      /** An existing cairn within reach, or `null`: the lap then starts from a new lap cairn. */
      readonly nearCairnId: string | null;
      readonly lapsDone: number;
    }
  | {
      readonly phase: 'active';
      readonly progress: LapProgress;
      readonly lapLengthM: number;
      readonly cairnId: string;
      readonly cairnPos: RingPos;
    }
  | { readonly phase: 'complete'; readonly lap: LapRecord; readonly ringName: string };

export type StartFirstLapResult =
  | { readonly ok: true; readonly cairnId: string; readonly placedNew: boolean }
  | { readonly ok: false; readonly reason: 'unavailable' | 'lap-active' | 'no-position' };

export interface FirstLapModelOptions {
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  readonly now?: () => number;
  readonly onChange?: (state: FirstLapState) => void;
  readonly onComplete?: (lap: LapRecord) => void;
}

export interface FirstLapModel {
  readonly state: FirstLapState;
  /** Active (or just-completed) lap cairn for arch rendering, or `null` when idle/abandoned. */
  readonly lapCairn: LapCairnCandidate | null;
  setRing(spec: RingSpec | undefined): void;
  /** Feed every sim view message. */
  onView(pos: RingPos, simTimeS: number, viewMode: 'walk' | 'fly'): void;
  setCraft(tier: string | null, mounted: boolean): void;
  setGliding(gliding: boolean): void;
  /** Cairns the cairn system currently shows (may be empty or never called). */
  setCairns(cairns: readonly LapCairnCandidate[]): void;
  /** One lap at a time. Starts from the cairn in reach, or a new lap cairn where the player stands. */
  start(): StartFirstLapResult;
  /** One press; the cairn stays where it is. */
  abandon(): boolean;
  /** Closes the completion card. */
  dismiss(): void;
  flush(): void;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function createFirstLapModel(opts: FirstLapModelOptions = {}): FirstLapModel {
  const storage = opts.storage ?? null;
  const now = opts.now ?? (() => Date.now());

  let spec: RingSpec | undefined;
  let key = '';
  let tracker: LapTracker | null = null;
  let estimate: LapTimeEstimate | null = null;
  let lastPos: RingPos | null = null;
  let lastSimTimeS = 0;
  let craftTier: string | null = null;
  let craftMounted = false;
  let gliding = false;
  let cairns: readonly LapCairnCandidate[] = [];
  let currentLapCairn: LapCairnCandidate | null = null;
  let completed: LapRecord | null = null;
  let lastSaveMs = Number.NEGATIVE_INFINITY;
  let lapCairnSeq = 0;

  const nearCairn = (): LapCairnCandidate | null => {
    if (!spec || !lastPos) return null;
    let best: LapCairnCandidate | null = null;
    let bestD = LAP_CAIRN_REACH_M;
    for (const c of cairns) {
      if (!isFinitePos(c.pos)) continue;
      const d = Math.hypot(deltaPosS(lastPos, c.pos, spec.circumferenceM), c.pos.u - lastPos.u);
      if (d <= bestD) {
        best = c;
        bestD = d;
      }
    }
    return best;
  };

  const compute = (): FirstLapState => {
    if (!spec || !tracker || !estimate) return { phase: 'unavailable', reason: 'no-ring' };
    if (completed) return { phase: 'complete', lap: completed, ringName: spec.name };
    const progress = tracker.lapProgress();
    if (progress) {
      return {
        phase: 'active',
        progress,
        lapLengthM: tracker.circumferenceM,
        cairnId: currentLapCairn?.id ?? '',
        cairnPos: currentLapCairn ? { ...currentLapCairn.pos } : { ts0: 0, s: 0, u: 0, h: 0 },
      };
    }
    if (estimate.offer === null) return { phase: 'unavailable', reason: 'too-large' };
    return {
      phase: 'idle',
      estimate,
      nearCairnId: nearCairn()?.id ?? null,
      lapsDone: tracker.laps.length,
    };
  };

  let state: FirstLapState = compute();
  const publish = (): void => {
    state = compute();
    try {
      opts.onChange?.(state);
    } catch {
      // A drawing error must not stop lap tracking.
    }
  };

  const save = (): void => {
    if (!storage || !tracker || !key) return;
    lastSaveMs = now();
    try {
      storage.setItem(FIRST_LAP_STORAGE_PREFIX + key, JSON.stringify(tracker.exportSnapshot()));
    } catch {
      // Private mode or a full quota: the lap still works for this visit.
    }
  };

  const load = (): void => {
    if (!storage || !tracker || !key) return;
    try {
      const raw = storage.getItem(FIRST_LAP_STORAGE_PREFIX + key);
      if (typeof raw !== 'string' || raw.length > FIRST_LAP_MAX_STORED_BYTES) return;
      if (tracker.importSnapshot(JSON.parse(raw))) {
        const activeSnap = tracker.exportSnapshot().active;
        currentLapCairn = activeSnap
          ? { id: activeSnap.cairnId, pos: { ...activeSnap.cairnPos } }
          : null;
      }
    } catch {
      // Damaged or unreadable: start clean.
    }
  };

  return {
    get state() {
      return state;
    },
    get lapCairn() {
      return currentLapCairn;
    },
    setRing(next) {
      if (tracker?.active) save();
      spec = next;
      tracker = null;
      estimate = null;
      completed = null;
      currentLapCairn = null;
      lastPos = null;
      cairns = [];
      key = '';
      const C = next?.circumferenceM;
      if (next && typeof C === 'number' && Number.isFinite(C) && C > 0) {
        key = ringKey(next);
        tracker = new LapTracker(key as LapTracker['ringKey'], C);
        estimate = estimateLapTimes(C, next.spinMps);
        load();
      }
      publish();
    },
    onView(pos, simTimeS, viewMode) {
      if (!tracker || !spec || !isFinitePos(pos)) return;
      const prev = lastPos;
      const dtS = Number.isFinite(simTimeS) ? simTimeS - lastSimTimeS : 0;
      lastPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      if (Number.isFinite(simTimeS) && simTimeS >= 0) lastSimTimeS = simTimeS;
      if (!tracker.active) {
        if (state.phase === 'idle' && (nearCairn()?.id ?? null) !== state.nearCairnId) publish();
        return;
      }
      const inCraft = craftMounted && craftTier !== null && craftTier !== 'none';
      let teleported = false;
      if (prev && viewMode !== 'fly' && !inCraft) {
        const stepM = Math.abs(deltaPosS(prev, pos, spec.circumferenceM));
        // The clock can be paused or sped up, so judge by distance when time did not move.
        teleported =
          dtS > 0 ? stepM / dtS > LAP_TELEPORT_SPEED_MPS : stepM > LAP_TELEPORT_SPEED_MPS;
      }
      const mode: LapMode = lapModeFor({
        viewMode,
        craftTier: inCraft ? craftTier : 'none',
        gliding,
        teleported,
      });
      const event = tracker.update(pos, mode, lastSimTimeS);
      if (event) {
        completed = event.lap;
        currentLapCairn = { id: event.lap.cairnId, pos: { ...event.lap.cairnPos } };
        save();
        publish();
        try {
          opts.onComplete?.(event.lap);
        } catch {
          // The ceremony is optional; the lap is already recorded.
        }
        return;
      }
      if (now() - lastSaveMs >= LAP_SAVE_INTERVAL_MS) save();
      publish();
    },
    setCraft(tier, mounted) {
      craftTier = typeof tier === 'string' ? tier : null;
      craftMounted = Boolean(mounted);
    },
    setGliding(next) {
      gliding = Boolean(next);
    },
    setCairns(next) {
      cairns = Array.isArray(next) ? next.filter((c) => c && typeof c.id === 'string') : [];
      if (state.phase === 'idle') publish();
    },
    start() {
      if (!tracker || !spec || !estimate || estimate.offer === null) {
        return { ok: false, reason: 'unavailable' };
      }
      if (tracker.active) return { ok: false, reason: 'lap-active' };
      if (!lastPos) return { ok: false, reason: 'no-position' };
      const near = nearCairn();
      const cairnId = near?.id ?? `lap-cairn-${Math.floor(lastSimTimeS)}-${++lapCairnSeq}`;
      const cairnPos = near?.pos ?? lastPos;
      const out = tracker.startLap(cairnId, cairnPos, lastSimTimeS, lastPos);
      if (!out.ok) {
        return { ok: false, reason: out.reason === 'lap-active' ? 'lap-active' : 'no-position' };
      }
      currentLapCairn = {
        id: cairnId,
        pos: { ts0: cairnPos.ts0, s: cairnPos.s, u: cairnPos.u, h: cairnPos.h },
      };
      completed = null;
      save();
      publish();
      return { ok: true, cairnId, placedNew: near === null };
    },
    abandon() {
      if (!tracker?.abandonLap()) return false;
      currentLapCairn = null;
      save();
      publish();
      return true;
    },
    dismiss() {
      if (!completed) return;
      completed = null;
      publish();
    },
    flush() {
      if (tracker) save();
    },
  };
}
