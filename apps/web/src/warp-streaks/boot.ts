// Lazy-loaded main-thread controller for `?flags=warp-streaks` (Refs #736).
// Streams flight speed, boost overdrive, locomotion mode, and reduced-motion preference
// into `WarpStreaksPass` via MessagePort without allocating per frame.
import { deltaPosS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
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
  readonly win?: Pick<Window, 'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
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
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame'
        >)
      : undefined);
  const sender: WarpStreaksSender | null =
    opts.renderSender ?? (opts.renderPort ? createWarpStreaksSender(opts.renderPort) : null);

  let stopped = false;
  let activeSpec: RingSpec | null = app?.spec ?? null;
  let activeKey = safeRingKey(activeSpec);
  let osReducedMotion = false;
  let latestCraft: UiCraftState | null = null;

  let prevPos: RingPos | null = null;
  let prevRafMs: number | null = null;
  let smoothedSpeedMps = 0;
  let rafId: number | null = null;

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    osReducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(osReducedMotion || Boolean(latestCraft?.reducedMotion));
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
    const speedRounded = Math.round(motion.speedMps * 10) * 0.1;
    const boostRounded = Math.round(motion.boost * 100) * 0.01;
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

    sender.send(activeKey, motion, { enabled: true, reducedMotion: reduced });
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
      (latestCraft.mounted || latestCraft.speedMps > 0 || latestCraft.boostActive)
    ) {
      pushMotion(
        {
          speedMps: latestCraft.speedMps,
          boost: latestCraft.boostActive ? 1.0 : 0,
          underground: latestCraft.altAglM < -1.5,
          mode: mapCraftMode(latestCraft),
          focusOffsetX: Math.max(-0.12, Math.min(0.12, latestCraft.rollRad * 0.18)),
        },
        force,
      );
      return;
    }

    const viewSnap = app?.readCurrentView?.();
    const liveView = viewSnap ?? app?.readLiveView?.();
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
        const ds = deltaPosS(prevPos, pos, activeSpec.circumferenceM);
        const du = pos.u - prevPos.u;
        const dh = pos.h - prevPos.h;
        const instSpeed = Math.hypot(ds, du, dh) / dt;
        if (Number.isFinite(instSpeed)) {
          smoothedSpeedMps = smoothedSpeedMps * 0.65 + instSpeed * 0.35;
        }
      }
    }
    prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    if (typeof nowMs === 'number') {
      prevRafMs = nowMs;
    }

    const mode: WarpStreaksMotionInput['mode'] = viewSnap?.mode === 'fly' ? 'glide' : 'walk';
    pushMotion(
      {
        speedMps: mode === 'walk' ? 0 : smoothedSpeedMps,
        boost: 0,
        underground: pos.h < -1.5,
        mode,
      },
      force,
    );
  };

  const unsubCraft = subscribeCraftTelemetry(app, (craft) => {
    if (stopped) return;
    latestCraft = craft;
    sampleNow(undefined, false);
  });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeSpec = next.spec;
    activeKey = safeRingKey(next.spec);
    prevPos = null;
    prevRafMs = null;
    smoothedSpeedMps = 0;
    sampleNow(undefined, true);
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeSpec = app.spec;
      activeKey = safeRingKey(activeSpec);
      sampleNow(undefined, true);
    });
  }

  sampleNow(undefined, true);

  const tick = (nowMs: number): void => {
    if (stopped) return;
    sampleNow(nowMs, false);
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  if (typeof win?.requestAnimationFrame === 'function') {
    rafId = win.requestAnimationFrame(tick);
  }

  return {
    refreshNow() {
      sampleNow(undefined, true);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
      }
      rafId = null;
      unsubCraft();
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
