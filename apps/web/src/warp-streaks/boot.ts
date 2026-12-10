// Lazy-loaded main-thread controller for `?flags=warp-streaks` (Refs #736).
// Streams flight speed, boost overdrive, locomotion mode, and reduced-motion preference
// into `WarpStreaksPass` via MessagePort without allocating per frame.
import {
  deltaPosS,
  floorMod,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  createWarpStreaksSender,
  type WarpStreaksMotionInput,
  type WarpStreaksSender,
} from './render-bridge.ts';

export interface WarpStreaksController {
  refreshNow(): void;
  stop(): void;
}

export interface AttachWarpStreaksOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: WarpStreaksSender | null;
  readonly doc?: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
  readonly win?: Pick<Window, 'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame'>;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapWarpStreaksAbsS(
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

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeWarpStreaksDeltaS(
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
  const a = wrapWarpStreaksAbsS(from, circM);
  const b = wrapWarpStreaksAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function mapCraftMode(craft: UiCraftState): WarpStreaksMotionInput['mode'] {
  if (craft.tier === 'ship') return 'ship';
  if (craft.tier === 'flycycle') return 'flycycle';
  if (craft.tier === 'suit') return craft.grounded ? 'walk' : 'glide';
  return craft.grounded ? 'walk' : 'glide';
}

export function attachWarpStreaks(
  app: App,
  opts: AttachWarpStreaksOptions = {},
): WarpStreaksController {
  const safeOpts: AttachWarpStreaksOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<
          Document,
          'hidden' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame'
        >)
      : undefined);
  const sender: WarpStreaksSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createWarpStreaksSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeSpec: RingSpec | null = app?.spec ?? null;
  let activeKey = safeRingKey(activeSpec);
  let osReducedMotion = false;
  let latestCraft: UiCraftState | null = null;

  let prevPos: RingPos | null = null;
  let prevRafMs: number | null = null;
  let smoothedSpeedMps = 0;
  let rafId: number | null = null;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    osReducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(osReducedMotion || Boolean(latestCraft?.reducedMotion));
    } catch {
      // Isolate sender failures.
    }
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      osReducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  let lastSentKey = '';
  let lastSentSpeed = -1;
  let lastSentBoost = -1;
  let lastSentUnderground = false;
  let lastSentMode: WarpStreaksMotionInput['mode'];
  let lastSentReduced = false;

  const pushMotion = (motion: WarpStreaksMotionInput, force = false): void => {
    if (stopped || !sender || !activeKey) return;
    const reduced = osReducedMotion || Boolean(latestCraft?.reducedMotion);
    const safeSpeed = Number.isFinite(motion.speedMps) ? Math.max(0, motion.speedMps) : 0;
    const safeBoost = Number.isFinite(motion.boost) ? Math.max(0, motion.boost) : 0;
    const speedRounded = Math.round(safeSpeed * 10) * 0.1;
    const boostRounded = Math.round(safeBoost * 100) * 0.01;
    const underground = Boolean(motion.underground);
    const changed =
      force ||
      activeKey !== lastSentKey ||
      Math.abs(speedRounded - lastSentSpeed) >= 0.5 ||
      Math.abs(boostRounded - lastSentBoost) >= 0.02 ||
      underground !== lastSentUnderground ||
      motion.mode !== lastSentMode ||
      reduced !== lastSentReduced;
    if (!changed) return;

    lastSentKey = activeKey;
    lastSentSpeed = speedRounded;
    lastSentBoost = boostRounded;
    lastSentUnderground = underground;
    lastSentMode = motion.mode;
    lastSentReduced = reduced;

    try {
      sender.send(activeKey, motion, { enabled: true, reducedMotion: reduced });
    } catch {
      // Isolate sender failures.
    }
  };

  const sampleNow = (nowMs?: number, force = false): void => {
    if (stopped) return;
    if (!activeKey && app?.spec) {
      activeSpec = app.spec;
      activeKey = safeRingKey(activeSpec);
    }
    if (!activeKey || !activeSpec) return;

    if (
      latestCraft &&
      (latestCraft.mounted ||
        (Number.isFinite(latestCraft.speedMps) && latestCraft.speedMps > 0) ||
        latestCraft.boostActive)
    ) {
      const safeCraftSpeed = Number.isFinite(latestCraft.speedMps)
        ? Math.max(0, latestCraft.speedMps)
        : 0;
      const safeAltAgl = Number.isFinite(latestCraft.altAglM) ? latestCraft.altAglM : 0;
      const safeRoll = Number.isFinite(latestCraft.rollRad) ? latestCraft.rollRad : 0;
      pushMotion(
        {
          speedMps: safeCraftSpeed,
          boost: latestCraft.boostActive ? 1.0 : 0,
          underground: safeAltAgl < -1.5,
          mode: mapCraftMode(latestCraft),
          focusOffsetX: normZero(Math.max(-0.12, Math.min(0.12, safeRoll * 0.18))),
        },
        force,
      );
      return;
    }

    let viewSnap: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    let liveView: { readonly pos?: RingPos } | null | undefined;
    try {
      viewSnap = app?.readCurrentView?.();
    } catch {
      viewSnap = undefined;
    }
    try {
      liveView = viewSnap ?? app?.readLiveView?.();
    } catch {
      liveView = viewSnap;
    }
    if (!liveView?.pos) {
      pushMotion({ speedMps: 0, boost: 0, underground: false, mode: 'walk' }, force);
      return;
    }

    const pos = liveView.pos;
    if (prevPos && prevRafMs !== null && typeof nowMs === 'number' && nowMs > prevRafMs) {
      const dt = Math.min(0.25, (nowMs - prevRafMs) / 1000);
      if (
        dt > 1e-4 &&
        Number.isFinite(activeSpec.circumferenceM) &&
        activeSpec.circumferenceM > 0
      ) {
        const ds = safeWarpStreaksDeltaS(prevPos, pos, activeSpec.circumferenceM);
        const du = pos.u - prevPos.u;
        const dh = pos.h - prevPos.h;
        const instSpeed = Math.hypot(ds, du, dh) / dt;
        if (Number.isFinite(instSpeed)) {
          smoothedSpeedMps = smoothedSpeedMps * 0.65 + instSpeed * 0.35;
        }
      }
    }
    prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      prevRafMs = nowMs;
    }

    const mode: WarpStreaksMotionInput['mode'] = viewSnap?.mode === 'fly' ? 'glide' : 'walk';
    pushMotion(
      {
        speedMps: mode === 'walk' ? 0 : smoothedSpeedMps,
        boost: 0,
        underground: Number.isFinite(pos.h) && pos.h < -1.5,
        mode,
      },
      force,
    );
  };

  let unsubCraft: (() => void) | undefined;
  try {
    unsubCraft = subscribeCraftTelemetry(app, (craft) => {
      if (stopped) return;
      latestCraft = craft;
      sampleNow(undefined, false);
    });
  } catch {
    unsubCraft = undefined;
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped || !next) return;
      activeSpec = next.spec;
      activeKey = safeRingKey(next.spec);
      prevPos = null;
      prevRafMs = null;
      smoothedSpeedMps = 0;
      sampleNow(undefined, true);
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app.spec) return;
        activeSpec = app.spec;
        activeKey = safeRingKey(activeSpec);
        sampleNow(undefined, true);
      })
      .catch(() => {
        // Isolate startup rejection.
      });
  }

  sampleNow(undefined, true);

  const cancelLoop = (): void => {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Isolate cancel errors.
      }
      rafId = null;
    }
  };

  const tick = (nowMs: number): void => {
    rafId = null;
    if (stopped || isDocHidden()) return;
    sampleNow(nowMs, false);
    if (!stopped && !isDocHidden() && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const scheduleLoop = (): void => {
    if (stopped || isDocHidden() || rafId !== null) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
      prevRafMs = null;
    } else {
      scheduleLoop();
    }
  };
  try {
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  scheduleLoop();

  return {
    refreshNow() {
      sampleNow(undefined, true);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => doc?.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => unsubCraft?.(),
        () => unsubRing?.(),
        () => mql?.removeEventListener?.('change', onMqlChange),
        () => sender?.clear(activeKey || undefined),
        () => sender?.close(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubCraft = undefined;
      unsubRing = undefined;
    },
  };
}
