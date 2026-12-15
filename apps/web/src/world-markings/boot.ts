import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  MARKING_AUTHOR_LOCAL,
  MAX_MARKING_REACH_M,
  MAX_MARKINGS_PER_CELL,
  MAX_MARKINGS_PER_RING,
  type MarkingRejectReason,
  type MarkingSurfaceSample,
  type MarkingValidationContext,
  markingCellKey,
  RingMarkingLog,
  sampleMarkingSurface,
  TICK_HZ,
  type VisibleWorldMarking,
  validateMarkingPlacement,
} from '@arcward/sim';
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
import { featuresNear, type RingContext, type VolumeStore } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  createWorldMarkingsSender,
  type WorldMarkingRenderItem,
  type WorldMarkingsSender,
} from './render-bridge.ts';
import {
  createWorldMarkingStore,
  type WorldMarkingStore,
  type WorldMarkingStoreOptions,
} from './store.ts';
import {
  classifyMarkingsHabitatStrip,
  formatMarkingsDrawGuide,
  formatMarkingsGlassBayRejectMessage,
  formatMarkingsInitialDrawHint,
  isMarkingsCleanViewActive,
  isMarkingsOnOptionBGlassBay,
  NO_ACTIVE_DOC,
  resolveMarkingsBiomeFlavor,
  shouldCloseMarkingsDialogOnEscape,
  shouldUndoLastMarking,
  WORLD_MARKINGS_HYGIENE_CSS,
  WORLD_MARKINGS_WAYFINDING_EVENT,
  type WorldMarkingsWayfindingSnapshot,
} from './wayfinding.ts';

type MarkingFeatureSource = NonNullable<MarkingValidationContext['featureSource']>;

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
  /** Returns the current habitat strip & biome wayfinding snapshot. */
  getWayfindingContext(): WorldMarkingsWayfindingSnapshot;
  /** Toggles the Stamp & Stencil Kit modal (same path as pressing `KeyX`). */
  toggleKit(): void;
  /** Undoes the most recent marking stamped during this session (also bound to `Ctrl+Z` / `Cmd+Z`). */
  undoLast(): boolean;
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

/**
 * Returns true when `KeyX` must be ignored because a modal dialog is open, an editable input
 * has focus, modifier/repeat keys are held, or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreMarkingsHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  let composedFirst: EventTarget | null = null;
  if (typeof e.composedPath === 'function') {
    try {
      composedFirst = e.composedPath()[0] ?? null;
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(composedFirst) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (isMarkingsCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

const HYGIENE_STYLE_ATTR = 'data-aw-world-markings-hygiene';
const hygieneStyleRefs = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireMarkingsHygieneStyle(doc: Document | null | undefined): () => void {
  if (!doc || typeof doc.createElement !== 'function') return () => {};
  const existing = hygieneStyleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseMarkingsHygieneStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(HYGIENE_STYLE_ATTR, '1');
  style.textContent = WORLD_MARKINGS_HYGIENE_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  hygieneStyleRefs.set(doc, { node: style, refs: 1 });
  return () => releaseMarkingsHygieneStyle(doc);
}

function releaseMarkingsHygieneStyle(doc: Document): void {
  const rec = hygieneStyleRefs.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    hygieneStyleRefs.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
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

function toRenderItem(v: VisibleWorldMarking, ownedByLocal: boolean): WorldMarkingRenderItem {
  return {
    ...(ownedByLocal ? { ownedByLocal: true } : {}),
    id: v.record.id,
    pos: v.record.pos,
    normal: v.record.normal,
    tangent: v.record.tangent,
    radiusM: v.record.radiusM,
    stampId: v.record.stampId,
    pigment: v.record.pigment,
    weathering: v.weathering,
    sheltered: v.record.sheltered,
  };
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function movedEnough(spec: RingSpec, a: RingPos | null, b: RingPos): boolean {
  if (!a) return true;
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return true;
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  const d2 = ds * ds + du * du + dh * dh;
  return !Number.isFinite(d2) || d2 >= RENDER_RESYNC_DIST_M * RENDER_RESYNC_DIST_M;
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
  let ownerDoc: unknown = doc ?? NO_ACTIVE_DOC;
  let releaseHygieneStyle: (() => void) | null = acquireMarkingsHygieneStyle(doc);
  let loadGen = 0;
  let ringDirty = false;
  let toggleNonce = 0;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log: RingMarkingLog | null = activeSpec ? new RingMarkingLog(activeRingKey) : null;
  // Imported records have no verified session author, even when labelled 'local'.
  const localStamps = new WeakSet<object>();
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
  const recentStampIds: Array<{ readonly id: string; readonly stampLabel: string }> = [];

  let guideRoot: HTMLDivElement | null = null;
  let guideCopyEl: HTMLParagraphElement | null = null;
  let guideStripEl: HTMLSpanElement | null = null;
  let guideRecBtn: HTMLButtonElement | null = null;
  let guideUndoBtn: HTMLButtonElement | null = null;
  let guideBoundDialog: HTMLDialogElement | null = null;

  const applyRecommendedPreset = (): void => {
    if (stopped || !doc || !activeSpec) return;
    const flavor = resolveMarkingsBiomeFlavor(activeSpec);
    const dlg =
      guideBoundDialog ?? doc.querySelector<HTMLDialogElement>('dialog.aw-markings-dialog');
    if (dlg) {
      const stampBtn = dlg.querySelector<HTMLButtonElement>(
        `button.aw-markings-stamp-btn[data-stamp-id="${flavor.recommendedStamp}"]`,
      );
      const pigmentBtn = dlg.querySelector<HTMLButtonElement>(
        `button.aw-markings-pigment-btn[data-pigment-id="${flavor.recommendedPigment}"]`,
      );
      stampBtn?.click();
      pigmentBtn?.click();
    }
    const stampLabel = uiMarkingStampMeta(flavor.recommendedStamp).label;
    const pigmentLabel = uiMarkingPigmentMeta(flavor.recommendedPigment).label;
    lastStatus = {
      kind: 'info',
      text: `Selected ${pigmentLabel} ${stampLabel} for ${flavor.label} (${flavor.surfaceNoun}).`,
      nonce: ++statusNonce,
    };
    publish();
  };

  const onGuideRecClick = (): void => {
    applyRecommendedPreset();
  };

  const onGuideUndoClick = (): void => {
    undoLast();
  };

  const teardownDrawGuide = (): void => {
    try {
      guideRecBtn?.removeEventListener('click', onGuideRecClick);
      guideUndoBtn?.removeEventListener('click', onGuideUndoClick);
      guideRoot?.remove();
    } catch {
      // Ignore already detached nodes.
    }
    guideRoot = null;
    guideCopyEl = null;
    guideStripEl = null;
    guideRecBtn = null;
    guideUndoBtn = null;
    guideBoundDialog = null;
  };

  const syncDrawGuideDom = (snap: WorldMarkingsWayfindingSnapshot): void => {
    if (stopped || !doc || typeof doc.querySelector !== 'function') return;
    if (!snap.active) {
      teardownDrawGuide();
      return;
    }
    const dlg = doc.querySelector<HTMLDialogElement>('dialog.aw-markings-dialog');
    if (!dlg || typeof doc.createElement !== 'function') return;
    if (!guideRoot || guideBoundDialog !== dlg || !guideRoot.isConnected) {
      teardownDrawGuide();
      const root = doc.createElement('div');
      root.className = 'aw-markings-draw-guide';
      root.setAttribute('data-aw-draw-guide', '1');

      const copy = doc.createElement('p');
      copy.className = 'aw-markings-guide-copy';

      const bar = doc.createElement('div');
      bar.className = 'aw-markings-guide-bar';

      const strip = doc.createElement('span');
      strip.className = 'aw-markings-strip-tag';

      const actions = doc.createElement('div');
      actions.className = 'aw-markings-guide-actions';

      const recBtn = doc.createElement('button');
      recBtn.type = 'button';
      recBtn.className = 'aw-markings-guide-btn';
      recBtn.setAttribute('data-markings-guide', 'recommended');
      recBtn.addEventListener('click', onGuideRecClick);

      const undoBtn = doc.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'aw-markings-guide-btn';
      undoBtn.setAttribute('data-markings-guide', 'undo');
      undoBtn.textContent = 'Undo Last';
      undoBtn.addEventListener('click', onGuideUndoClick);

      actions.append(recBtn, undoBtn);
      bar.append(strip, actions);
      root.append(copy, bar);

      const head = dlg.querySelector('.aw-markings-head');
      if (head && head.parentNode === dlg) {
        dlg.insertBefore(root, head.nextSibling);
      } else {
        dlg.insertBefore(root, dlg.firstChild);
      }
      guideRoot = root;
      guideCopyEl = copy;
      guideStripEl = strip;
      guideRecBtn = recBtn;
      guideUndoBtn = undoBtn;
      guideBoundDialog = dlg;
    }

    if (guideCopyEl) guideCopyEl.textContent = snap.drawGuideText;
    if (guideStripEl) {
      guideStripEl.textContent = `${snap.biomeLabel} · ${snap.habitatLabel}`;
      guideStripEl.setAttribute('data-glass', snap.onOptionBGlassBay ? 'true' : 'false');
    }
    if (guideRecBtn) {
      const stampLabel = uiMarkingStampMeta(snap.recommendedStamp).label;
      const pigmentLabel = uiMarkingPigmentMeta(snap.recommendedPigment).label;
      guideRecBtn.textContent = `Try ${pigmentLabel} ${stampLabel}`;
      guideRecBtn.setAttribute(
        'aria-label',
        `Select recommended ${pigmentLabel} ${stampLabel} for ${snap.biomeLabel}`,
      );
    }
    if (guideUndoBtn) {
      guideUndoBtn.disabled = snap.undoDepth <= 0;
      guideUndoBtn.textContent = snap.undoDepth > 0 ? `Undo Last (${snap.undoDepth})` : 'Undo Last';
    }
  };

  const getRingContext = (spec: RingSpec): RingContext | null => {
    if (cachedCtxSpec === spec) return cachedCtx;
    cachedCtxSpec = spec;
    try {
      cachedCtx = sharedMainRingContext(spec);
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
    try {
      const live = app.readLiveView();
      if (
        live &&
        isFinitePos(live.pos) &&
        Number.isFinite(live.look[0]) &&
        Number.isFinite(live.look[1])
      ) {
        return { pos: live.pos, yaw: live.look[0], pitch: live.look[1] };
      }
    } catch {
      // Ignore transient view-read errors.
    }
    try {
      const snap = app.readCurrentView?.();
      if (
        snap &&
        isFinitePos(snap.pos) &&
        Number.isFinite(snap.look[0]) &&
        Number.isFinite(snap.look[1])
      ) {
        return { pos: snap.pos, yaw: snap.look[0], pitch: snap.look[1] };
      }
    } catch {
      // Ignore transient view-read errors.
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
    const nearby = log
      .queryNearby(
        activeSpec,
        origin,
        MARKINGS_RENDER_RANGE_M,
        MARKINGS_MAX_VISIBLE_DECALS,
        lastSimTimeS,
      )
      .filter((v) => !isMarkingsOnOptionBGlassBay(activeSpec, v.record.pos));
    renderSender.send(
      activeRingKey,
      nearby.map((v) => toRenderItem(v, localStamps.has(v.record))),
    );
  };

  const dispatchPanelEvent = (detail: WorldMarkingsPanelDetail): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(
        new CustomEvent<WorldMarkingsPanelDetail>(WORLD_MARKINGS_EVENT, { detail }),
      );
    } catch {
      // Isolate DOM listener errors from world-markings controller state.
    }
  };

  const buildWayfindingSnapshot = (
    isActive: boolean,
    ringCount = 0,
    cellCount = 0,
  ): WorldMarkingsWayfindingSnapshot => {
    const spec = activeSpec;
    const view = currentView();
    const origin = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const flavor = resolveMarkingsBiomeFlavor(spec);
    const strip = classifyMarkingsHabitatStrip(spec, origin);
    return {
      active: isActive,
      ringKey: activeRingKey,
      biomeId: flavor.id,
      biomeLabel: flavor.label,
      surfaceNoun: flavor.surfaceNoun,
      recommendedPigment: flavor.recommendedPigment,
      recommendedStamp: flavor.recommendedStamp,
      habitatKind: strip.kind,
      habitatLabel: strip.label,
      onOptionBGlassBay: strip.kind === 'oneill-glass',
      ringCount,
      cellCount,
      drawGuideText: formatMarkingsDrawGuide(spec, origin),
      undoDepth: recentStampIds.length,
    };
  };

  const dispatchWayfindingEvent = (detail: WorldMarkingsWayfindingSnapshot): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(
        new CustomEvent<WorldMarkingsWayfindingSnapshot>(WORLD_MARKINGS_WAYFINDING_EVENT, {
          detail,
        }),
      );
    } catch {
      // Isolate DOM listener errors from world-markings controller state.
    }
  };

  const publish = (extra?: { readonly toggleDialogNonce?: number }): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    const currentLog = log;
    if (!spec || !currentLog) {
      dispatchPanelEvent({ active: false });
      dispatchWayfindingEvent(buildWayfindingSnapshot(false, 0, 0));
      return;
    }

    const view = currentView();
    const origin = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const cellKey = markingCellKey(origin, spec.circumferenceM);
    const cellCount = currentLog.cellCount(cellKey);
    const nearest = currentLog.queryNearby(spec, origin, MAX_MARKING_REACH_M, 1, lastSimTimeS)[0];
    const nearestLabel = nearest
      ? `${uiMarkingStampMeta(nearest.record.stampId).label} (${uiMarkingPigmentMeta(nearest.record.pigment).label})`
      : null;

    const detail: WorldMarkingsPanelDetail = {
      active: true,
      counts: {
        ringCount: currentLog.count,
        maxRing: MAX_MARKINGS_PER_RING,
        cellCount,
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
    dispatchPanelEvent(detail);
    const snap = buildWayfindingSnapshot(true, currentLog.count, cellCount);
    dispatchWayfindingEvent(snap);
    syncDrawGuideDom(snap);
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    const prevRingKey = activeRingKey;
    if (prevRingKey) {
      renderSender?.clear(prevRingKey);
    }
    ringDirty = false;
    activeSpec = spec;
    activeRingKey = ringKey(spec);
    log = new RingMarkingLog(activeRingKey);
    lastPlaceTick = -100_000;
    lastStatus = null;
    recentStampIds.length = 0;
    lastSyncedPos = null;
    lastSyncedSimS = Number.NEGATIVE_INFINITY;
    if (activeRingKey !== prevRingKey) {
      renderSender?.clear(activeRingKey);
    }
    const initView = currentView();
    lastStatus = {
      kind: 'info',
      text: formatMarkingsInitialDrawHint(spec, initView?.pos ?? null),
      nonce: ++statusNonce,
    };
    publish();

    let snap: Awaited<ReturnType<WorldMarkingStore['load']>> = null;
    try {
      snap = await store.load(activeRingKey, spec.circumferenceM, spec.widthM * 0.5);
    } catch {
      snap = null;
    }
    if (stopped || gen !== loadGen || !log) return;
    if (snap) {
      if (ringDirty) {
        const merged = new RingMarkingLog(activeRingKey);
        if (merged.importSnapshot(snap, spec.circumferenceM, spec.widthM * 0.5)) {
          for (const m of log.valuesUnsafe()) {
            const { marking } = merged.applyStamp(
              m.pos,
              m.normal,
              m.tangent,
              m.radiusM,
              m.stampId,
              m.pigment,
              m.sheltered,
              m.createdSimS,
              spec.circumferenceM,
              m.author,
            );
            if (localStamps.has(m)) localStamps.add(marking);
          }
          log = merged;
          store.save(log.exportSnapshot());
        }
      } else {
        log.importSnapshot(snap, spec.circumferenceM, spec.widthM * 0.5);
      }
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
    spawnAnchor = isFinitePos(next.spawn) ? { ...next.spawn } : null;
    lastViewPos = isFinitePos(next.spawn) ? next.spawn : null;
    lastLook =
      Array.isArray(next.look) &&
      next.look.length >= 2 &&
      Number.isFinite(next.look[0]) &&
      Number.isFinite(next.look[1])
        ? [next.look[0], next.look[1]]
        : [0, 0];
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    lastSimTick = Math.floor(lastSimTimeS * TICK_HZ);
    if (!next.spec) {
      loadGen++;
      ringDirty = false;
      if (activeRingKey) renderSender?.clear(activeRingKey);
      activeSpec = undefined;
      activeRingKey = '';
      log = null;
      lastStatus = null;
      publish();
      return;
    }
    void loadRing(next.spec);
  });

  const onAction = (evt: Event): void => {
    if (stopped || !evt || typeof evt !== 'object') return;
    const detail = (evt as CustomEvent<WorldMarkingsActionDetail | undefined>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'type')
    ) {
      return;
    }

    if (detail.type === 'ready') {
      // Replay latest state when `@arcward/ui` finishes lazy mounting after flag boot (#959).
      publish();
      return;
    }

    if (!activeSpec || !log) return;

    if (detail.type === 'stamp') {
      const rawStampId = Object.hasOwn(detail, 'stampId') ? detail.stampId : undefined;
      const rawPigment = Object.hasOwn(detail, 'pigment') ? detail.pigment : undefined;
      const validStamp = isValidUiMarkingStampId(rawStampId);
      const validPigment = isValidUiMarkingPigmentId(rawPigment);
      if (!validStamp || !validPigment) {
        const reason: MarkingRejectReason = validStamp ? 'invalid-pigment' : 'invalid-stamp';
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

      const rawRadiusM = Object.hasOwn(detail, 'radiusM') ? detail.radiusM : Number.NaN;
      const rawRollDeg = Object.hasOwn(detail, 'rollDeg') ? detail.rollDeg : 0;
      const radiusM = clampUiMarkingRadiusM(rawRadiusM);
      const rollRad = (normalizeUiMarkingRollDeg(rawRollDeg) * Math.PI) / 180;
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

      if (
        isMarkingsOnOptionBGlassBay(activeSpec, sample.pos) ||
        isMarkingsOnOptionBGlassBay(activeSpec, view.pos)
      ) {
        obs.count('markings.rejected', 1);
        obs.event('markings.rejected', { reason: 'option-b-glass-bay' });
        lastStatus = {
          kind: 'error',
          text: formatMarkingsGlassBayRejectMessage(activeSpec, sample.pos),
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
      localStamps.add(marking);
      ringDirty = true;
      if (Number.isFinite(tick)) {
        lastPlaceTick = tick;
      }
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
      recentStampIds.push({ id: marking.id, stampLabel });
      if (recentStampIds.length > 64) recentStampIds.shift();
      const flavor = resolveMarkingsBiomeFlavor(activeSpec);
      lastStatus = {
        kind: 'info',
        text: `Stamped ${stampLabel} in ${pigmentLabel}${marking.sheltered ? ' (sheltered)' : ''} on ${flavor.surfaceNoun}`,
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
      for (let i = recentStampIds.length - 1; i >= 0; i -= 1) {
        if (recentStampIds[i]?.id === nearest.record.id) recentStampIds.splice(i, 1);
      }
      ringDirty = true;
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

  const undoLast = (): boolean => {
    if (stopped || !activeSpec || !log) return false;
    while (recentStampIds.length > 0) {
      const entry = recentStampIds.pop();
      if (!entry) break;
      const erased = log.applyErase(entry.id, lastSimTimeS, MARKING_AUTHOR_LOCAL);
      if (!erased) continue;
      ringDirty = true;
      obs.count('markings.remove', 1);
      obs.event('markings.remove', { id: entry.id, via: 'undo' });
      store.save(log.exportSnapshot());
      pushRenderDecals(true);
      lastStatus = {
        kind: 'info',
        text: `Undid ${entry.stampLabel}`,
        nonce: ++statusNonce,
      };
      publish();
      return true;
    }
    return false;
  };

  const toggleKit = (): void => {
    if (stopped) return;
    app.exitPointerLock?.();
    toggleNonce++;
    publish({ toggleDialogNonce: toggleNonce });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || e.code !== 'KeyX') return;
    if (shouldIgnoreMarkingsHotkey(e, doc)) return;
    e.preventDefault();
    toggleKit();
  };

  const onUndoKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || recentStampIds.length === 0) return;
    if (!shouldUndoLastMarking(e, doc, ownerDoc)) return;
    e.preventDefault();
    e.stopPropagation?.();
    undoLast();
  };

  const onCaptureEscape = (e: KeyboardEvent): void => {
    if (stopped) return;
    const dialog = shouldCloseMarkingsDialogOnEscape(e, doc, ownerDoc);
    if (!dialog) return;
    e.preventDefault();
    e.stopPropagation?.();
    try {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    } catch {
      // Isolate dialog close errors.
    }
  };

  doc?.addEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keydown', onUndoKeyDown);
  win?.addEventListener('keydown', onCaptureEscape, true);

  const initialView = app.readCurrentView?.();
  if (initialView) {
    if (isFinitePos(initialView.pos)) {
      lastViewPos = initialView.pos;
      if (spawnAnchor === null) spawnAnchor = { ...initialView.pos };
    }
    if (Number.isFinite(initialView.look[0]) && Number.isFinite(initialView.look[1])) {
      lastLook = [initialView.look[0], initialView.look[1]];
    }
    if (Number.isFinite(initialView.timeS)) {
      lastSimTimeS = initialView.timeS;
      lastSimTick = Math.floor(initialView.timeS * TICK_HZ);
    }
  } else {
    const live = app.readLiveView();
    if (live) {
      if (isFinitePos(live.pos)) {
        lastViewPos = live.pos;
        if (spawnAnchor === null) spawnAnchor = { ...live.pos };
      }
      if (Number.isFinite(live.look[0]) && Number.isFinite(live.look[1])) {
        lastLook = [live.look[0], live.look[1]];
      }
      if (Number.isFinite(live.tick)) {
        lastSimTick = live.tick;
      }
    }
  }

  const ready = activeSpec ? loadRing(activeSpec) : Promise.resolve();

  return {
    ready,
    store,
    getWayfindingContext: () => {
      const spec = activeSpec;
      const currentLog = log;
      if (stopped || !spec || !currentLog) return buildWayfindingSnapshot(false, 0, 0);
      const view = currentView();
      const origin = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
      const cellKey = markingCellKey(origin, spec.circumferenceM);
      return buildWayfindingSnapshot(true, currentLog.count, currentLog.cellCount(cellKey));
    },
    toggleKit,
    undoLast,
    flush: () => store.flush(),
    stop() {
      if (stopped) return;
      stopped = true;
      ownerDoc = NO_ACTIVE_DOC;
      recentStampIds.length = 0;
      teardownDrawGuide();
      loadGen++;
      try {
        releaseHygieneStyle?.();
      } catch {
        // Isolate style cleanup errors.
      }
      releaseHygieneStyle = null;
      try {
        offView?.();
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        offRingChange?.();
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        doc?.removeEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown);
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        win?.removeEventListener('keydown', onUndoKeyDown);
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        win?.removeEventListener('keydown', onCaptureEscape, true);
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      try {
        renderSender?.clear();
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      if (ownsSender) {
        try {
          renderSender?.close();
        } catch {
          // Isolate teardown errors so subsequent cleanup always runs.
        }
      }
      try {
        doc?.dispatchEvent(
          new CustomEvent<WorldMarkingsPanelDetail>(WORLD_MARKINGS_EVENT, {
            detail: { active: false },
          }),
        );
      } catch {
        // Isolate teardown errors so subsequent cleanup always runs.
      }
      dispatchWayfindingEvent(buildWayfindingSnapshot(false, 0, 0));
      if (ownsStore) {
        void store
          .flush()
          .catch(() => {})
          .finally(() => {
            try {
              store.dispose();
            } catch {
              // Isolate dispose errors on teardown.
            }
          });
      } else {
        void store.flush().catch(() => {});
      }
      log = null;
      cachedCtx = null;
      cachedCtxSpec = undefined;
      spawnAnchor = null;
      lastViewPos = null;
      lastSyncedPos = null;
    },
  };
}
