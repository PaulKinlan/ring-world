// Connects the arch telescope to the app (`?flags=arch-telescope`, task web-arch-telescope,
// #4932, design 54): a key or button raises it, the wheel or a pinch zooms, the readout
// describes the place under the centre, one press pins it and, where quick jump's rules
// allow, another goes there. The picture itself is drawn by `ArchTelescopePass` in the
// render worker; this file sends it the aim, the zoom and the far-ground patch.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { ringTimeS } from '@arcward/sim';
import {
  type RingContext,
  type TelescopePatch,
  telescopePatch,
  telescopePatchLayout,
} from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  appendCustomWaypoint,
  loadCustomWaypoints,
  type StorageLike,
  saveCustomWaypoints,
} from '../waypoints/storage.ts';
import {
  clampTelescopeZoom,
  makeTelescopePin,
  readTelescopeSighting,
  stepTelescopeZoom,
  type TelescopeReadout,
  type TelescopeSighting,
  type TelescopeTravel,
  telescopeFieldWidthM,
  telescopeLookDir,
  telescopeReadoutLines,
  telescopeSighting,
  telescopeTravel,
  telescopeTravelText,
} from './model.ts';
import { type ArchTelescopeSender, createArchTelescopeSender } from './render-bridge.ts';
import { mountTelescopeUi, type TelescopeUi } from './ui.ts';

export const TELESCOPE_TOGGLE_CODE = 'Period';
/** The zoom the telescope opens at. */
export const TELESCOPE_START_ZOOM = 12;
/** The aim must rest this long before a new picture of the far ground is made. */
export const TELESCOPE_SETTLE_MS = 180;
/** The readout is worked out again at most this often. */
const READOUT_MS = 250;

export interface AttachArchTelescopeOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ArchTelescopeSender;
  readonly storage?: StorageLike | null;
  /** Real milliseconds since 1970. */
  readonly now?: () => number;
  readonly getContext?: (spec: RingSpec) => RingContext;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface ArchTelescopeController {
  readonly raised: boolean;
  readonly zoom: number;
  readonly sighting: TelescopeSighting | null;
  readonly readout: TelescopeReadout | null;
  readonly travel: TelescopeTravel;
  raise(up?: boolean): void;
  zoomBy(notches: number): void;
  /** Pins the place under the centre. False when there is none. */
  pin(): boolean;
  /** Goes to the place under the centre. False when travel is not on offer. */
  go(): boolean;
  /** Runs one frame's work now (tests). `settled` skips the wait for the aim to rest. */
  refresh(settled?: boolean): void;
  stop(): void;
}

type TelescopeApp = Pick<
  App,
  | 'spec'
  | 'sim'
  | 'flags'
  | 'fovDeg'
  | 'ringRealTime'
  | 'readLiveView'
  | 'readCurrentView'
  | 'onRingChange'
  | 'exitPointerLock'
>;

/** True when a key press is not for the telescope. */
export function shouldIgnoreTelescopeKey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'target'
  > & { readonly isComposing?: boolean; readonly keyCode?: number },
  doc: Document | undefined,
): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return true;
  if (isEditableKeyTarget(e.target)) return true;
  if (doc && isEditableKeyTarget(doc.activeElement)) return true;
  return hasOpenModalDialog(doc) || isCleanViewActive(doc);
}

export function attachArchTelescope(
  app: TelescopeApp,
  opts: AttachArchTelescopeOptions = {},
): ArchTelescopeController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? (doc.defaultView as Window & typeof globalThis);
  const now = opts.now ?? (() => Date.now());
  const raf = opts.raf ?? ((cb) => win.requestAnimationFrame(cb));
  const cancelRaf = opts.cancelRaf ?? ((id) => win.cancelAnimationFrame(id));
  const getContext = opts.getContext ?? sharedMainRingContext;
  const sender: ArchTelescopeSender | null =
    opts.renderSender ?? (opts.renderPort ? createArchTelescopeSender(opts.renderPort) : null);

  let stopped = false;
  let raised = false;
  let zoom = TELESCOPE_START_ZOOM;
  let frame = 0;
  let sighting: TelescopeSighting | null = null;
  let readout: TelescopeReadout | null = null;
  let travel: TelescopeTravel = { offered: false, reason: 'no-place' };
  let readoutAt = Number.NEGATIVE_INFINITY;
  let lastSent = '';
  /** The patch the worker has, the one the aim now wants, and since when it has wanted it. */
  let sentPatchKey = '';
  let wantedPatchKey = '';
  let wantedSince = 0;

  const context = (spec: RingSpec): RingContext | null => {
    try {
      return getContext(spec);
    } catch {
      return null;
    }
  };

  const keyOf = (spec: RingSpec): string => {
    try {
      return ringKey(spec);
    } catch {
      return '';
    }
  };

  const pose = (): { pos: RingPos; look: readonly [number, number] } | null => {
    const live = app.readLiveView() ?? app.readCurrentView?.() ?? null;
    return live && Array.isArray(live.look) ? { pos: live.pos, look: live.look } : null;
  };

  /** The time that counts: the ring's own when it keeps real time, else the sim's clock. */
  const ringTime = (spec: RingSpec): number => {
    if (app.ringRealTime) {
      try {
        return ringTimeS(spec, now());
      } catch {
        // Fall through to the sim's clock.
      }
    }
    const t = app.readCurrentView?.()?.timeS;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  };

  const verticalFovRad = (): number => {
    const h = ((app.fovDeg ?? 80) * Math.PI) / 180;
    const w = Math.max(1, win.innerWidth || 16);
    const ht = Math.max(1, win.innerHeight || 9);
    return 2 * Math.atan(Math.tan(h / 2) / (w / ht));
  };

  const draw = (): void => {
    ui.update({
      raised,
      zoom,
      lines: readout ? telescopeReadoutLines(readout) : null,
      canPin: sighting !== null,
      canGo: travel.offered,
      travelText: telescopeTravelText(travel),
    });
  };

  const refresh = (settled = false): void => {
    if (stopped || !raised) return;
    const spec = app.spec;
    const at = pose();
    const ctx = spec ? context(spec) : null;
    if (!spec || !at || !ctx) {
      sighting = null;
      readout = null;
      travel = { offered: false, reason: 'no-place' };
      draw();
      return;
    }
    const key = keyOf(spec);
    const dir = telescopeLookDir(at.look[0], at.look[1]);
    const sent = `${key}|${dir[0].toFixed(6)}|${dir[1].toFixed(6)}|${dir[2].toFixed(6)}|${zoom.toFixed(3)}`;
    if (sent !== lastSent) {
      lastSent = sent;
      sender?.view(key, dir, zoom);
    }

    sighting = telescopeSighting(spec, at.pos, at.look);
    const t = now();
    if (!sighting) {
      readout = null;
      travel = { offered: false, reason: 'no-place' };
      wantedPatchKey = '';
      draw();
      return;
    }
    const fieldM = telescopeFieldWidthM(spec, sighting.distanceM, zoom, verticalFovRad());
    if (settled || t - readoutAt >= READOUT_MS) {
      readoutAt = t;
      const timeS = ringTime(spec);
      readout = readTelescopeSighting(spec, ctx, at.pos, sighting, timeS, fieldM);
      travel = telescopeTravel(spec, ctx, sighting, { flags: app.flags, yaw: at.look[0] });
      draw();
    }

    // A new picture of the far ground only once the aim rests on a new block of it.
    try {
      const layout = telescopePatchLayout(ctx, sighting.pos, fieldM);
      const patchKey = `${key}|${layout.level}|${layout.blockS}|${layout.blockU}`;
      if (patchKey !== wantedPatchKey) {
        wantedPatchKey = patchKey;
        wantedSince = t;
      }
      if (patchKey !== sentPatchKey && (settled || t - wantedSince >= TELESCOPE_SETTLE_MS)) {
        const patch: TelescopePatch = telescopePatch(ctx, sighting.pos, fieldM, ringTime(spec));
        sentPatchKey = patchKey;
        sender?.patch(key, patch);
      }
    } catch (err) {
      obs.error(err, { kind: 'arch-telescope.patch' });
    }
  };

  const loop = (): void => {
    frame = 0;
    if (stopped || !raised) return;
    refresh();
    frame = raf(loop);
  };

  const raise = (up = !raised): void => {
    if (stopped || up === raised) return;
    if (up && (hasOpenModalDialog(doc) || isCleanViewActive(doc))) return;
    raised = up;
    if (raised) {
      lastSent = '';
      sentPatchKey = '';
      wantedPatchKey = '';
      readoutAt = Number.NEGATIVE_INFINITY;
      ui.say('');
      refresh();
      if (!frame) frame = raf(loop);
    } else {
      if (frame) cancelRaf(frame);
      frame = 0;
      sender?.lower();
      sighting = null;
      readout = null;
      travel = { offered: false, reason: 'no-place' };
    }
    draw();
    obs.event('arch-telescope.raise', { raised });
  };

  const zoomBy = (notches: number): void => {
    if (stopped || !raised) return;
    zoom = clampTelescopeZoom(stepTelescopeZoom(zoom, notches));
    refresh();
    draw();
  };

  const pin = (): boolean => {
    const spec = app.spec;
    const ctx = spec ? context(spec) : null;
    if (stopped || !raised || !spec || !ctx || !sighting) return false;
    const at = pose();
    const reading =
      readout ??
      readTelescopeSighting(spec, ctx, at?.pos ?? sighting.pos, sighting, ringTime(spec));
    const record = makeTelescopePin(spec, ctx, sighting, reading, now());
    const pins = appendCustomWaypoint(
      loadCustomWaypoints(spec.name, spec.ringClass, opts.storage),
      record,
    );
    const saved = saveCustomWaypoints(spec.name, spec.ringClass, pins, opts.storage);
    try {
      app.sim?.send({ v: 1, type: 'setWaypoint', pos: record.pos, label: record.name });
    } catch {
      // The sim is restarting; the pin is still saved.
    }
    ui.say(
      saved
        ? `Pinned: ${record.name}. It is your waypoint now.`
        : `Waypoint set: ${record.name}. It could not be saved in this browser.`,
    );
    obs.event('arch-telescope.pin', { saved, zoom: Math.round(zoom) });
    return true;
  };

  const go = (): boolean => {
    if (stopped || !raised || !travel.offered || !app.sim) return false;
    const landing = travel.landing;
    try {
      app.sim.send({ v: 1, type: 'setMode', mode: landing.mode });
      app.sim.send({
        v: 1,
        type: 'teleport',
        pos: landing.pos,
        look: [landing.look[0], landing.look[1]],
      });
    } catch {
      return false;
    }
    obs.event('arch-telescope.go', {
      distanceM: Math.round(sighting?.distanceM ?? 0),
      exact: landing.exact,
    });
    raise(false);
    ui.say('Arrived where the telescope was pointing.');
    return true;
  };

  const ui: TelescopeUi = mountTelescopeUi(doc, {
    onToggle: () => raise(),
    onZoom: zoomBy,
    onPin: () => void pin(),
    onGo: () => void go(),
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.code === 'Escape' && raised && !e.defaultPrevented && !hasOpenModalDialog(doc)) {
      e.preventDefault();
      raise(false);
      return;
    }
    if (e.code !== TELESCOPE_TOGGLE_CODE || shouldIgnoreTelescopeKey(e, doc)) return;
    e.preventDefault();
    raise();
  };

  const onWheel = (e: WheelEvent): void => {
    if (stopped || !raised || e.ctrlKey || e.deltaY === 0) return;
    // While the telescope is up the wheel zooms it and does not change the fly speed.
    e.preventDefault();
    e.stopImmediatePropagation();
    zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  // A pinch: the zoom follows the distance between two fingers.
  const touches = new Map<number, { x: number; y: number }>();
  let pinchStartDist = 0;
  let pinchStartZoom = zoom;
  const spread = (): number => {
    const [a, b] = [...touches.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const onPointerDown = (e: PointerEvent): void => {
    if (stopped || !raised || e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      pinchStartDist = spread();
      pinchStartZoom = zoom;
    }
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (stopped || !raised || !touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size !== 2 || !(pinchStartDist > 8)) return;
    const next = clampTelescopeZoom(pinchStartZoom * (spread() / pinchStartDist));
    if (Math.abs(next - zoom) / zoom > 0.01) {
      zoom = next;
      draw();
    }
  };
  const onPointerEnd = (e: PointerEvent): void => {
    touches.delete(e.pointerId);
    pinchStartDist = 0;
  };

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('wheel', onWheel, { capture: true, passive: false });
  win.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener('pointermove', onPointerMove, true);
  win.addEventListener('pointerup', onPointerEnd, true);
  win.addEventListener('pointercancel', onPointerEnd, true);
  const offRing = app.onRingChange?.(() => {
    // Another ring: nothing seen through the telescope belongs to it.
    raise(false);
  });
  draw();

  return {
    get raised() {
      return raised;
    },
    get zoom() {
      return zoom;
    },
    get sighting() {
      return sighting;
    },
    get readout() {
      return readout;
    },
    get travel() {
      return travel;
    },
    raise,
    zoomBy,
    pin,
    go,
    refresh,
    stop() {
      if (stopped) return;
      raise(false);
      stopped = true;
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('wheel', onWheel, true);
      win.removeEventListener('pointerdown', onPointerDown, true);
      win.removeEventListener('pointermove', onPointerMove, true);
      win.removeEventListener('pointerup', onPointerEnd, true);
      win.removeEventListener('pointercancel', onPointerEnd, true);
      offRing?.();
      ui.remove();
      if (opts.renderSender) sender?.lower();
      else sender?.close();
    },
  };
}
