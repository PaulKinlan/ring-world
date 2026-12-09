import { formatAddress } from '@arcward/address';
import {
  absS,
  deltaPosS,
  floorMod,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  clusterPresenceBeacons,
  createDemoPresenceFeed,
  DEFAULT_FOV_RAD,
  isValidPresenceDistanceFilter,
  isValidPresenceVisibility,
  MAX_PRESENCE_CLUSTERS,
  PRESENCE_HEARTBEAT_MIN_S,
  type PresenceDistanceFilter,
  type PresenceFeed,
  type PresenceHeartbeat,
  type PresenceVisibility,
} from '@arcward/sim';
import {
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsActionDetail,
  type SkyArchBeaconsPanelDetail,
  type UiPresenceBeacon,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { sectorOf } from '../world.ts';
import {
  createPresencePrefStore,
  type PresencePrefStore,
  type PresencePrefStoreOptions,
} from './store.ts';

export interface SkyArchBeaconsController {
  readonly feed: PresenceFeed | null;
  toggleOverlay(): void;
  setVisibility(visibility: PresenceVisibility): void;
  setFilter(filter: PresenceDistanceFilter): void;
  stop(): void;
}

export interface AttachSkyArchBeaconsOptions extends PresencePrefStoreOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly prefStore?: PresencePrefStore;
  /** Optional custom `PresenceFeed` factory (e.g. tests or future DO WebSocket adapter). */
  readonly createFeed?: (
    spec: RingSpec,
    rk: string,
    initialVisibility: PresenceVisibility,
  ) => PresenceFeed;
  /** Optional jump handler override (defaults to sim `teleport` in Explore mode). */
  readonly onJump?: (path: string, pos: RingPos) => void;
  /** Whether Explore-mode jump-to-sector is permitted (default `true`). */
  readonly allowJump?: boolean;
}

const RECLUSTER_MOVE_M = 250;
const RECLUSTER_LIVE_INTERVAL_S = 5;

function isFinitePos(pos: RingPos | undefined | null): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(
  look: readonly [number, number] | undefined | null,
): look is readonly [number, number] {
  return (
    Array.isArray(look) && look.length >= 2 && Number.isFinite(look[0]) && Number.isFinite(look[1])
  );
}

function hasValidRingDims(spec: RingSpec | undefined | null): spec is RingSpec {
  return (
    !!spec &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate listener/feed teardown throws so cleanup and updates finish cleanly.
  }
}

function safeSNorm(pos: RingPos, circumferenceM: number): number {
  const rawS = absS(pos);
  if (Number.isFinite(rawS)) {
    const ratio = rawS / circumferenceM;
    if (Number.isFinite(ratio)) return floorMod(ratio, 1);
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(pos.ts0, tilesAround) : 0;
  const fallbackS = wrappedTs0 * TILE_BASE_M + floorMod(pos.s, circumferenceM);
  const ratio = fallbackS / circumferenceM;
  return Number.isFinite(ratio) ? floorMod(ratio, 1) : 0;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'range' &&
      type !== 'button' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'file' &&
      type !== 'image' &&
      type !== 'color' &&
      type !== 'hidden'
    );
  }
  return false;
}

/**
 * Guards `KeyU` against open modal dialogs, typing inputs, modifier/repeat keys, and clean-view
 * mode (`.aw-clean`), matching `docs/tasks/sky-arch-beacons.md`.
 */
export function shouldIgnorePresenceHotkey(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  const pathTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] as EventTarget | undefined) : null;
  if (
    isEditableTarget(pathTarget ?? null) ||
    isEditableTarget(e.target) ||
    isEditableTarget(doc?.activeElement ?? null)
  ) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]') != null) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  return false;
}

/**
 * Main-thread coordinator for `?flags=sky-arch-beacons` (task `sky-arch-beacons`, #170):
 * bridges `PresenceFeed`, float64 clustering, local opt-in privacy preferences (`'stealth'`
 * default), guarded `KeyU` toggle, Explore-mode jump-to-sector, and `SKY_ARCH_BEACONS_EVENT`.
 */
export function attachSkyArchBeacons(
  app: Pick<App, 'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSkyArchBeaconsOptions = {},
): SkyArchBeaconsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const prefStore = opts.prefStore ?? createPresencePrefStore(opts);
  const allowJump = opts.allowJump ?? true;
  const makeFeed =
    opts.createFeed ??
    ((spec: RingSpec, rk: string, vis: PresenceVisibility) =>
      createDemoPresenceFeed(spec, rk, { initialVisibility: vis, initialSimTimeS: lastSimTimeS }));

  const initialPrefs = prefStore.load();
  let visibility: PresenceVisibility = initialPrefs.visibility;
  let filter: PresenceDistanceFilter = initialPrefs.filter;
  let overlayVisible = initialPrefs.overlayVisible;

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let feed: PresenceFeed | null = null;
  let unsubFeed: (() => void) | null = null;
  let heartbeats: readonly PresenceHeartbeat[] = [];
  let lastViewPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let lastClusterPos: RingPos | null = null;
  let lastClusterSimS = Number.NEGATIVE_INFINITY;
  let lastSimTimeS = 0;
  let hasRealSimTime = false;
  let lastPublishSimS = -1_000;
  const usingDemoFeed = opts.createFeed === undefined;

  const currentPose = (): RingPos => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) return live.pos;
    } catch {
      // Fall back to snapshot/cached pose if readLiveView throws.
    }
    try {
      const snap = app.readCurrentView?.();
      if (snap && isFinitePos(snap.pos)) return snap.pos;
    } catch {
      // Fall back to cached pose if readCurrentView throws.
    }
    return lastViewPos;
  };

  const readViewInto = (out: ViewState): boolean => {
    if (stopped || !out || typeof out !== 'object') return false;
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos) && isFiniteLook(live.look)) {
        out.ts0 = live.pos.ts0;
        out.s = live.pos.s;
        out.u = live.pos.u;
        out.h = live.pos.h;
        out.yaw = live.look[0];
        out.pitch = live.look[1];
        out.fovRad = DEFAULT_FOV_RAD;
        out.tick = Number.isFinite(live.tick) ? live.tick : 0;
        out.timeS = lastSimTimeS;
        return true;
      }
    } catch {
      // Fall through to cached snapshot read.
    }
    try {
      const snap = app.readCurrentView?.();
      if (snap && isFinitePos(snap.pos) && isFiniteLook(snap.look)) {
        out.ts0 = snap.pos.ts0;
        out.s = snap.pos.s;
        out.u = snap.pos.u;
        out.h = snap.pos.h;
        out.yaw = snap.look[0];
        out.pitch = snap.look[1];
        out.fovRad = DEFAULT_FOV_RAD;
        out.tick = 0;
        out.timeS = Number.isFinite(snap.timeS) ? snap.timeS : lastSimTimeS;
        return true;
      }
    } catch {
      // Return false when neither live nor snapshot view is readable.
    }
    return false;
  };

  const publishPanel = (): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    if (!spec) {
      safeCall(() =>
        doc.dispatchEvent(
          new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, {
            detail: { active: false },
          }),
        ),
      );
      return;
    }

    const pose = currentPose();
    lastClusterPos = { ts0: pose.ts0, s: pose.s, u: pose.u, h: pose.h };
    lastClusterSimS = lastSimTimeS;

    const clusters =
      overlayVisible && hasValidRingDims(spec)
        ? clusterPresenceBeacons(spec, pose, heartbeats, {
            simTimeS: lastSimTimeS,
            filter,
            maxClusters: MAX_PRESENCE_CLUSTERS,
            // Keep deterministic offline preview beacons alive across long visits / time-of-day jumps;
            // real networked feeds enforce the default 180 s stale TTL.
            ...(usingDemoFeed ? { staleTtlS: Number.POSITIVE_INFINITY } : {}),
          })
        : [];

    let totalExplorers = 0;
    for (let i = 0; i < heartbeats.length; i++) {
      const hb = heartbeats[i];
      if (!hb) continue;
      totalExplorers +=
        hb.count !== undefined && Number.isFinite(hb.count) ? Math.max(1, Math.floor(hb.count)) : 1;
    }

    const beacons: UiPresenceBeacon[] = clusters.map((c) => ({
      id: c.id,
      sector: c.sector,
      count: c.count,
      repPos: c.repPos,
      phiRad: c.phiRad,
      chordDistanceM: c.chordDistanceM,
      isOverheadArch: c.isOverheadArch,
      primaryActivity: c.primaryActivity,
      hasRally: c.hasRally,
      canJump: allowJump,
    }));

    const detail: SkyArchBeaconsPanelDetail = {
      active: true,
      overlayVisible,
      visibility,
      filter,
      beacons,
      totalExplorers,
      readView: readViewInto,
    };
    safeCall(() =>
      doc.dispatchEvent(
        new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, { detail }),
      ),
    );
  };

  const maybePublishLocalHeartbeat = (pos: RingPos, simTimeS: number): void => {
    if (stopped || !hasValidRingDims(activeSpec) || !feed || visibility === 'stealth') return;
    if (!isFinitePos(pos)) return;
    const safeTimeS = Number.isFinite(simTimeS) ? simTimeS : lastSimTimeS;
    const dt = safeTimeS - lastPublishSimS;
    if (dt >= 0 && dt < PRESENCE_HEARTBEAT_MIN_S) return;
    const sNorm = safeSNorm(pos, activeSpec.circumferenceM);
    const halfWidth = activeSpec.widthM * 0.5;
    const rawU = halfWidth > 0 ? pos.u / halfWidth : 0;
    const uNorm = Number.isFinite(rawU) ? Math.min(1, Math.max(-1, rawU)) : 0;
    const sectorPos = Number.isFinite(absS(pos))
      ? pos
      : { ts0: 0, s: sNorm * activeSpec.circumferenceM, u: pos.u, h: pos.h };
    try {
      const sec = sectorOf(activeSpec, sectorPos);
      lastPublishSimS = safeTimeS;
      feed.publishHeartbeat({
        sector: sec.sector,
        sNorm,
        uNorm,
        activity: 'walking',
        updatedSimS: safeTimeS,
      });
    } catch {
      // Isolate sector/feed publish errors so sim view updates never fail.
    }
  };

  const detachFeed = (): void => {
    const prevUnsub = unsubFeed;
    unsubFeed = null;
    safeCall(prevUnsub);
    const prevFeed = feed;
    feed = null;
    safeCall(() => prevFeed?.dispose());
  };

  const bindSpec = (spec: RingSpec): void => {
    detachFeed();

    activeSpec = spec;
    heartbeats = [];
    lastClusterPos = null;
    lastClusterSimS = Number.NEGATIVE_INFINITY;
    hasRealSimTime = false;
    lastPublishSimS = -1_000;
    let nextFeed: PresenceFeed | null = null;
    try {
      const rk = ringKey(spec);
      nextFeed = makeFeed(spec, rk, visibility);
      feed = nextFeed;
      unsubFeed = nextFeed.subscribe((next) => {
        if (stopped || feed !== nextFeed) return;
        heartbeats = Array.isArray(next) ? next : [];
        publishPanel();
      });
    } catch {
      if (feed === nextFeed) {
        safeCall(() => nextFeed?.dispose());
        feed = null;
      }
      unsubFeed = null;
    }
    publishPanel();
  };

  const setOverlayVisible = (next: boolean): void => {
    const nextVisible = Boolean(next);
    if (stopped || nextVisible === overlayVisible) return;
    overlayVisible = nextVisible;
    prefStore.save({ visibility, filter, overlayVisible });
    obs.count('presence.toggle', 1);
    obs.event('presence.toggle', { visible: overlayVisible });
    publishPanel();
  };

  const setVisibility = (next: PresenceVisibility): void => {
    if (stopped || !isValidPresenceVisibility(next) || next === visibility) return;
    visibility = next;
    prefStore.save({ visibility, filter, overlayVisible });
    safeCall(() => feed?.setVisibility(next));
    if (next !== 'stealth') {
      lastPublishSimS = -1_000;
      maybePublishLocalHeartbeat(currentPose(), lastSimTimeS);
    }
    publishPanel();
  };

  const setFilter = (next: PresenceDistanceFilter): void => {
    if (stopped || !isValidPresenceDistanceFilter(next) || next === filter) return;
    filter = next;
    prefStore.save({ visibility, filter, overlayVisible });
    obs.count('presence.filter', 1);
    obs.event('presence.filter', { filter });
    publishPanel();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m || !isFinitePos(m.pos)) return;
    lastViewPos = m.pos;
    let needsRecluster = false;
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      if (!hasRealSimTime) {
        hasRealSimTime = true;
        needsRecluster = true;
      } else if (
        !usingDemoFeed &&
        (lastSimTimeS < lastClusterSimS ||
          lastSimTimeS - lastClusterSimS >= RECLUSTER_LIVE_INTERVAL_S)
      ) {
        needsRecluster = true;
      }
    }
    if (!needsRecluster && hasValidRingDims(activeSpec)) {
      if (lastClusterPos === null) {
        needsRecluster = true;
      } else {
        const ds = deltaPosS(lastClusterPos, m.pos, activeSpec.circumferenceM);
        const du = m.pos.u - lastClusterPos.u;
        if (
          !Number.isFinite(ds) ||
          !Number.isFinite(du) ||
          Math.hypot(ds, du) >= RECLUSTER_MOVE_M
        ) {
          needsRecluster = true;
        }
      }
    }
    if (needsRecluster) {
      publishPanel();
    }
    maybePublishLocalHeartbeat(m.pos, lastSimTimeS);
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped || !next || typeof next !== 'object' || Array.isArray(next)) return;
    if (isFinitePos(next.spawn)) lastViewPos = next.spawn;
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    if (next.spec) {
      bindSpec(next.spec);
    } else {
      detachFeed();
      activeSpec = undefined;
      heartbeats = [];
      lastClusterPos = null;
      lastClusterSimS = Number.NEGATIVE_INFINITY;
      hasRealSimTime = false;
      publishPanel();
    }
  });

  const onAction = (evt: Event): void => {
    if (stopped) return;
    const detail = (evt as CustomEvent<SkyArchBeaconsActionDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    switch (detail.type) {
      case 'ready':
        publishPanel();
        return;
      case 'toggleOverlay':
        if (typeof detail.visible === 'boolean') setOverlayVisible(detail.visible);
        return;
      case 'setVisibility':
        if (isValidPresenceVisibility(detail.visibility)) setVisibility(detail.visibility);
        return;
      case 'setFilter':
        if (isValidPresenceDistanceFilter(detail.filter)) setFilter(detail.filter);
        return;
      case 'jump': {
        if (!allowJump || !activeSpec || !isFinitePos(detail.repPos)) return;
        const path = formatAddress({
          ring: activeSpec.name,
          overrides: app.address?.overrides ?? {},
          sector: typeof detail.sector === 'string' ? detail.sector : undefined,
          flags: app.address?.flags ?? [],
        });
        // Privacy-safe aggregate telemetry only: never log coordinates or tags.
        obs.count('presence.jump', 1);
        obs.event('presence.jump', { isArch: Boolean(detail.isOverheadArch) });
        lastClusterPos = null;
        if (opts.onJump) {
          safeCall(() => opts.onJump?.(path, detail.repPos));
        } else {
          safeCall(() =>
            app.sim?.send({
              v: PROTOCOL_VERSION,
              type: 'teleport',
              pos: detail.repPos,
              look: [0, 0],
            }),
          );
          // Sector centroids have unresolved elevation (`h = 0`); follow with a ground hop so the
          // player lands safely on dry walkable ground (or fly mode above water) and emits `view`.
          safeCall(() =>
            app.sim?.send({
              v: PROTOCOL_VERSION,
              type: 'debugHop',
              kind: 'ground',
            }),
          );
        }
        return;
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !e || e.code !== 'KeyU') return;
    if (shouldIgnorePresenceHotkey(e, doc)) return;
    e.preventDefault();
    setOverlayVisible(!overlayVisible);
  };

  doc?.addEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction);
  win?.addEventListener('keydown', onKeyDown);

  try {
    const initialView = app.readCurrentView?.();
    if (initialView) {
      if (isFinitePos(initialView.pos)) lastViewPos = initialView.pos;
      if (Number.isFinite(initialView.timeS)) lastSimTimeS = initialView.timeS;
    } else {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) lastViewPos = live.pos;
    }
  } catch {
    // Keep default zero view fallback if initial view read throws.
  }

  if (activeSpec) {
    bindSpec(activeSpec);
  }

  return {
    get feed() {
      return feed;
    },
    toggleOverlay: () => setOverlayVisible(!overlayVisible),
    setVisibility,
    setFilter,
    stop() {
      if (stopped) return;
      stopped = true;
      lastClusterPos = null;
      safeCall(offView);
      safeCall(offRingChange);
      detachFeed();
      safeCall(() => doc?.removeEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() =>
        doc?.dispatchEvent(
          new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, {
            detail: { active: false },
          }),
        ),
      );
    },
  };
}
