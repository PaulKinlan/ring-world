import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { TICK_HZ } from '@arcward/sim';
import {
  clampUiMarkingRadiusM,
  isValidUiMarkingPigmentId,
  isValidUiMarkingStampId,
  normalizeUiMarkingRollDeg,
  uiMarkingPigmentMeta,
  uiMarkingStampMeta,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldMarkingsActionDetail,
  type WorldMarkingsPanelDetail,
  type WorldMarkingsStatusMessage,
} from '@arcward/ui';
import { featuresNear, type RingContext, ringContext, type VolumeStore } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { createWorldMarkingsSender, type WorldMarkingsSender } from './render-bridge.ts';
import {
  MARKING_AUTHOR_LOCAL,
  MAX_MARKING_REACH_M,
  MAX_MARKINGS_PER_CELL,
  MAX_MARKINGS_PER_RING,
  type MarkingFeatureSource,
  type MarkingRejectReason,
  type MarkingSurfaceSample,
  markingCellKey,
  RingMarkingLog,
  sampleMarkingSurface,
  stampMeta,
  type VisibleWorldMarking,
  validateMarkingPlacement,
  type WorldMarkingRenderItem,
} from './sim-mirror.ts';
import {
  createWorldMarkingStore,
  type WorldMarkingStore,
  type WorldMarkingStoreOptions,
} from './store.ts';

/** Maximum draw distance (m) for decals forwarded to `WorldMarkingsPass`. */
export const MARKINGS_RENDER_RANGE_M = 160;
/** Maximum decals pushed to `WorldMarkingsPass` per batch (matches `MAX_VISIBLE_DECALS`). */
export const MARKINGS_MAX_VISIBLE_DECALS = 64;
/** Distance threshold (m) before pushing a fresh camera-culled decal batch while walking/flying. */
const RENDER_RESYNC_DIST_M = 8;
/** Minimum sim-time delta (s) before refreshing decal weathering values over the port. */
const RENDER_WEATHERING_RESYNC_S = 300;

export interface WorldMarkingsController {
  readonly ready: Promise<void>;
  readonly store: WorldMarkingStore;
  /** Toggles the Stamp & Stencil Kit modal (same path as pressing `KeyX`). */
  toggleKit(): void;
  /** Flushes any queued private persistence writes immediately. */
  flush(): Promise<void>;
  /** Stops listeners, hides the UI panel, clears render decals, flushes, and disposes resources. */
  stop(): void;
}

export interface AttachWorldMarkingsOptions extends WorldMarkingStoreOptions {
  /** Dedicated MessagePort connected to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender (tests). */
  readonly renderSender?: WorldMarkingsSender | null;
  /** Override document for tests. Default `globalThis.document`. */
  readonly doc?: Document;
  /** Override window for `keydown` listener. Default `globalThis.window`. */
  readonly win?: Window;
  /** Inject a pre-built `WorldMarkingStore` (useful for reload round-trip tests). */
  readonly store?: WorldMarkingStore;
  /** Optional explicit initial spawn anchor (defaults to first observed view pose). */
  readonly initialSpawnAnchor?: RingPos | null;
  /** Optional feature source override for tests (defaults to `@arcward/worldgen` `featuresNear`). */
  readonly featureSource?: MarkingFeatureSource | null;
  /** Optional active edited volume store for cave-wall sampling. */
  readonly volumeStore?: VolumeStore | null;
  /** Injectable surface sampler for deterministic tests. */
  readonly sampleSurface?: (
    spec: RingSpec,
    view: { readonly pos: RingPos; readonly yaw: number; readonly pitch: number },
    rollRad: number,
  ) => MarkingSurfaceSample;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
  }
  return false;
}

/**
 * Returns true when `KeyX` must be ignored because a modal dialog is open, an editable input
 * has focus, modifier/repeat keys are held, or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreMarkingsHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return true;
  if (doc.querySelector('dialog[open]') !== null) return true;
  if (
    doc.documentElement.classList.contains('aw-clean') ||
    doc.querySelector('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

const REJECT_MESSAGES: Readonly<Record<MarkingRejectReason, string>> = {
  disabled: 'World markings are not enabled on this ring.',
  'no-ring': 'Ring is still loading; try again in a moment.',
  'invalid-stamp': 'Choose a motif from the Stamp & Stencil Kit.',
  'invalid-pigment': 'Choose a mineral pigment from the palette.',
  'invalid-pos': 'Current position is unavailable; wait for terrain to settle.',
  'invalid-frame': 'Surface angle is too steep or irregular to hold pigment.',
  'invalid-radius': 'Stamp size must be between 0.20 m and 1.50 m.',
  'out-of-reach': 'Move within 8 m of the rock face or cave wall to stamp.',
  'out-of-bounds': 'Cannot place a marking past the ring rim walls.',
  'protected-zone': 'Cannot paint within 25 m of a landmark or spawn overlook.',
  'cell-cap': 'This 2 km region already holds the maximum 32 markings; erase one first.',
  'ring-cap': 'Maximum 256 markings reached on this ring; erase one first.',
  cooldown: 'Pigment settling — wait a second before stamping again.',
};

function toRenderItem(v: VisibleWorldMarking): WorldMarkingRenderItem {
  return {
    id: v.record.id,
    pos: v.record.pos,
    normal: v.record.normal,
    tangent: v.record.tangent,
    radiusM: v.record.radiusM,
    stampIndex: stampMeta(v.record.stampId).atlasIndex,
    pigment: v.record.pigment,
    weathering: v.weathering,
    sheltered: v.record.sheltered,
  };
}

function movedEnough(spec: RingSpec, a: RingPos | null, b: RingPos): boolean {
  if (!a) return true;
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return ds * ds + du * du + dh * dh >= RENDER_RESYNC_DIST_M * RENDER_RESYNC_DIST_M;
}

/**
 * Main-thread coordinator for `?flags=world-markings` (task `world-markings`, #172):
 * owns the ring's deterministic `RingMarkingLog`, private OPFS/IDB/memory `WorldMarkingStore`,
 * guarded `KeyX` hotkey, `WORLD_MARKINGS_EVENT` UI bridge (with `#959` ready-handshake replay),
 * and dedicated `MessagePort` decal feed into `WorldMarkingsPass`.
 */
export function attachWorldMarkings(
  app: Pick<
    App,
    | 'spec'
    | 'sim'
    | 'address'
    | 'readLiveView'
    | 'readCurrentView'
    | 'onRingChange'
    | 'exitPointerLock'
  >,
  opts: AttachWorldMarkingsOptions = {},
): WorldMarkingsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createWorldMarkingStore(opts);
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const renderSender: WorldMarkingsSender | null =
    opts.renderSender ?? (opts.renderPort ? createWorldMarkingsSender(opts.renderPort) : null);

  let stopped = false;
  let loadGen = 0;
  let toggleNonce = 0;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log: RingMarkingLog | null = activeSpec ? new RingMarkingLog(activeRingKey) : null;
  let cachedCtxSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let spawnAnchor: RingPos | null = opts.initialSpawnAnchor ?? null;
  let lastViewPos: RingPos | null = null;
  let lastLook: readonly [number, number] = [0, 0];
  let lastSimTimeS = 0;
  let lastSimTick = 0;
  let lastPlaceTick = -100_000;
  let lastStatus: WorldMarkingsStatusMessage | null = null;
  let lastSyncedPos: RingPos | null = null;
  let lastSyncedSimS = Number.NEGATIVE_INFINITY;

  const getRingContext = (spec: RingSpec): RingContext | null => {
    if (cachedCtxSpec === spec) return cachedCtx;
    cachedCtxSpec = spec;
    try {
      cachedCtx = ringContext(spec);
    } catch {
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const defaultFeatureSource: MarkingFeatureSource = {
    featuresNear(spec, pos, radiusM) {
      const ctx = getRingContext(spec);
      return ctx ? featuresNear(ctx, pos, radiusM) : [];
    },
  };
  const featureSource =
    opts.featureSource === undefined ? defaultFeatureSource : opts.featureSource;

  const currentView = (): {
    readonly pos: RingPos;
    readonly yaw: number;
    readonly pitch: number;
  } | null => {
    const live = app.readLiveView();
    if (live) {
      return { pos: live.pos, yaw: live.look[0], pitch: live.look[1] };
    }
    const snap = app.readCurrentView?.();
    if (snap) {
      return { pos: snap.pos, yaw: snap.look[0], pitch: snap.look[1] };
    }
    if (lastViewPos) {
      return { pos: lastViewPos, yaw: lastLook[0], pitch: lastLook[1] };
    }
    return null;
  };

  const pushRenderDecals = (force = false): void => {
    if (stopped || !renderSender || !activeSpec || !log) return;
    const view = currentView();
    const origin = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    if (
      !force &&
      !movedEnough(activeSpec, lastSyncedPos, origin) &&
      Math.abs(lastSimTimeS - lastSyncedSimS) < RENDER_WEATHERING_RESYNC_S
    ) {
      return;
    }
    lastSyncedPos = { ...origin };
    lastSyncedSimS = lastSimTimeS;
    if (log.count === 0) {
      renderSender.send(activeRingKey, []);
      return;
    }
    const nearby = log.queryNearby(
      activeSpec,
      origin,
      MARKINGS_RENDER_RANGE_M,
      MARKINGS_MAX_VISIBLE_DECALS,
      lastSimTimeS,
    );
    renderSender.send(activeRingKey, nearby.map(toRenderItem));
  };

  const publish = (extra?: { readonly toggleDialogNonce?: number }): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    const currentLog = log;
    if (!spec || !currentLog) {
      doc.dispatchEvent(
        new CustomEvent<WorldMarkingsPanelDetail>(WORLD_MARKINGS_EVENT, {
          detail: { active: false },
        }),
      );
      return;
    }

    const view = currentView();
    const origin = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const cellKey = markingCellKey(origin, spec.circumferenceM);
    const nearest = currentLog.queryNearby(spec, origin, MAX_MARKING_REACH_M, 1, lastSimTimeS)[0];
    const nearestLabel = nearest
      ? `${uiMarkingStampMeta(nearest.record.stampId).label} (${uiMarkingPigmentMeta(nearest.record.pigment).label})`
      : null;

    const detail: WorldMarkingsPanelDetail = {
      active: true,
      counts: {
        ringCount: currentLog.count,
        maxRing: MAX_MARKINGS_PER_RING,
        cellCount: currentLog.cellCount(cellKey),
        maxCell: MAX_MARKINGS_PER_CELL,
        nearbyCount: nearest ? 1 : 0,
      },
      canEraseNearest: nearest !== undefined,
      nearestLabel,
      statusMessage: lastStatus,
      ...(extra?.toggleDialogNonce !== undefined
        ? { toggleDialogNonce: extra.toggleDialogNonce }
        : {}),
    };
    doc.dispatchEvent(new CustomEvent<WorldMarkingsPanelDetail>(WORLD_MARKINGS_EVENT, { detail }));
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    activeSpec = spec;
    activeRingKey = ringKey(spec);
    log = new RingMarkingLog(activeRingKey);
    lastPlaceTick = -100_000;
    lastStatus = null;
    lastSyncedPos = null;
    lastSyncedSimS = Number.NEGATIVE_INFINITY;
    renderSender?.clear(activeRingKey);
    publish();

    const snap = await store.load(activeRingKey, spec.circumferenceM, spec.widthM * 0.5);
    if (stopped || gen !== loadGen || !log) return;
    if (snap) {
      log.importSnapshot(snap, spec.circumferenceM, spec.widthM * 0.5);
    }
    pushRenderDecals(true);
    publish();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped) return;
    if (
      !Number.isFinite(m.pos.ts0) ||
      !Number.isFinite(m.pos.s) ||
      !Number.isFinite(m.pos.u) ||
      !Number.isFinite(m.pos.h)
    ) {
      return;
    }
    lastViewPos = m.pos;
    if (Number.isFinite(m.look[0]) && Number.isFinite(m.look[1])) {
      lastLook = [m.look[0], m.look[1]];
    }
    if (spawnAnchor === null) {
      spawnAnchor = { ...m.pos };
    }
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      lastSimTick = Math.max(lastSimTick, Math.floor(m.timeS * TICK_HZ));
    }
    if (log && log.count > 0) {
      pushRenderDecals(false);
    }
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped) return;
    void store.flush();
    spawnAnchor = { ...next.spawn };
    lastViewPos = next.spawn;
    lastLook = [next.look[0], next.look[1]];
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    lastSimTick = Math.floor(lastSimTimeS * TICK_HZ);
    void loadRing(next.spec);
  });

  const onAction = (evt: Event): void => {
    if (stopped) return;
    const detail = (evt as CustomEvent<WorldMarkingsActionDetail | undefined>).detail;
    if (!detail) return;

    if (detail.type === 'ready') {
      // Replay latest state when `@arcward/ui` finishes lazy mounting after flag boot (#959).
      publish();
      return;
    }

    if (!activeSpec || !log) return;

    if (detail.type === 'stamp') {
      if (!isValidUiMarkingStampId(detail.stampId) || !isValidUiMarkingPigmentId(detail.pigment)) {
        obs.count('markings.rejected', 1);
        obs.event('markings.rejected', { reason: 'invalid-catalog' });
        lastStatus = {
          kind: 'error',
          text: REJECT_MESSAGES['invalid-stamp'],
          nonce: ++statusNonce,
        };
        publish();
        return;
      }

      const view = currentView();
      const live = app.readLiveView();
      const tick =
        live && Number.isFinite(live.tick) ? Math.max(live.tick, lastSimTick) : lastSimTick;
      if (!view) {
        lastStatus = {
          kind: 'error',
          text: REJECT_MESSAGES['invalid-pos'],
          nonce: ++statusNonce,
        };
        publish();
        return;
      }

      const radiusM = clampUiMarkingRadiusM(detail.radiusM);
      const rollRad = (normalizeUiMarkingRollDeg(detail.rollDeg) * Math.PI) / 180;
      let sample: MarkingSurfaceSample;
      if (opts.sampleSurface) {
        sample = opts.sampleSurface(activeSpec, view, rollRad);
      } else {
        const ctx = getRingContext(activeSpec);
        if (!ctx) {
          lastStatus = {
            kind: 'error',
            text: REJECT_MESSAGES['no-ring'],
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        sample = sampleMarkingSurface(
          ctx,
          opts.volumeStore ?? null,
          view,
          MAX_MARKING_REACH_M,
          rollRad,
        );
      }

      if (!sample.hit) {
        obs.count('markings.rejected', 1);
        obs.event('markings.rejected', {
          reason: sample.rejectedWater ? 'water-surface' : 'no-surface',
        });
        lastStatus = {
          kind: 'error',
          text: sample.rejectedWater
            ? 'Cannot paint on water; aim at rock, cliff, or foundation.'
            : 'No solid surface within 8 m; aim closer at a cliff, cave wall, or slab.',
          nonce: ++statusNonce,
        };
        publish();
        return;
      }

      const reason = validateMarkingPlacement(
        log,
        {
          pos: sample.pos,
          normal: sample.normal,
          tangent: sample.tangent,
          radiusM,
          stampId: detail.stampId,
          pigment: detail.pigment,
          sheltered: sample.sheltered,
          author: MARKING_AUTHOR_LOCAL,
        },
        {
          spec: activeSpec,
          playerPos: view.pos,
          tick,
          lastPlaceTick,
          featureSource,
          spawnAnchor,
        },
      );
      if (reason !== null) {
        obs.count('markings.rejected', 1);
        obs.event('markings.rejected', { reason });
        lastStatus = {
          kind: 'error',
          text: REJECT_MESSAGES[reason],
          nonce: ++statusNonce,
        };
        publish();
        return;
      }

      const { marking } = log.applyStamp(
        sample.pos,
        sample.normal,
        sample.tangent,
        radiusM,
        detail.stampId,
        detail.pigment,
        sample.sheltered,
        lastSimTimeS,
        activeSpec.circumferenceM,
        MARKING_AUTHOR_LOCAL,
      );
      lastPlaceTick = tick;
      obs.count('markings.place', 1);
      obs.event('markings.place', {
        stampId: marking.stampId,
        pigment: marking.pigment,
        sheltered: marking.sheltered,
      });
      store.save(log.exportSnapshot());
      pushRenderDecals(true);
      const stampLabel = uiMarkingStampMeta(marking.stampId).label;
      const pigmentLabel = uiMarkingPigmentMeta(marking.pigment).label;
      lastStatus = {
        kind: 'info',
        text: `Stamped ${stampLabel} in ${pigmentLabel}${marking.sheltered ? ' (sheltered)' : ''}`,
        nonce: ++statusNonce,
      };
      publish();
      return;
    }

    if (detail.type === 'eraseNearest') {
      const view = currentView();
      if (!view) return;
      const nearest = log.queryNearby(
        activeSpec,
        view.pos,
        MAX_MARKING_REACH_M,
        1,
        lastSimTimeS,
      )[0];
      if (!nearest) {
        lastStatus = {
          kind: 'error',
          text: 'No marking within 8 m to erase.',
          nonce: ++statusNonce,
        };
        publish();
        return;
      }
      const erased = log.applyErase(nearest.record.id, lastSimTimeS, MARKING_AUTHOR_LOCAL);
      if (!erased) return;
      obs.count('markings.remove', 1);
      obs.event('markings.remove', { id: nearest.record.id });
      store.save(log.exportSnapshot());
      pushRenderDecals(true);
      lastStatus = {
        kind: 'info',
        text: `Erased ${uiMarkingStampMeta(nearest.record.stampId).label}`,
        nonce: ++statusNonce,
      };
      publish();
    }
  };

  const toggleKit = (): void => {
    if (stopped) return;
    app.exitPointerLock();
    toggleNonce++;
    publish({ toggleDialogNonce: toggleNonce });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyX') return;
    if (shouldIgnoreMarkingsHotkey(e, doc)) return;
    e.preventDefault();
    toggleKit();
  };

  doc?.addEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);
  win?.addEventListener('keydown', onKeyDown);

  const initialView = app.readCurrentView?.();
  if (initialView) {
    lastViewPos = initialView.pos;
    lastLook = [initialView.look[0], initialView.look[1]];
    if (spawnAnchor === null) spawnAnchor = { ...initialView.pos };
    if (Number.isFinite(initialView.timeS)) {
      lastSimTimeS = initialView.timeS;
      lastSimTick = Math.floor(initialView.timeS * TICK_HZ);
    }
  } else {
    const live = app.readLiveView();
    if (live) {
      lastViewPos = live.pos;
      lastLook = [live.look[0], live.look[1]];
      if (spawnAnchor === null) spawnAnchor = { ...live.pos };
      lastSimTick = live.tick;
    }
  }

  const ready = activeSpec ? loadRing(activeSpec) : Promise.resolve();

  return {
    ready,
    store,
    toggleKit,
    flush: () => store.flush(),
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      offView?.();
      offRingChange?.();
      doc?.removeEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);
      win?.removeEventListener('keydown', onKeyDown);
      renderSender?.clear();
      if (ownsSender) {
        renderSender?.close();
      }
      doc?.dispatchEvent(
        new CustomEvent<WorldMarkingsPanelDetail>(WORLD_MARKINGS_EVENT, {
          detail: { active: false },
        }),
      );
      if (ownsStore) {
        void store.flush().finally(() => store.dispose());
      } else {
        void store.flush();
      }
    },
  };
}
