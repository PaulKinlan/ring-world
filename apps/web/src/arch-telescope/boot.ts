// Connects the arch telescope to the app (`?flags=arch-telescope`, task web-arch-telescope,
// #4932, design 54): a key or button raises it, the wheel or a pinch zooms, the readout
// describes the place under the centre, one press pins it and, where quick jump's rules
// allow, another goes there. The picture itself is drawn by `ArchTelescopePass` in the
// render worker; this file sends it the aim, the zoom and the far-ground patch.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { ringTimeS } from '@arcward/sim';
import { type RingContext, type TelescopeView, telescopeView } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { toTrustedScriptUrl } from '../skeleton/trusted-types.ts';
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
  type TelescopeFeatureReading,
  type TelescopeReadout,
  type TelescopeSighting,
  type TelescopeTravel,
  telescopeFieldWidthM,
  telescopeLookDir,
  telescopeMaxZoom,
  telescopeReadoutLines,
  telescopeSighting,
  telescopeTravel,
  telescopeTravelText,
} from './model.ts';
import type { TelescopePatchWorkerRequest, TelescopePatchWorkerResponse } from './patch-worker.ts';
import patchWorkerUrl from './patch-worker.ts?worker&url';
import { type ArchTelescopeSender, createArchTelescopeSender } from './render-bridge.ts';
import { mountTelescopeUi, type TelescopeUi } from './ui.ts';

export const TELESCOPE_TOGGLE_CODE = 'Period';
/**
 * The picture asked for is this much wider than the eyepiece, so that it still fills the
 * circle while the aim drifts before the next one arrives.
 */
export const TELESCOPE_VIEW_MARGIN = 1.3;
/** A new picture is asked for when the aim has moved this fraction of the eyepiece. */
const VIEW_DRIFT = 1 / 8;

/**
 * Which picture a view of `fieldM` at a sighting wants: the same key while the aim stays
 * within an eighth of the eyepiece and the zoom within a fifth.
 */
export function telescopeViewKey(
  ringKeyText: string,
  sighting: Pick<TelescopeSighting, 'absS' | 'pos'>,
  fieldM: number,
): string {
  const zoomBand = Math.round(Math.log(Math.max(1, fieldM)) / Math.log(1.2));
  const cell = Math.max(1, fieldM * VIEW_DRIFT);
  return `${ringKeyText}|${zoomBand}|${Math.round(sighting.absS / cell)}|${Math.round(sighting.pos.u / cell)}`;
}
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
  /** Optional dedicated worker factory for off-main-thread `telescopeView` (tests). */
  readonly createPatchWorker?: () => Worker;
  /** Set `false` to disable worker offload and run `telescopeView` synchronously. */
  readonly usePatchWorker?: boolean;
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
  /** How deep the zoom may go at the place in view (see `telescopeMaxZoom`). */
  let maxZoom = 200;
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
  let inFlightPatchKey = '';
  let resolvedFeature: {
    readonly patchKey: string;
    readonly feature: TelescopeFeatureReading | null;
  } | null = null;
  let patchReqSeq = 0;
  let activePatchReqId = 0;
  let patchWorker: Worker | null = null;
  let patchWorkerMessageListener: ((ev: MessageEvent) => void) | null = null;
  let patchWorkerErrorListener: ((ev: Event) => void) | null = null;
  let workerRingKey = '';
  let workerFailed = false;
  let lastSyncCtx: {
    readonly spec: RingSpec;
    readonly ctx: RingContext;
    readonly key: string;
    readonly patchKey: string;
    readonly centre: { readonly ts0: number; readonly s: number; readonly u: number };
    readonly fieldM: number;
  } | null = null;

  const stopPatchWorker = (): void => {
    const w = patchWorker;
    patchWorker = null;
    workerRingKey = '';
    if (!w) return;
    if (patchWorkerMessageListener) {
      w.removeEventListener('message', patchWorkerMessageListener);
      patchWorkerMessageListener = null;
    }
    if (patchWorkerErrorListener) {
      w.removeEventListener('error', patchWorkerErrorListener);
      patchWorkerErrorListener = null;
    }
    try {
      w.terminate();
    } catch {
      // Ignore worker termination errors.
    }
  };

  const canUsePatchWorker = (): boolean =>
    opts.usePatchWorker !== false &&
    !workerFailed &&
    (typeof opts.createPatchWorker === 'function' || typeof Worker === 'function');

  const cancelInFlightPatch = (): void => {
    activePatchReqId = ++patchReqSeq;
    inFlightPatchKey = '';
    lastSyncCtx = null;
  };

  const runSyncFallback = (target: NonNullable<typeof lastSyncCtx>): void => {
    try {
      const patch: TelescopeView = telescopeView(
        target.ctx,
        target.centre,
        target.fieldM,
        ringTime(target.spec),
      );
      sentPatchKey = target.patchKey;
      inFlightPatchKey = '';
      sender?.patch(target.key, patch);
    } catch (err) {
      obs.error(err, { kind: 'arch-telescope.patch' });
    }
  };

  const ensurePatchWorker = (): Worker | null => {
    if (patchWorker) return patchWorker;
    if (!canUsePatchWorker()) return null;
    try {
      const w =
        typeof opts.createPatchWorker === 'function'
          ? opts.createPatchWorker()
          : seedWorkerDetmath(
              new Worker(toTrustedScriptUrl(patchWorkerUrl) as unknown as string, {
                type: 'module',
                name: 'arch-telescope-patch',
              }),
            );
      const onMessage = (ev: MessageEvent) => {
        if (stopped || !raised) return;
        const msg = ev?.data as Partial<TelescopePatchWorkerResponse> | null | undefined;
        if (!msg || typeof msg !== 'object') return;
        if (msg.reqId !== activePatchReqId) return;
        const curKey = app.spec ? keyOf(app.spec) : '';
        if (typeof msg.ringKey !== 'string' || msg.ringKey !== curKey) return;
        inFlightPatchKey = '';
        if (msg.type === 'error') {
          obs.error(new Error(msg.error ?? 'telescope worker failed'), {
            kind: 'arch-telescope.patch-worker',
          });
          return;
        }
        if (msg.type !== 'patch' || !msg.patch || typeof msg.patchKey !== 'string') return;
        if (msg.patchKey !== wantedPatchKey) return;
        sentPatchKey = msg.patchKey;
        sender?.patch(msg.ringKey, msg.patch);
        if (msg.feature !== undefined) {
          resolvedFeature = { patchKey: msg.patchKey, feature: msg.feature };
          if (readout) {
            readout = { ...readout, feature: msg.feature };
            draw();
          }
        }
      };
      const onError = (ev: Event) => {
        if (stopped) return;
        obs.error((ev as ErrorEvent)?.error ?? 'arch-telescope patch worker error', {
          kind: 'arch-telescope.patch-worker',
        });
        workerFailed = true;
        const pendingFallback = lastSyncCtx;
        stopPatchWorker();
        inFlightPatchKey = '';
        if (raised && pendingFallback && pendingFallback.patchKey === wantedPatchKey) {
          runSyncFallback(pendingFallback);
        }
      };
      patchWorkerMessageListener = onMessage;
      patchWorkerErrorListener = onError;
      w.addEventListener('message', onMessage);
      w.addEventListener('error', onError);
      patchWorker = w;
      return w;
    } catch (err) {
      obs.error(err, { kind: 'arch-telescope.patch-worker.spawn' });
      workerFailed = true;
      return null;
    }
  };

  const dispatchWorkerPatch = (
    spec: RingSpec,
    ctx: RingContext,
    key: string,
    patchKey: string,
    centre: { readonly ts0: number; readonly s: number; readonly u: number },
    fieldM: number,
  ): void => {
    const fallbackTarget = { spec, ctx, key, patchKey, centre, fieldM };
    lastSyncCtx = fallbackTarget;
    const w = ensurePatchWorker();
    if (!w) {
      runSyncFallback(fallbackTarget);
      return;
    }
    if (workerRingKey !== key) {
      workerRingKey = key;
      const setMsg: TelescopePatchWorkerRequest = { type: 'setRing', spec };
      try {
        w.postMessage(setMsg);
      } catch (err) {
        obs.error(err, { kind: 'arch-telescope.patch-worker.setRing' });
        workerFailed = true;
        stopPatchWorker();
        runSyncFallback(fallbackTarget);
        return;
      }
    }
    const reqId = ++patchReqSeq;
    activePatchReqId = reqId;
    inFlightPatchKey = patchKey;
    const req: TelescopePatchWorkerRequest = {
      type: 'generate',
      reqId,
      ringKey: key,
      patchKey,
      centre,
      widthM: fieldM,
      timeS: ringTime(spec),
    };
    try {
      w.postMessage(req);
    } catch (err) {
      inFlightPatchKey = '';
      obs.error(err, { kind: 'arch-telescope.patch-worker.generate' });
      workerFailed = true;
      stopPatchWorker();
      runSyncFallback(fallbackTarget);
    }
  };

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
      resolvedFeature = null;
      travel = { offered: false, reason: 'no-place' };
      wantedPatchKey = '';
      draw();
      return;
    }
    // How deep the zoom may go depends on how far away the place is.
    maxZoom = telescopeMaxZoom(spec, sighting.distanceM, verticalFovRad());
    if (zoom > maxZoom) zoom = maxZoom;
    const fieldM = telescopeFieldWidthM(spec, sighting.distanceM, zoom, verticalFovRad());
    // The picture (and the worker's landmark) for this view: the same key while the aim
    // stays within an eighth of the field and the zoom within a fifth.
    const patchKey = telescopeViewKey(key, sighting, fieldM);
    if (settled || t - readoutAt >= READOUT_MS) {
      readoutAt = t;
      const timeS = ringTime(spec);
      // When the off-thread patch worker is active, avoid synchronous cold sectorFeatures
      // work on the UI thread (#5193): reuse the worker's resolved landmark for this block
      // (or show null until the settled worker reply lands alongside the patch).
      if (canUsePatchWorker()) {
        const cachedFeature =
          resolvedFeature && patchKey && resolvedFeature.patchKey === patchKey
            ? resolvedFeature.feature
            : null;
        readout = readTelescopeSighting(spec, ctx, at.pos, sighting, timeS, fieldM, cachedFeature);
      } else {
        readout = readTelescopeSighting(spec, ctx, at.pos, sighting, timeS, fieldM);
      }
      travel = telescopeTravel(spec, ctx, sighting, { flags: app.flags, yaw: at.look[0] });
      draw();
    }

    // A new picture of the far ground once the aim rests on a new piece of it, or the
    // zoom has changed by a fifth. It is centred on the aim and fills the eyepiece.
    if (patchKey) {
      if (patchKey !== wantedPatchKey) {
        wantedPatchKey = patchKey;
        wantedSince = t;
      }
      if (
        patchKey !== sentPatchKey &&
        patchKey !== inFlightPatchKey &&
        (settled || t - wantedSince >= TELESCOPE_SETTLE_MS)
      ) {
        const centre = { ts0: sighting.pos.ts0, s: sighting.pos.s, u: sighting.pos.u };
        if (canUsePatchWorker()) {
          dispatchWorkerPatch(spec, ctx, key, patchKey, centre, fieldM * TELESCOPE_VIEW_MARGIN);
        } else {
          runSyncFallback({
            spec,
            ctx,
            key,
            patchKey,
            centre,
            fieldM: fieldM * TELESCOPE_VIEW_MARGIN,
          });
        }
      }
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
      resolvedFeature = null;
      cancelInFlightPatch();
      readoutAt = Number.NEGATIVE_INFINITY;
      ui.say('');
      refresh();
      if (!frame) frame = raf(loop);
    } else {
      if (frame) cancelRaf(frame);
      frame = 0;
      resolvedFeature = null;
      cancelInFlightPatch();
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
    zoom = stepTelescopeZoom(zoom, notches, maxZoom);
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
    // A mouse notch (100 px) is one step; a trackpad's small deltas make smooth zoom.
    const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    zoomBy(Math.max(-2, Math.min(2, -px / 100)));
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
    const next = clampTelescopeZoom(pinchStartZoom * (spread() / pinchStartDist), maxZoom);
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
      stopPatchWorker();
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
