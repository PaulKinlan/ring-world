// Deterministic quantized crash-replay URL parser & tick player (`#5454`, Wave 35).
// Decodes `?replay=<base64url>` via `@arcward/sim`'s `decodeCrashReplay`, restores anchor state,
// and steps quantized inputs matching `replayCrashTrace` with zero per-tick allocation.
import { SIM_TICK_HZ } from '@arcward/core';
import {
  CRASH_REPLAY_MAX_DECODE_CHARS,
  type CrashReplayAnchor,
  type CrashReplayTick,
  type CrashReplayTrace,
  decodeCrashReplay,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
} from '@arcward/sim';

/** Query parameter carrying the encoded base64url crash-replay payload. */
export const REPLAY_QUERY_PARAM = 'replay';

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_TICK_S = 1 / SIM_TICK_HZ;
const MAX_TICK_HZ = 240;

export interface QuantizedReplayInput {
  buttons: number;
  moveX: number;
  moveY: number;
  dLookX: number;
  dLookY: number;
  dWheel: number;
  dJumpPresses: number;
  dFlyTogglePresses: number;
  dSurveyPresses: number;
  dtS: number;
  mode?: 'walk' | 'fly';
  flySpeed?: number;
}

type ReplayPlaybackStatus = 'idle' | 'playing' | 'paused' | 'completed' | 'stopped' | 'error';

interface ReplayPlaybackState {
  readonly status: ReplayPlaybackStatus;
  readonly tickIndex: number;
  readonly totalTicks: number;
  readonly anchor: CrashReplayAnchor | null;
}

export interface ReplayPlaybackSummary {
  readonly totalTicks: number;
  readonly ticksPlayed: number;
  readonly completed: boolean;
  readonly status: ReplayPlaybackStatus;
}

interface CrashReplayPlayerOptions {
  /** Invoked each tick with a reusable zero-allocation scratch view valid during the call. */
  readonly onTick: (input: QuantizedReplayInput, tickIndex: number, totalTicks: number) => void;
  readonly onAnchor?: (anchor: CrashReplayAnchor) => void;
  readonly onComplete?: (summary: ReplayPlaybackSummary) => void;
  readonly onError?: (err: Error) => void;
  readonly tickHz?: number;
}

export interface CrashReplayPlayer {
  play(): void;
  pause(): void;
  stepOnce(): boolean;
  stop(): void;
  state(): ReplayPlaybackState;
}

/**
 * Extracts and strictly validates `?replay=<base64url>` from a query string.
 * Rejects empty, non-base64url, or oversized (`> CRASH_REPLAY_MAX_DECODE_CHARS`) payloads.
 */
export function parseReplayParam(search: string): string | null {
  if (typeof search !== 'string' || search.length === 0) return null;
  const query = search.startsWith('?') ? search.slice(1) : search;
  let value: string | null = null;
  try {
    value = new URLSearchParams(query).get(REPLAY_QUERY_PARAM);
  } catch {
    return null;
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > CRASH_REPLAY_MAX_DECODE_CHARS
  ) {
    return null;
  }
  return BASE64URL_RE.test(value) ? value : null;
}

function clampMoveAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-1, Math.min(1, v / REPLAY_MOVE_QUANT));
}

function clampPressDelta(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 255 ? 255 : Math.trunc(v);
}

function fillQuantizedInput(tick: CrashReplayTick, out: QuantizedReplayInput): void {
  out.buttons = Number.isFinite(tick.buttons) ? (tick.buttons >>> 0) & 0xffff : 0;
  out.moveX = clampMoveAxis(tick.moveX);
  out.moveY = clampMoveAxis(tick.moveY);
  out.dLookX = Number.isFinite(tick.dLookX) ? tick.dLookX / REPLAY_LOOK_QUANT : 0;
  out.dLookY = Number.isFinite(tick.dLookY) ? tick.dLookY / REPLAY_LOOK_QUANT : 0;
  out.dWheel = Number.isFinite(tick.dWheel) ? tick.dWheel / REPLAY_WHEEL_QUANT : 0;
  out.dJumpPresses = clampPressDelta(tick.dJumpPresses);
  out.dFlyTogglePresses = clampPressDelta(tick.dFlyTogglePresses);
  out.dSurveyPresses = clampPressDelta(tick.dSurveyPresses);
  out.dtS =
    tick.dtS !== undefined && Number.isFinite(tick.dtS) && tick.dtS > 0
      ? Math.min(10, tick.dtS)
      : DEFAULT_TICK_S;
  out.mode = tick.mode !== undefined ? (tick.mode === 'fly' ? 'fly' : 'walk') : undefined;
  out.flySpeed =
    tick.flySpeed !== undefined && Number.isFinite(tick.flySpeed) ? tick.flySpeed : undefined;
}

/**
 * Decodes an encoded `CrashReplayTrace` and creates a deterministic tick-stepped player
 * (`play`, `pause`, `stepOnce`, `stop`, `state`) matching `replayCrashTrace` quantization.
 */
export function createCrashReplayPlayer(
  encoded: string,
  opts: CrashReplayPlayerOptions,
): CrashReplayPlayer {
  const safeOpts = opts && typeof opts === 'object' ? opts : null;
  let status: ReplayPlaybackStatus = 'idle';
  let trace: CrashReplayTrace | null = null;
  let tickIndex = 0;
  let anchorApplied = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const fail = (err: unknown): CrashReplayPlayer => {
    status = 'error';
    const error = err instanceof Error ? err : new Error(String(err));
    try {
      safeOpts?.onError?.(error);
    } catch {
      // Isolate user onError handler throws.
    }
    return {
      play() {},
      pause() {},
      stepOnce: () => false,
      stop() {
        status = 'stopped';
      },
      state: () => ({ status, tickIndex: 0, totalTicks: 0, anchor: null }),
    };
  };

  if (
    typeof encoded !== 'string' ||
    encoded.length === 0 ||
    encoded.length > CRASH_REPLAY_MAX_DECODE_CHARS ||
    !BASE64URL_RE.test(encoded)
  ) {
    return fail(new Error('Invalid or oversized crash replay payload'));
  }

  try {
    trace = decodeCrashReplay(encoded);
  } catch (err) {
    return fail(err);
  }

  if (!safeOpts || typeof safeOpts.onTick !== 'function') {
    return fail(new TypeError('createCrashReplayPlayer requires an onTick callback'));
  }

  const ticks = trace.ticks;
  const totalTicks = ticks.length;
  const anchor = trace.anchor;
  const hz =
    typeof safeOpts.tickHz === 'number' &&
    Number.isFinite(safeOpts.tickHz) &&
    safeOpts.tickHz > 0 &&
    safeOpts.tickHz <= MAX_TICK_HZ
      ? safeOpts.tickHz
      : SIM_TICK_HZ;
  const intervalMs = Math.max(1, Math.round(1000 / hz));

  // Pre-allocated scratch record mutated in place per tick for zero GC pressure during playback.
  const scratchInput: QuantizedReplayInput = {
    buttons: 0,
    moveX: 0,
    moveY: 0,
    dLookX: 0,
    dLookY: 0,
    dWheel: 0,
    dJumpPresses: 0,
    dFlyTogglePresses: 0,
    dSurveyPresses: 0,
    dtS: DEFAULT_TICK_S,
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const ensureAnchor = () => {
    if (anchorApplied) return;
    anchorApplied = true;
    safeOpts.onAnchor?.(anchor);
  };

  const finish = () => {
    clearTimer();
    status = 'completed';
    safeOpts.onComplete?.({
      totalTicks,
      ticksPlayed: tickIndex,
      completed: true,
      status,
    });
  };

  const isHalted = (): boolean =>
    status === 'stopped' || status === 'error' || status === 'completed';

  const stepOnce = (): boolean => {
    if (isHalted()) return false;
    try {
      ensureAnchor();
      if (tickIndex >= totalTicks) {
        finish();
        return false;
      }
      const idx = tickIndex;
      const tick = ticks[idx] as CrashReplayTick;
      tickIndex++;
      fillQuantizedInput(tick, scratchInput);
      safeOpts.onTick(scratchInput, idx, totalTicks);
      if (tickIndex >= totalTicks && !isHalted()) {
        finish();
      }
      return true;
    } catch (err) {
      clearTimer();
      status = 'error';
      safeOpts.onError?.(err instanceof Error ? err : new Error(String(err)));
      return false;
    }
  };

  const pause = () => {
    clearTimer();
    if (status === 'playing' || status === 'idle') {
      status = 'paused';
    }
  };

  const stop = () => {
    clearTimer();
    status = 'stopped';
  };

  const play = () => {
    if (
      status === 'stopped' ||
      status === 'error' ||
      status === 'completed' ||
      status === 'playing'
    ) {
      return;
    }
    status = 'playing';
    try {
      ensureAnchor();
      if (totalTicks === 0) {
        finish();
        return;
      }
    } catch (err) {
      clearTimer();
      status = 'error';
      safeOpts.onError?.(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    clearTimer();
    timer = setInterval(() => {
      if (status !== 'playing') return;
      stepOnce();
    }, intervalMs);
  };

  return {
    play,
    pause,
    stepOnce,
    stop,
    state: () => ({ status, tickIndex, totalTicks, anchor }),
  };
}
