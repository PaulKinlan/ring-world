// `?flags=arch-flight` (design 80): look up at the arch, hold the survey key, and fly there in one
// unbroken move. On landing the camera turns to show where the flight began.
//
// The page plans the whole flight and hands it to the sim as one `followPath`; nothing here
// runs per frame except the ring drawn round the starting place.
import { PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { DEFAULT_FOV_RAD, horizontalFovDegToVerticalRad, TICK_S } from '@arcward/sim';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { formatJumpDistance } from '../quick-jump/target.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  type ArchAim,
  aimAtArch,
  describeAim,
  groundUnder,
  type Landing,
  placeName,
  planLanding,
  projectToScreen,
} from './aim.ts';
import { type ArchFlightPath, directionTo, isOnPath, planArchFlight } from './path.ts';
import { createArchFlightUi } from './ui.ts';

const POLL_MS = 100;
/** The aim rests on the arch this long before the offer appears. */
const DWELL_MS = 350;
export const HOLD_MS = 700;
/** The starting place stays marked this long after landing. */
const HOME_MARK_S = 25;
/** The HUD stays away this long after the camera has settled on the start. */
export const QUIET_MS = 3500;
const VEIL_MS = 280;
/** The survey button on a standard gamepad (X). */
const PAD_SURVEY = 2;
const BINDINGS_EVENT = 'arcward:custom-bindings-change';
const MOVE_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

interface Flight {
  readonly path: ArchFlightPath;
  readonly mode: Landing['mode'];
  readonly from: RingPos;
  readonly startTick: number;
  readonly place: string;
  readonly distanceM: number;
  readonly startedAt: number;
  landed: boolean;
}

export interface ArchFlightController {
  readonly flying: boolean;
  stop(): void;
}

export function attachArchFlight(app: App): ArchFlightController {
  const doc = document;
  const win = window;
  let spec: RingSpec | undefined = app.spec;
  let stopped = false;
  let aim: ArchAim | null = null;
  let aimSince = 0;
  let offered = false;
  let describedAt = Number.NEGATIVE_INFINITY;
  let holdFrom: number | null = null;
  let padHeld = false;
  let surveyKeys: readonly string[] = ['KeyE'];
  let flight: Flight | null = null;
  let home: RingPos | null = null;
  let homeUntil = 0;
  let raf = 0;
  let veilTimer: ReturnType<typeof setTimeout> | undefined;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  const cleaned: Element[] = [];

  const ui = createArchFlightUi(doc, { accept: () => launch(), skip: () => skip() });

  const hideHud = (hide: boolean): void => {
    if (hide) {
      for (const el of [doc.documentElement, ...doc.querySelectorAll('.aw-ui')]) {
        if (el.classList.contains('aw-clean')) continue;
        el.classList.add('aw-clean');
        cleaned.push(el);
      }
    } else {
      for (const el of cleaned.splice(0)) el.classList.remove('aw-clean');
    }
  };

  const withdraw = (): void => {
    aim = null;
    offered = false;
    holdFrom = null;
    ui.setHeld(0);
    ui.setOffer(null);
  };

  const canOffer = (): boolean => {
    if (hasOpenModalDialog(doc) || isCleanViewActive(doc)) return false;
    const craft = readLatestCraftTelemetry(app);
    return !craft || craft.tier === 'none';
  };

  const keyLabel = (): string => {
    if (win.matchMedia('(pointer: coarse)').matches) return '';
    return (surveyKeys[0] ?? '').replace(/^(Key|Digit)/, '');
  };

  const poll = (): void => {
    if (stopped || !spec) return;
    if (flight) {
      watchFlight(flight);
      return;
    }
    const view = app.readLiveView();
    const next = view && canOffer() ? aimAtArch(spec, view.pos, view.look, home) : null;
    const now = performance.now();
    if (!next) {
      if (aim) withdraw();
      return;
    }
    if (!aim) aimSince = now;
    aim = next;
    if (now - aimSince < DWELL_MS) return;
    if (!offered || (holdFrom === null && now - describedAt > 400)) {
      describedAt = now;
      offered = true;
      const place = next.home
        ? 'Fly back'
        : `Fly to ${placeName(spec, contextFor(spec), next.pos)}`;
      const key = keyLabel();
      ui.setOffer({
        title: key ? `Hold · ${place}` : place,
        detail: describeAim(spec, next, app.readCurrentView?.()?.timeS ?? 0),
        key,
      });
    }
    readPad(now);
    if (holdFrom !== null) {
      const part = (now - holdFrom) / HOLD_MS;
      ui.setHeld(part);
      if (part >= 1) launch();
    }
  };

  const readPad = (now: number): void => {
    let down = false;
    for (const pad of win.navigator.getGamepads?.() ?? []) {
      if (pad?.connected && pad.buttons[PAD_SURVEY]?.pressed) down = true;
    }
    if (down && !padHeld) holdFrom = now;
    if (!down && padHeld) release();
    padHeld = down;
  };

  const release = (): void => {
    holdFrom = null;
    ui.setHeld(0);
  };

  const contextFor = (s: RingSpec) => sharedMainRingContext(s);

  const launch = (): void => {
    const view = app.readLiveView();
    const target = aim;
    if (stopped || flight || !spec || !view || !target || !app.sim) return;
    withdraw();
    const ctx = contextFor(spec);
    const land = planLanding(spec, ctx, target.pos, target.distanceM);
    const from = { ...view.pos };
    const path = planArchFlight(
      spec,
      from,
      [view.look[0], view.look[1]],
      land.pos,
      groundUnder(spec, ctx, from),
      land.groundM,
    );
    flight = {
      path,
      mode: land.mode,
      from,
      startTick: view.tick,
      place: placeName(spec, ctx, land.pos),
      distanceM: Math.hypot(...directionTo(spec, land.pos, from)),
      startedAt: performance.now(),
      landed: false,
    };
    homeUntil = 0;
    ui.setHome(null);
    hideHud(true);
    obs.event('arch-flight.start', {
      ringClass: spec.ringClass,
      distanceM: Math.round(target.distanceM),
      home: target.home,
    });
    if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      arriveBehindVeil(path.lookBack);
      return;
    }
    // Fly mode for the way over: a scripted flight is not a walked lap (design 53, FL1).
    app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim.send({ v: PROTOCOL_VERSION, type: 'followPath', keyframes: path.keyframes });
    ui.setFlying(true);
  };

  /** The path's own clock: sim ticks, so a slow or hidden page stays in step with it. */
  const elapsedS = (f: Flight): number => {
    const view = app.readLiveView();
    return view ? (view.tick - f.startTick) * TICK_S : 0;
  };

  const markHome = (f: Flight): void => {
    home = f.from;
    homeUntil = performance.now() + HOME_MARK_S * 1000;
    if (!raf) raf = win.requestAnimationFrame(drawHome);
  };

  const land = (f: Flight): void => {
    f.landed = true;
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: f.mode });
    ui.setLine(f.place);
  };

  const watchFlight = (f: Flight): void => {
    const t = elapsedS(f);
    const view = app.readLiveView();
    if (spec && view && !isOnPath(spec, f.path, view.pos, t)) {
      // Something else moved the player (a link, a jump, a respawn): they are where they should be.
      abandon();
      obs.event('arch-flight.end', {
        watched: false,
        ms: Math.round(performance.now() - f.startedAt),
      });
      return;
    }
    if (!f.landed && t >= f.path.landS) land(f);
    if (t >= f.path.endS - 1.5 && homeUntil === 0) {
      markHome(f);
      ui.setLine(`You started there, ${formatJumpDistance(f.distanceM)} away`);
    }
    if (t >= f.path.endS) finish(f, true);
  };

  const finish = (f: Flight, watched: boolean): void => {
    if (flight !== f) return;
    if (!f.landed) land(f);
    if (homeUntil === 0) markHome(f);
    flight = null;
    ui.setFlying(false);
    // The player has the controls back, but the view stays clear while they take it in.
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (flight) return;
      ui.setLine('');
      hideHud(false);
    }, QUIET_MS);
    obs.event('arch-flight.end', { watched, ms: Math.round(performance.now() - f.startedAt) });
  };

  const arriveBehindVeil = (look: readonly [number, number]): void => {
    const f = flight;
    if (!f) return;
    ui.setVeil(true);
    ui.setFlying(false);
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => {
      if (stopped || flight !== f) return;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: f.path.landing.pos,
        look: [look[0], look[1]],
      });
      finish(f, false);
      ui.setLine(`You started there, ${formatJumpDistance(f.distanceM)} away`);
      veilTimer = setTimeout(() => ui.setVeil(false), VEIL_MS);
    }, VEIL_MS);
  };

  const skip = (): void => {
    const f = flight;
    if (!f) return;
    if (!f.landed) {
      arriveBehindVeil(f.path.lookBack);
      return;
    }
    // Already standing there: stop the camera where it is and give it back.
    const view = app.readLiveView();
    if (view) {
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: f.path.landing.pos,
        look: [view.look[0], view.look[1]],
      });
    }
    finish(f, false);
  };

  const drawHome = (): void => {
    raf = 0;
    if (stopped || !home || !spec || performance.now() > homeUntil) {
      ui.setHome(null);
      return;
    }
    const view = app.readLiveView();
    ui.setHome(
      view &&
        projectToScreen(
          spec,
          view.pos,
          view.look,
          home,
          win.innerWidth,
          win.innerHeight,
          app.fovDeg ? horizontalFovDegToVerticalRad(app.fovDeg) : DEFAULT_FOV_RAD,
        ),
    );
    raf = win.requestAnimationFrame(drawHome);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (flight) {
      if (e.code === 'Escape' || (flight.landed && MOVE_KEYS.has(e.code))) skip();
      return;
    }
    if (offered && surveyKeys.includes(e.code) && !isEditableKeyTarget(e, doc)) {
      holdFrom = performance.now();
    }
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (surveyKeys.includes(e.code)) release();
  };
  const onBindings = (e: Event): void => {
    const keys = (e as CustomEvent).detail?.bindings?.survey;
    surveyKeys = Array.isArray(keys)
      ? keys.filter((k): k is string => typeof k === 'string' && !/^(Pad|Mouse)/.test(k))
      : ['KeyE'];
  };

  const abandon = (): void => {
    clearTimeout(veilTimer);
    clearTimeout(quietTimer);
    ui.setVeil(false);
    ui.setLine('');
    ui.setFlying(false);
    ui.setHome(null);
    hideHud(false);
    withdraw();
    flight = null;
    home = null;
    homeUntil = 0;
  };
  const offRing = app.onRingChange?.((next) => {
    abandon();
    spec = next.spec;
  });
  // Sent when the path runs out. A teleport ends the path without it: see `watchFlight`.
  const offDone = app.sim?.on('pathDone', () => {
    if (flight && elapsedS(flight) >= flight.path.endS - 1) finish(flight, true);
  });

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  win.addEventListener('blur', release);
  win.addEventListener(BINDINGS_EVENT, onBindings);
  const timer = setInterval(poll, POLL_MS);

  return {
    get flying() {
      return flight !== null;
    },
    stop() {
      if (stopped) return;
      abandon();
      stopped = true;
      clearInterval(timer);
      win.cancelAnimationFrame(raf);
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keyup', onKeyUp, true);
      win.removeEventListener('blur', release);
      win.removeEventListener(BINDINGS_EVENT, onBindings);
      offRing?.();
      offDone?.();
      ui.dispose();
    },
  };
}
