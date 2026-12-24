// `?flags=arch-flight` (design 80): look up at the arch, hold the survey key, and fly there in one
// unbroken move. On landing the camera turns to show where the flight began.
//
// The page plans the whole flight and hands it to the sim as one `followPath`; nothing here
// runs per frame except the ring drawn round the starting place.
import { featureName } from '@arcward/address';
import { type AtlasEntry, PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { DEFAULT_FOV_RAD, horizontalFovDegToVerticalRad, TICK_S } from '@arcward/sim';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { formatJumpDistance } from '../quick-jump/geometry.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { type ArchAim, aimAtArch, describeAim, placeName, projectToScreen } from './aim.ts';
import {
  bearingWords,
  LANDMARKS_TO_EARN,
  type LandmarkLog,
  nextLandmark,
  POINT_OUT_M,
  watchLandmarks,
} from './earn.ts';
import type { Landing } from './landing.ts';
import { createLandmarkFinder } from './landmark-client.ts';
import type { PlannedLanding } from './landmark-service.ts';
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
/** A line about landmarks stays this long. */
export const TELL_MS = 8000;
/** Looking up again within this time does not repeat what is still to be done. */
const REMIND_MS = 60_000;
/** A landmark stays marked this long, or until the player reaches it. */
const LANDMARK_MARK_S = 180;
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

export function attachArchFlight(
  app: App,
  port: MessagePort,
  watch: (onReached: (entry: AtlasEntry) => void) => LandmarkLog = (on) => watchLandmarks(app, on),
): ArchFlightController {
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
  const finder = createLandmarkFinder(port);
  /** A search for the place to land is under way. */
  let planning = false;
  /** Counts what the page has begun to say, so that a late answer is not told. */
  let told = 0;
  let flight: Flight | null = null;
  let home: RingPos | null = null;
  /** What the gold ring is drawn round: the start of the last flight, or the next landmark. */
  let marked: RingPos | null = null;
  let markedUntil = 0;
  let toldAt = Number.NEGATIVE_INFINITY;
  let tellTimer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  let veilTimer: ReturnType<typeof setTimeout> | undefined;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  const cleaned: Element[] = [];

  const ui = createArchFlightUi(doc, { accept: () => launch(), skip: () => skip() });

  /** Clean view for the flight; `data-flying` keeps the flight's own words and Skip on screen. */
  const hideHud = (hide: boolean): void => {
    ui.root.dataset.flying = String(hide);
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
    // The ring's name is on the screen, and the page hides the rest (`first-light/title.ts`).
    if (doc.documentElement.classList.contains('aw-arriving')) return false;
    const craft = readLatestCraftTelemetry(app);
    return !craft || craft.tier === 'none';
  };

  const keyLabel = (): string => {
    if (win.matchMedia('(pointer: coarse)').matches) return '';
    return (surveyKeys[0] ?? '').replace(/^(Key|Digit)/, '');
  };

  const mark = (pos: RingPos, seconds: number): void => {
    marked = pos;
    markedUntil = performance.now() + seconds * 1000;
    if (!raf) raf = win.requestAnimationFrame(drawMark);
  };

  const unmark = (): void => {
    marked = null;
    markedUntil = 0;
    ui.setHome(null);
  };

  const tell = (text: string): void => {
    if (isCleanViewActive(doc)) return;
    ui.setLine(text);
    clearTimeout(tellTimer);
    tellTimer = setTimeout(() => {
      if (!flight) ui.setLine('');
    }, TELL_MS);
  };

  /** Says `text` and where the next landmark to walk to is, and marks it. */
  const tellTheNext = (text: string): void => {
    const near = spec;
    const from = app.readLiveView();
    if (!near || !from) return;
    const turn = ++told;
    finder.near({ spec: near, pos: { ...from.pos }, radiusM: POINT_OUT_M }, (features) => {
      const view = app.readLiveView();
      if (stopped || flight || turn !== told || spec !== near || !view) return;
      const next = features && nextLandmark(near, features, view.pos, log);
      if (!next) {
        unmark();
        tell(text);
        return;
      }
      mark({ ...next.pos, h: next.pos.h + 2 }, LANDMARK_MARK_S);
      const metres = Math.max(10, Math.round(next.distanceM / 10) * 10);
      const way = bearingWords(near, view.pos, view.look[0], next.pos);
      tell(`${text} The nearest is ${metres.toLocaleString('en')} m ${way}.`);
    });
  };

  const onReached = (entry: AtlasEntry): void => {
    if (stopped || log.reached > LANDMARKS_TO_EARN) return;
    const left = LANDMARKS_TO_EARN - log.reached;
    const name = featureName(entry.kind, entry.nameSeed);
    obs.event('arch-flight.landmark', { reached: log.reached });
    if (left > 0) {
      tellTheNext(`You found ${name}. ${left} more and you can fly to the arch.`);
      return;
    }
    told++;
    unmark();
    const key = keyLabel();
    tell(
      `You found ${name}. Now you can fly anywhere on the arch: look up and ${key ? `hold ${key}` : 'tap the name'}.`,
    );
  };
  const log = watch(onReached);

  /** What the player sees at the arch before they have earned the flight. */
  const tellWhatIsLeft = (now: number): void => {
    if (now - toldAt < REMIND_MS) return;
    toldAt = now;
    const left = LANDMARKS_TO_EARN - log.reached;
    tellTheNext(`Walk to ${left} landmark${left === 1 ? '' : 's'} and you can fly up there.`);
  };

  const poll = (): void => {
    if (stopped || !spec) return;
    if (flight) {
      watchFlight(flight);
      return;
    }
    const view = app.readLiveView();
    const next =
      view && !planning && canOffer() ? aimAtArch(spec, view.pos, view.look, home) : null;
    const now = performance.now();
    if (!next) {
      if (aim) withdraw();
      return;
    }
    if (!aim) aimSince = now;
    aim = next;
    if (now - aimSince < DWELL_MS || !log.ready) return;
    if (log.reached < LANDMARKS_TO_EARN) {
      tellWhatIsLeft(now);
      return;
    }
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

  /** Asks for a place to land at what the player is aiming at, then flies there. */
  const launch = (): void => {
    const view = app.readLiveView();
    const target = aim;
    const ring = spec;
    if (stopped || flight || planning || !ring || !view || !target || !app.sim) return;
    withdraw();
    planning = true;
    finder.land(
      { spec: ring, from: { ...view.pos }, target: target.pos, distanceM: target.distanceM },
      (planned) => {
        planning = false;
        if (planned && !stopped && !flight && spec === ring) takeOff(ring, target, planned);
      },
    );
  };

  const takeOff = (ring: RingSpec, target: ArchAim, planned: PlannedLanding): void => {
    const view = app.readLiveView();
    if (!view || !app.sim) return;
    const land = planned.landing;
    const from = { ...view.pos };
    const path = planArchFlight(
      ring,
      from,
      [view.look[0], view.look[1]],
      land.pos,
      planned.groundFromM,
      land.groundM,
    );
    flight = {
      path,
      mode: land.mode,
      from,
      startTick: view.tick,
      place: placeName(ring, contextFor(ring), land.pos),
      distanceM: Math.hypot(...directionTo(ring, land.pos, from)),
      startedAt: performance.now(),
      landed: false,
    };
    clearTimeout(tellTimer);
    ui.setLine('');
    unmark();
    hideHud(true);
    obs.event('arch-flight.start', {
      ringClass: ring.ringClass,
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
    mark(f.from, HOME_MARK_S);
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
    if (t >= f.path.endS - 1.5 && markedUntil === 0) {
      markHome(f);
      ui.setLine(`You started there, ${formatJumpDistance(f.distanceM)} away`);
    }
    if (t >= f.path.endS) finish(f, true);
  };

  const finish = (f: Flight, watched: boolean): void => {
    if (flight !== f) return;
    if (!f.landed) land(f);
    if (markedUntil === 0) markHome(f);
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

  const drawMark = (): void => {
    raf = 0;
    if (stopped || !marked || !spec || performance.now() > markedUntil) {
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
          marked,
          win.innerWidth,
          win.innerHeight,
          app.fovDeg ? horizontalFovDegToVerticalRad(app.fovDeg) : DEFAULT_FOV_RAD,
        ),
    );
    raf = win.requestAnimationFrame(drawMark);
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
    clearTimeout(tellTimer);
    ui.setVeil(false);
    ui.setLine('');
    ui.setFlying(false);
    unmark();
    hideHud(false);
    withdraw();
    flight = null;
    home = null;
    told++;
    toldAt = Number.NEGATIVE_INFINITY;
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
      log.stop();
      finder.stop();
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
