// `?flags=season-look` on the page (`#5211`, Design 62): samples the season look at the
// camera's place and displayed time at most once a second (plus immediately on teleport or
// ring change), eases smoothly between results, and posts to the render worker.
// Rule from Design 59/62: never sends anything to the sim and never writes storage.
import { createSeasonLook, type RingPos, type RingSpec, type SeasonLook } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { createSeasonLookEaser, SEASON_LOOK_EASE_S, seasonLookCloseEnough } from './easing.ts';
import { createSeasonLookSender, type SeasonLookSender } from './render-bridge.ts';
import { sampleSeasonLookInto } from './sampler.ts';

/** Minimum real-time interval between worldgen samples (seconds). */
export const SEASON_LOOK_SAMPLE_INTERVAL_S = 1;
/** Movement distance (m) or tile jump treated as a teleport (snaps immediately). */
export const SEASON_LOOK_TELEPORT_M = 500;
const SEASON_LOOK_TELEPORT_TILES = 8;
/** Tick cadence for easing updates (ms). */
const EASE_TICK_MS = 100;

export type SeasonLookSampleFn = (
  spec: RingSpec,
  pos: Readonly<RingPos>,
  timeS: number,
  out: SeasonLook,
) => SeasonLook;

export interface AttachSeasonLookOptions {
  readonly doc?: Document;
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SeasonLookSender;
  readonly sampleInto?: SeasonLookSampleFn;
  readonly reducedMotion?: () => boolean;
  readonly sampleIntervalS?: number;
  readonly easeSeconds?: number;
  /** Real seconds clock (for deterministic tests). */
  readonly now?: () => number;
  /** False in tests that drive `tick()` manually. */
  readonly autoRun?: boolean;
}

export interface SeasonLookController {
  readonly current: Readonly<SeasonLook>;
  readonly sampleCount: number;
  tick(dtS?: number): void;
  stop(): void;
}

type SeasonLookApp = Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

function defaultReducedMotion(doc: Document | undefined): () => boolean {
  return () => {
    try {
      return Boolean(doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };
}

function isTeleport(prev: Readonly<RingPos> | null, next: Readonly<RingPos>): boolean {
  if (!prev) return true;
  if (Math.abs(next.ts0 - prev.ts0) > SEASON_LOOK_TELEPORT_TILES) return true;
  return Math.hypot(next.s - prev.s, next.u - prev.u, next.h - prev.h) >= SEASON_LOOK_TELEPORT_M;
}

export function attachSeasonLook(
  app: SeasonLookApp,
  opts: AttachSeasonLookOptions = {},
): SeasonLookController {
  const doc = opts.doc ?? globalThis.document;
  const now = opts.now ?? (() => Date.now() / 1000);
  const reducedMotion = opts.reducedMotion ?? defaultReducedMotion(doc);
  const sampleInto = opts.sampleInto ?? sampleSeasonLookInto;
  const sampleIntervalS =
    opts.sampleIntervalS !== undefined &&
    Number.isFinite(opts.sampleIntervalS) &&
    opts.sampleIntervalS > 0
      ? opts.sampleIntervalS
      : SEASON_LOOK_SAMPLE_INTERVAL_S;
  const sender: SeasonLookSender | null =
    opts.renderSender ?? (opts.renderPort ? createSeasonLookSender(opts.renderPort) : null);

  const easer = createSeasonLookEaser(opts.easeSeconds ?? SEASON_LOOK_EASE_S);
  const scratchSample = createSeasonLook();
  const lastSent = createSeasonLook();

  let stopped = false;
  let spec: RingSpec | undefined = app.spec;
  let lastSampleAtS = Number.NEGATIVE_INFINITY;
  let lastTickAtS = now();
  let lastPos: RingPos | null = null;
  let hasSent = false;
  let sampleCount = 0;
  let forceResample = true;
  let forceSnap = true;

  const readPose = (): { pos: RingPos; timeS: number } | null => {
    const cur = app.readCurrentView?.();
    if (cur) return { pos: cur.pos, timeS: cur.timeS };
    const live = app.readLiveView();
    return live ? { pos: live.pos, timeS: 0 } : null;
  };

  const emitIfChanged = (force: boolean): void => {
    if (!sender || stopped) return;
    if (!force && hasSent && seasonLookCloseEnough(lastSent, easer.current)) return;
    hasSent = true;
    Object.assign(lastSent, easer.current);
    sender.set(easer.current);
  };

  const tick = (explicitDtS?: number): void => {
    if (stopped || !spec) return;
    const tNow = now();
    const dtS =
      explicitDtS !== undefined && Number.isFinite(explicitDtS)
        ? Math.max(0, explicitDtS)
        : Math.max(0, tNow - lastTickAtS);
    lastTickAtS = tNow;

    const at = readPose();
    if (!at) return;

    const jumped = isTeleport(lastPos, at.pos);
    const due = forceResample || jumped || tNow - lastSampleAtS >= sampleIntervalS;

    if (due) {
      try {
        sampleInto(spec, at.pos, at.timeS, scratchSample);
        sampleCount++;
        lastSampleAtS = tNow;
        lastPos = { ts0: at.pos.ts0, s: at.pos.s, u: at.pos.u, h: at.pos.h };
        const snap = forceSnap || jumped || reducedMotion();
        forceResample = false;
        forceSnap = false;
        easer.setTarget(scratchSample, snap);
        if (snap) {
          emitIfChanged(!hasSent);
          return;
        }
      } catch (err) {
        obs.error(err, { kind: 'season-look.sample' });
        return;
      }
    }

    if (!easer.settled && easer.step(dtS)) {
      emitIfChanged(false);
    }
  };

  const unsubRing = app.onRingChange?.((update) => {
    spec = update.spec;
    lastPos = null;
    forceResample = true;
    forceSnap = true;
    easer.reset();
    hasSent = false;
    tick(0);
  });

  // Prime immediately if a pose is already available.
  tick(0);

  let timer: ReturnType<typeof setInterval> | null = null;
  if (opts.autoRun !== false) {
    timer = setInterval(() => tick(), EASE_TICK_MS);
  }

  return {
    get current() {
      return easer.current;
    },
    get sampleCount() {
      return sampleCount;
    },
    tick,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      unsubRing?.();
      sender?.neutral();
      sender?.close();
    },
  };
}
