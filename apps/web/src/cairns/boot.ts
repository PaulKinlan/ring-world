import { deltaPosS, type RingPos, type RingSpec, type ViewState } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  CAIRN_AUTHOR_LOCAL,
  CAIRN_AUTO_RECHARGE_MIN_AGE_S,
  CAIRN_RECHARGE_RADIUS_M,
  type CairnRecord,
  type CairnRejectReason,
  computeCairnPatina,
  DEFAULT_FOV_RAD,
  EYE_HEIGHT_M,
  formatCairnPhrase,
  MAX_BEACONS_PER_RING,
  MAX_TRAIL_CAIRNS_PER_RING,
  RingCairnLog,
  TICK_HZ,
  validateCairnPlacement,
} from '@arcward/sim';
import {
  A11Y_SETTINGS_EVENT,
  MAX_VISIBLE_CAIRN_MARKERS,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsPanelDetail,
  type SignalCairnsStatusMessage,
  type UiCairnItem,
} from '@arcward/ui';
import { heightAt, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { buildCairnPermalink, parseCairnPermalinkParam } from './permalink.ts';
import {
  createSignalCairnsSender,
  type SignalCairnRenderInput,
  type SignalCairnsSender,
} from './render-bridge.ts';
import { type CairnStore, type CairnStoreOptions, createCairnStore } from './store.ts';

export interface SignalCairnsController {
  readonly ready: Promise<void>;
  readonly store: CairnStore;
  /** Opens the phrase-wheel composer modal (same path as pressing `KeyB`). */
  openComposer(): void;
  /** Flushes any queued private persistence writes immediately. */
  flush(): Promise<void>;
  /** Stops listeners, hides the UI panel, flushes, and disposes the store. */
  stop(): void;
}

/** Minimum sim-time delta (s) before refreshing stone weathering over the render port. */
const RENDER_WEATHERING_RESYNC_S = 300;

export interface AttachSignalCairnsOptions extends CairnStoreOptions {
  readonly showTrigger?: boolean;
  /** Dedicated MessagePort connected to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender (tests). */
  readonly renderSender?: SignalCairnsSender | null;
  /** Optional ground height sampler override (tests). */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Override document for tests. Default `globalThis.document`. */
  readonly doc?: Document;
  /** Override window for `keydown` listener. Default `globalThis.window`. */
  readonly win?: Window;
  /** Override URL search string for `?cairn=` preview parsing. Default `location.search`. */
  readonly search?: string;
  /** Override origin for shared permalinks. Default `location.origin`. */
  readonly origin?: string;
  /** Inject a pre-built `CairnStore` (useful for reload round-trip tests). */
  readonly store?: CairnStore;
  /** Optional explicit initial spawn anchor (defaults to first observed view pose). */
  readonly initialSpawnAnchor?: RingPos | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped === 0 ? 0 : clamped;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate individual cleanup/listener throws during teardown.
  }
}

/**
 * Returns true when `KeyB` must be ignored because IME composition is active, a modal dialog is
 * open, an editable input has focus (including Shadow DOM targets), modifier/repeat keys are held,
 * or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreCairnHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  let rawTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      rawTarget = e.composedPath()[0] ?? undefined;
    } catch {
      rawTarget = undefined;
    }
  }
  if (
    isEditableKeyTarget(rawTarget) ||
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(doc?.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

const REJECT_MESSAGES: Readonly<Record<CairnRejectReason, string>> = {
  disabled: 'Signal cairns are not enabled on this ring.',
  'no-ring': 'Ring is still loading; try again in a moment.',
  'invalid-kind': 'Choose either Trail Cairn or Signal Beacon.',
  'invalid-phrase': 'Choose valid Tier 1 phrase options before placing.',
  'invalid-pos': 'Current position is unavailable; wait for terrain to settle.',
  'out-of-bounds': 'Cannot place a cairn past the ring rim walls.',
  'out-of-reach': 'Move closer to place a cairn at this spot (within 12 m).',
  'protected-zone': 'Cannot place within 35 m of a landmark or spawn overlook.',
  'in-water': 'Ground is submerged too deeply (max 0.4 m water depth).',
  cooldown: 'Placement cooling down — wait a few seconds before placing another.',
  capacity: 'Maximum cairns of this kind reached on this ring; remove one first.',
};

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

function horizontalDistSq(spec: RingSpec, a: RingPos, b: RingPos): number {
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  const d2 = ds * ds + du * du;
  return Number.isFinite(d2) ? d2 : Number.POSITIVE_INFINITY;
}

/**
 * Main-thread coordinator for `?flags=signal-cairns` (task `sim-signal-cairns`, #171):
 * owns the ring's deterministic `RingCairnLog`, private OPFS/IDB `CairnStore`, `KeyB` hotkey,
 * proximity auto-recharge, waypoint tracking via `setWaypoint`, and `SIGNAL_CAIRNS_EVENT`
 * bridge to the dormant `@arcward/ui` cairns panel.
 */
export function attachSignalCairns(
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
  opts: AttachSignalCairnsOptions = {},
): SignalCairnsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const showTrigger = opts.showTrigger !== false;
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createCairnStore(opts);
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const renderSender: SignalCairnsSender | null =
    opts.renderSender ?? (opts.renderPort ? createSignalCairnsSender(opts.renderPort) : null);

  const search =
    opts.search ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.search : '');
  const origin =
    opts.origin ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.origin : '');
  let arrivalPreview = parseCairnPermalinkParam(search);

  let stopped = false;
  let loadGen = 0;
  let ringDirty = false;
  let openComposerNonce = 0;
  let pendingOpenNonce = 0;
  let seenReady = false;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log: RingCairnLog | null = activeSpec ? new RingCairnLog(activeRingKey) : null;
  // Snapshot imports can default missing authors to 'local'. Trust only placements
  // made here. applyPlace returns a clone, so record the actual log object.
  const localPlacements = new WeakSet<object>();
  function rememberPlacement(target: RingCairnLog, placed: { readonly id: string }): void {
    for (const record of target.valuesUnsafe()) {
      if (record.id === placed.id) {
        localPlacements.add(record);
        return;
      }
    }
  }
  let cachedCtxSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  const groundCache = new Map<string, number>();
  let spawnAnchor: RingPos | null = opts.initialSpawnAnchor ?? null;
  let lastViewPos: RingPos | null = null;
  let lastViewLook: [number, number] = [0, 0];
  let lastSimTimeS = 0;
  let lastSimTick = 0;
  let lastTrailTick = -100_000;
  let lastBeaconTick = -100_000;
  let lastStatus: SignalCairnsStatusMessage | null = null;
  let lastRenderSyncSimS = Number.NEGATIVE_INFINITY;
  let lapCairn: { readonly id: string; readonly pos: RingPos } | null = null;

  const readReducedMotion = (): boolean => {
    try {
      if (doc?.documentElement?.dataset?.awReducedMotion === 'true') return true;
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };
  let reducedMotion = readReducedMotion();

  const getCtx = (spec: RingSpec): RingContext | null => {
    if (cachedCtxSpec === spec) return cachedCtx;
    cachedCtxSpec = spec;
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const resolveRenderGroundH = (
    spec: RingSpec,
    rk: string,
    rec: Pick<CairnRecord, 'id' | 'pos'>,
  ): number => {
    const cacheKey = `${rk}:${rec.id}`;
    const hit = groundCache.get(cacheKey);
    if (hit !== undefined) return hit;

    let groundH = Number.NaN;
    try {
      if (opts.getGroundHeightM) {
        groundH = opts.getGroundHeightM(spec, rec.pos);
      } else {
        const ctx = getCtx(spec);
        if (ctx) {
          groundH = heightAt(ctx, rec.pos.ts0, rec.pos.s, rec.pos.u);
        }
      }
    } catch {
      groundH = Number.NaN;
    }
    if (!Number.isFinite(groundH)) {
      groundH = Number.isFinite(rec.pos.h) ? rec.pos.h - EYE_HEIGHT_M : 0;
    }
    groundCache.set(cacheKey, groundH);
    return groundH;
  };

  const syncRender = (force = false): void => {
    if (stopped || !renderSender || !activeSpec || !activeRingKey || !log) return;
    if (
      !force &&
      Number.isFinite(lastRenderSyncSimS) &&
      Math.abs(lastSimTimeS - lastRenderSyncSimS) < RENDER_WEATHERING_RESYNC_S
    ) {
      return;
    }
    lastRenderSyncSimS = lastSimTimeS;
    reducedMotion = readReducedMotion();
    const items: SignalCairnRenderInput[] = [];
    let matchedLapCairn = false;
    for (const rec of log.valuesUnsafe()) {
      const isLap = lapCairn !== null && rec.id === lapCairn.id;
      if (isLap) matchedLapCairn = true;
      const patina = clamp01(computeCairnPatina(rec, lastSimTimeS));
      const kind: SignalCairnRenderInput['kind'] = isLap
        ? 'lap'
        : rec.kind === 'beacon'
          ? 'beacon'
          : 'cairn';
      items.push({
        id: rec.id,
        ...(localPlacements.has(rec) ? { ownedByLocal: true } : {}),
        kind,
        pos: {
          ts0: rec.pos.ts0,
          s: rec.pos.s,
          u: rec.pos.u,
          h: resolveRenderGroundH(activeSpec, activeRingKey, rec),
        },
        charge: isLap ? 1 : Math.max(0.25, clamp01(1 - patina * 0.75)),
        scale: isLap ? 1.25 : kind === 'beacon' ? 1.15 : 1.0,
        patina,
      });
    }
    if (lapCairn !== null && !matchedLapCairn) {
      items.push({
        id: lapCairn.id,
        kind: 'lap',
        pos: {
          ts0: lapCairn.pos.ts0,
          s: lapCairn.pos.s,
          u: lapCairn.pos.u,
          h: resolveRenderGroundH(activeSpec, activeRingKey, lapCairn),
        },
        charge: 1,
        scale: 1.25,
        patina: 0,
      });
    }
    renderSender.send(activeRingKey, items, { active: true, reducedMotion });
  };

  const currentPose = (): RingPos | null => {
    const live = app.readLiveView();
    if (live) return live.pos;
    const snap = app.readCurrentView?.();
    if (snap) return snap.pos;
    return lastViewPos;
  };

  /**
   * Lock-free view-pose reader supplied to `@arcward/ui`'s cairns panel so projected markers
   * work standalone under `?flags=signal-cairns` without requiring `?flags=ui-atlas-and-waypoints`.
   */
  const readView = (out: ViewState): boolean => {
    if (stopped) return false;
    const live = app.readLiveView();
    if (
      live !== null &&
      Number.isFinite(live.pos.ts0) &&
      Number.isFinite(live.pos.s) &&
      Number.isFinite(live.pos.u) &&
      Number.isFinite(live.pos.h) &&
      Number.isFinite(live.look[0]) &&
      Number.isFinite(live.look[1])
    ) {
      out.tick = Number.isFinite(live.tick) ? live.tick : lastSimTick;
      out.ts0 = live.pos.ts0;
      out.s = live.pos.s;
      out.u = live.pos.u;
      out.h = live.pos.h;
      out.yaw = live.look[0];
      out.pitch = live.look[1];
      out.fovRad = DEFAULT_FOV_RAD;
      out.timeS = lastSimTimeS;
      return true;
    }
    const cur = app.readCurrentView?.();
    if (
      cur !== null &&
      cur !== undefined &&
      Number.isFinite(cur.pos.ts0) &&
      Number.isFinite(cur.pos.s) &&
      Number.isFinite(cur.pos.u) &&
      Number.isFinite(cur.pos.h) &&
      Number.isFinite(cur.look[0]) &&
      Number.isFinite(cur.look[1])
    ) {
      out.tick = lastSimTick;
      out.ts0 = cur.pos.ts0;
      out.s = cur.pos.s;
      out.u = cur.pos.u;
      out.h = cur.pos.h;
      out.yaw = cur.look[0];
      out.pitch = cur.look[1];
      out.fovRad = DEFAULT_FOV_RAD;
      out.timeS = Number.isFinite(cur.timeS) ? cur.timeS : lastSimTimeS;
      return true;
    }
    if (
      lastViewPos !== null &&
      Number.isFinite(lastViewPos.ts0) &&
      Number.isFinite(lastViewPos.s) &&
      Number.isFinite(lastViewPos.u) &&
      Number.isFinite(lastViewPos.h)
    ) {
      out.tick = lastSimTick;
      out.ts0 = lastViewPos.ts0;
      out.s = lastViewPos.s;
      out.u = lastViewPos.u;
      out.h = lastViewPos.h;
      out.yaw = lastViewLook[0];
      out.pitch = lastViewLook[1];
      out.fovRad = DEFAULT_FOV_RAD;
      out.timeS = lastSimTimeS;
      return true;
    }
    return false;
  };

  const publish = (extra?: { readonly openComposerNonce?: number }): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    const currentLog = log;
    if (!spec || !currentLog) {
      doc.dispatchEvent(
        new CustomEvent<SignalCairnsPanelDetail>(SIGNAL_CAIRNS_EVENT, {
          detail: { active: false, readView: null },
        }),
      );
      return;
    }

    const originPos = currentPose() ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const visible = currentLog.queryVisible(
      spec,
      originPos,
      lastSimTimeS,
      MAX_VISIBLE_CAIRN_MARKERS,
    );
    const items: UiCairnItem[] = visible.map((v) => ({
      id: v.cairn.id,
      kind: v.cairn.kind,
      pos: v.cairn.pos,
      phrase: v.cairn.phrase,
      label: formatCairnPhrase(v.cairn.phrase),
      patina: v.patina,
      distanceM: v.distanceM,
      permalink: buildCairnPermalink(spec, v.cairn, {
        origin,
        overrides: app.address?.overrides,
        shared: app.address?.shared,
      }),
      author: v.cairn.author,
    }));

    const detail: SignalCairnsPanelDetail = {
      active: true,
      showTrigger,
      cairns: items,
      counts: {
        trail: currentLog.trailCount,
        maxTrail: MAX_TRAIL_CAIRNS_PER_RING,
        beacon: currentLog.beaconCount,
        maxBeacon: MAX_BEACONS_PER_RING,
      },
      statusMessage: lastStatus,
      arrivalPreview: arrivalPreview
        ? { kind: arrivalPreview.kind, label: arrivalPreview.label }
        : null,
      readView,
      ...(extra?.openComposerNonce !== undefined
        ? { openComposerNonce: extra.openComposerNonce }
        : {}),
    };
    doc.dispatchEvent(new CustomEvent<SignalCairnsPanelDetail>(SIGNAL_CAIRNS_EVENT, { detail }));
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    ringDirty = false;
    activeSpec = spec;
    activeRingKey = ringKey(spec);
    log = new RingCairnLog(activeRingKey);
    cachedCtxSpec = undefined;
    cachedCtx = null;
    groundCache.clear();
    lastTrailTick = -100_000;
    lastBeaconTick = -100_000;
    lastStatus = null;
    lastRenderSyncSimS = Number.NEGATIVE_INFINITY;
    publish();

    const snap = await store.load(activeRingKey, spec.circumferenceM);
    if (stopped || gen !== loadGen || !log) return;
    if (snap) {
      if (ringDirty) {
        const merged = new RingCairnLog(activeRingKey);
        if (merged.importSnapshot(snap, spec.circumferenceM)) {
          for (const c of log.valuesUnsafe()) {
            const { cairn } = merged.applyPlace(
              c.pos,
              c.kind,
              c.phrase,
              c.createdSimS,
              spec.circumferenceM,
              c.author,
            );
            if (localPlacements.has(c)) rememberPlacement(merged, cairn);
          }
          log = merged;
          store.save(log.exportSnapshot());
        }
      } else {
        log.importSnapshot(snap, spec.circumferenceM);
      }
    }
    publish();
    syncRender(true);
  };

  const rechargeNearby = (pos: RingPos, simTimeS: number): void => {
    if (!activeSpec || !log || log.count === 0) return;
    const r2 = CAIRN_RECHARGE_RADIUS_M * CAIRN_RECHARGE_RADIUS_M;
    let recharged = false;
    for (const cairn of log.valuesUnsafe()) {
      if (simTimeS - cairn.lastVisitedSimS < CAIRN_AUTO_RECHARGE_MIN_AGE_S) continue;
      if (horizontalDistSq(activeSpec, pos, cairn.pos) <= r2) {
        if (log.applyRecharge(cairn.id, simTimeS, CAIRN_AUTHOR_LOCAL)) {
          recharged = true;
        }
      }
    }
    if (recharged) {
      store.save(log.exportSnapshot());
      publish();
      syncRender(true);
    }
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
      lastViewLook = [m.look[0], m.look[1]];
    }
    if (spawnAnchor === null) {
      spawnAnchor = { ...m.pos };
    }
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      lastSimTick = Math.max(lastSimTick, Math.floor(m.timeS * TICK_HZ));
    }
    rechargeNearby(m.pos, lastSimTimeS);
    if (renderSender && log && (log.count > 0 || lapCairn !== null)) {
      syncRender(false);
    }
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped) return;
    const prevKey = activeRingKey;
    if (prevKey) {
      renderSender?.clear(prevKey);
    }
    void store.flush();
    arrivalPreview = null;
    lapCairn = null;
    spawnAnchor = isFinitePos(next.spawn) ? { ...next.spawn } : null;
    lastViewPos = isFinitePos(next.spawn) ? next.spawn : null;
    if (Number.isFinite(next.look?.[0]) && Number.isFinite(next.look?.[1])) {
      lastViewLook = [next.look[0], next.look[1]];
    }
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    lastSimTick = Math.floor(lastSimTimeS * TICK_HZ);
    if (!next.spec) {
      loadGen++;
      ringDirty = false;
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
    if (stopped || !activeSpec || !log) return;
    const rawDetail = (evt as CustomEvent<unknown>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const d = rawDetail as Record<string, unknown>;
    const type = Object.hasOwn(d, 'type') ? d.type : undefined;

    switch (type) {
      case 'place': {
        const kind = Object.hasOwn(d, 'kind') ? (d.kind as CairnRecord['kind']) : undefined;
        const phrase = Object.hasOwn(d, 'phrase') ? (d.phrase as CairnRecord['phrase']) : undefined;
        if (kind === undefined || phrase === undefined) return;
        const pos = currentPose();
        const live = app.readLiveView();
        const tick =
          live && Number.isFinite(live.tick) ? Math.max(live.tick, lastSimTick) : lastSimTick;
        if (!pos) {
          lastStatus = {
            kind: 'error',
            text: REJECT_MESSAGES['invalid-pos'],
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        const reason = validateCairnPlacement(
          log,
          {
            kind,
            pos,
            phrase,
          },
          {
            spec: activeSpec,
            playerPos: pos,
            tick,
            lastTrailTick,
            lastBeaconTick,
            spawnAnchor,
          },
        );
        if (reason !== null) {
          obs.count('cairns.rejected', 1);
          obs.event('cairns.rejected', { reason, kind });
          lastStatus = {
            kind: 'error',
            text: REJECT_MESSAGES[reason],
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        const { cairn } = log.applyPlace(
          pos,
          kind,
          phrase,
          lastSimTimeS,
          activeSpec.circumferenceM,
          CAIRN_AUTHOR_LOCAL,
        );
        ringDirty = true;
        rememberPlacement(log, cairn);
        if (cairn.kind === 'beacon') lastBeaconTick = tick;
        else lastTrailTick = tick;
        store.save(log.exportSnapshot());
        lastStatus = {
          kind: 'info',
          text: `${cairn.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn'} placed`,
          nonce: ++statusNonce,
        };
        publish();
        syncRender(true);
        return;
      }
      case 'remove': {
        const id = Object.hasOwn(d, 'id') ? d.id : undefined;
        if (typeof id !== 'string' || id.length === 0) return;
        const removed = log.applyRemove(id, lastSimTimeS, CAIRN_AUTHOR_LOCAL);
        if (!removed) return;
        ringDirty = true;
        groundCache.delete(`${activeRingKey}:${id}`);
        store.save(log.exportSnapshot());
        lastStatus = {
          kind: 'info',
          text: 'Cairn removed',
          nonce: ++statusNonce,
        };
        publish();
        syncRender(true);
        return;
      }
      case 'track': {
        const rawPos = Object.hasOwn(d, 'pos') ? d.pos : undefined;
        if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return;
        const pr = rawPos as Record<string, unknown>;
        const pos: RingPos = {
          ts0: Object.hasOwn(pr, 'ts0') ? (pr.ts0 as number) : Number.NaN,
          s: Object.hasOwn(pr, 's') ? (pr.s as number) : Number.NaN,
          u: Object.hasOwn(pr, 'u') ? (pr.u as number) : Number.NaN,
          h: Object.hasOwn(pr, 'h') ? (pr.h as number) : Number.NaN,
        };
        if (!isFinitePos(pos)) return;
        const rawLabel = Object.hasOwn(d, 'label') ? d.label : undefined;
        const label =
          typeof rawLabel === 'string' && rawLabel.trim().length > 0
            ? rawLabel.trim().slice(0, 120)
            : 'Signal Cairn';
        app.sim?.send({
          v: 1,
          type: 'setWaypoint',
          pos,
          label,
        });
        return;
      }
      case 'setLapCairn': {
        const rawId = Object.hasOwn(d, 'id') ? d.id : undefined;
        const id = typeof rawId === 'string' ? rawId.trim().slice(0, 64) : '';
        if (id.length === 0) return;
        const rawPos = Object.hasOwn(d, 'pos') ? d.pos : undefined;
        if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return;
        const pr = rawPos as Record<string, unknown>;
        const pos: RingPos = {
          ts0: Object.hasOwn(pr, 'ts0') ? (pr.ts0 as number) : Number.NaN,
          s: Object.hasOwn(pr, 's') ? (pr.s as number) : Number.NaN,
          u: Object.hasOwn(pr, 'u') ? (pr.u as number) : Number.NaN,
          h: Object.hasOwn(pr, 'h') ? (pr.h as number) : Number.NaN,
        };
        if (!isFinitePos(pos)) return;
        if (
          lapCairn !== null &&
          lapCairn.id === id &&
          lapCairn.pos.ts0 === pos.ts0 &&
          lapCairn.pos.s === pos.s &&
          lapCairn.pos.u === pos.u &&
          lapCairn.pos.h === pos.h
        ) {
          return;
        }
        groundCache.delete(`${activeRingKey}:${id}`);
        lapCairn = { id, pos };
        syncRender(true);
        return;
      }
      case 'clearLapCairn': {
        if (lapCairn === null) return;
        groundCache.delete(`${activeRingKey}:${lapCairn.id}`);
        lapCairn = null;
        syncRender(true);
        return;
      }
      case 'copyPermalink': {
        return;
      }
    }
  };

  const openComposer = (): void => {
    if (stopped) return;
    app.exitPointerLock();
    openComposerNonce++;
    if (!seenReady) pendingOpenNonce = openComposerNonce;
    publish({ openComposerNonce });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyB') return;
    if (shouldIgnoreCairnHotkey(e, doc)) return;
    e.preventDefault();
    openComposer();
  };

  const onReady = (): void => {
    if (stopped) return;
    seenReady = true;
    const nonce = pendingOpenNonce > 0 ? pendingOpenNonce : undefined;
    pendingOpenNonce = 0;
    publish(nonce !== undefined ? { openComposerNonce: nonce } : undefined);
  };

  const syncReducedMotion = (): void => {
    if (stopped || !renderSender) return;
    const next = readReducedMotion();
    if (next === reducedMotion) return;
    reducedMotion = next;
    renderSender.setReducedMotion(reducedMotion);
  };

  let motionQuery: MediaQueryList | null = null;
  const onMotionQueryChange = (): void => {
    syncReducedMotion();
  };
  try {
    const mq = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (mq && typeof mq.addEventListener === 'function') {
      motionQuery = mq;
      mq.addEventListener('change', onMotionQueryChange);
    }
  } catch {
    motionQuery = null;
  }

  const onA11ySettings = (ev: Event): void => {
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) {
      syncReducedMotion();
      return;
    }
    const d = rawDetail as Record<string, unknown>;
    const rawPrefs = Object.hasOwn(d, 'preferences') ? d.preferences : undefined;
    const pref =
      rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)
        ? Object.hasOwn(rawPrefs, 'reducedMotion')
          ? (rawPrefs as Record<string, unknown>).reducedMotion
          : undefined
        : undefined;
    if (typeof pref === 'boolean') {
      let mediaReduced = false;
      try {
        mediaReduced = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      } catch {
        mediaReduced = false;
      }
      const next = pref || mediaReduced;
      if (!stopped && renderSender && next !== reducedMotion) {
        reducedMotion = next;
        renderSender.setReducedMotion(reducedMotion);
      }
      return;
    }
    syncReducedMotion();
  };

  const onOpenCairns = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    openComposer();
  };

  doc?.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction);
  doc?.addEventListener(SIGNAL_CAIRNS_READY_EVENT, onReady);
  doc?.addEventListener(A11Y_SETTINGS_EVENT, onA11ySettings);
  doc?.addEventListener('arcward:open-cairns', onOpenCairns);
  win?.addEventListener('keydown', onKeyDown);

  const initialView = app.readCurrentView?.();
  if (initialView) {
    if (isFinitePos(initialView.pos)) {
      lastViewPos = initialView.pos;
      if (spawnAnchor === null) spawnAnchor = { ...initialView.pos };
    }
    if (Number.isFinite(initialView.look[0]) && Number.isFinite(initialView.look[1])) {
      lastViewLook = [initialView.look[0], initialView.look[1]];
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
        lastViewLook = [live.look[0], live.look[1]];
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
    openComposer,
    flush: () => store.flush(),
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      safeCall(offView);
      safeCall(offRingChange);
      if (motionQuery) {
        const mq = motionQuery;
        motionQuery = null;
        safeCall(() => mq.removeEventListener('change', onMotionQueryChange));
      }
      safeCall(() => doc?.removeEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction));
      safeCall(() => doc?.removeEventListener(SIGNAL_CAIRNS_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(A11Y_SETTINGS_EVENT, onA11ySettings));
      safeCall(() => doc?.removeEventListener('arcward:open-cairns', onOpenCairns));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      lapCairn = null;
      groundCache.clear();
      if (renderSender) {
        safeCall(() => renderSender.clear(activeRingKey || undefined));
        if (ownsSender) safeCall(() => renderSender.close());
      }
      safeCall(() =>
        doc?.dispatchEvent(
          new CustomEvent<SignalCairnsPanelDetail>(SIGNAL_CAIRNS_EVENT, {
            detail: { active: false, readView: null },
          }),
        ),
      );
      if (ownsStore) {
        void store
          .flush()
          .catch(() => {})
          .finally(() => {
            safeCall(() => store.dispose());
          });
      } else {
        void store.flush().catch(() => {});
      }
    },
  };
}
