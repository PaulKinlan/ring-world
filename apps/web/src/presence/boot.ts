import { formatAddress } from '@arcward/address';
import {
  absS,
  deltaPosS,
  floorMod,
  type RingPos,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  clusterPresenceBeacons,
  createDemoPresenceFeed,
  DEFAULT_FOV_RAD,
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
 * Guards `KeyU` against open modal dialogs, typing inputs, modifier/repeat keys, and clean-view
 * mode (`.aw-clean`), matching `docs/tasks/sky-arch-beacons.md`.
 */
export function shouldIgnorePresenceHotkey(e: KeyboardEvent, doc: Document): boolean {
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
    const live = app.readLiveView();
    if (live && isFinitePos(live.pos)) return live.pos;
    const snap = app.readCurrentView?.();
    if (snap && isFinitePos(snap.pos)) return snap.pos;
    return lastViewPos;
  };

  const readViewInto = (out: ViewState): boolean => {
    if (stopped) return false;
    const live = app.readLiveView();
    if (
      live &&
      isFinitePos(live.pos) &&
      Number.isFinite(live.look[0]) &&
      Number.isFinite(live.look[1])
    ) {
      out.ts0 = live.pos.ts0;
      out.s = live.pos.s;
      out.u = live.pos.u;
      out.h = live.pos.h;
      out.yaw = live.look[0];
      out.pitch = live.look[1];
      out.fovRad = DEFAULT_FOV_RAD;
      out.tick = live.tick;
      out.timeS = lastSimTimeS;
      return true;
    }
    const snap = app.readCurrentView?.();
    if (
      snap &&
      isFinitePos(snap.pos) &&
      Number.isFinite(snap.look[0]) &&
      Number.isFinite(snap.look[1])
    ) {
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
    return false;
  };

  const publishPanel = (): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    if (!spec) {
      doc.dispatchEvent(
        new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, {
          detail: { active: false },
        }),
      );
      return;
    }

    const pose = currentPose();
    lastClusterPos = { ts0: pose.ts0, s: pose.s, u: pose.u, h: pose.h };
    lastClusterSimS = lastSimTimeS;

    const clusters = overlayVisible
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
    doc.dispatchEvent(
      new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, { detail }),
    );
  };

  const maybePublishLocalHeartbeat = (pos: RingPos, simTimeS: number): void => {
    if (stopped || !activeSpec || !feed || visibility === 'stealth') return;
    if (simTimeS - lastPublishSimS < PRESENCE_HEARTBEAT_MIN_S) return;
    lastPublishSimS = simTimeS;
    const sec = sectorOf(activeSpec, pos);
    const sNorm = floorMod(absS(pos) / activeSpec.circumferenceM, 1);
    const uNorm = Math.min(1, Math.max(-1, pos.u / (activeSpec.widthM * 0.5)));
    feed.publishHeartbeat({
      sector: sec.sector,
      sNorm,
      uNorm,
      activity: 'walking',
      updatedSimS: simTimeS,
    });
  };

  const bindSpec = (spec: RingSpec): void => {
    unsubFeed?.();
    unsubFeed = null;
    feed?.dispose();
    feed = null;

    activeSpec = spec;
    heartbeats = [];
    lastClusterPos = null;
    lastClusterSimS = Number.NEGATIVE_INFINITY;
    lastPublishSimS = -1_000;
    feed = makeFeed(spec, ringKey(spec), visibility);
    unsubFeed = feed.subscribe((next) => {
      if (stopped) return;
      heartbeats = next;
      publishPanel();
    });
    publishPanel();
  };

  const setOverlayVisible = (next: boolean): void => {
    if (stopped || next === overlayVisible) return;
    overlayVisible = next;
    prefStore.save({ visibility, filter, overlayVisible });
    obs.count('presence.toggle', 1);
    obs.event('presence.toggle', { visible: overlayVisible });
    publishPanel();
  };

  const setVisibility = (next: PresenceVisibility): void => {
    if (stopped || next === visibility) return;
    visibility = next;
    prefStore.save({ visibility, filter, overlayVisible });
    feed?.setVisibility(next);
    if (next !== 'stealth') {
      lastPublishSimS = -1_000;
      maybePublishLocalHeartbeat(currentPose(), lastSimTimeS);
    }
    publishPanel();
  };

  const setFilter = (next: PresenceDistanceFilter): void => {
    if (stopped || next === filter) return;
    filter = next;
    prefStore.save({ visibility, filter, overlayVisible });
    obs.count('presence.filter', 1);
    obs.event('presence.filter', { filter });
    publishPanel();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !isFinitePos(m.pos)) return;
    lastViewPos = m.pos;
    let needsRecluster = false;
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      if (!hasRealSimTime) {
        hasRealSimTime = true;
        needsRecluster = true;
      } else if (!usingDemoFeed && lastSimTimeS - lastClusterSimS >= RECLUSTER_LIVE_INTERVAL_S) {
        needsRecluster = true;
      }
    }
    if (!needsRecluster && activeSpec) {
      if (lastClusterPos === null) {
        needsRecluster = true;
      } else {
        const ds = deltaPosS(lastClusterPos, m.pos, activeSpec.circumferenceM);
        const du = m.pos.u - lastClusterPos.u;
        if (ds * ds + du * du >= RECLUSTER_MOVE_M * RECLUSTER_MOVE_M) {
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
    if (stopped) return;
    lastViewPos = next.spawn;
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    bindSpec(next.spec);
  });

  const onAction = (evt: Event): void => {
    if (stopped) return;
    const detail = (evt as CustomEvent<SkyArchBeaconsActionDetail | undefined>).detail;
    if (!detail) return;
    switch (detail.type) {
      case 'ready':
        publishPanel();
        return;
      case 'toggleOverlay':
        setOverlayVisible(detail.visible);
        return;
      case 'setVisibility':
        setVisibility(detail.visibility);
        return;
      case 'setFilter':
        setFilter(detail.filter);
        return;
      case 'jump': {
        if (!allowJump || !activeSpec || !isFinitePos(detail.repPos)) return;
        const path = formatAddress({
          ring: activeSpec.name,
          overrides: app.address.overrides,
          sector: detail.sector,
          flags: app.address.flags,
        });
        // Privacy-safe aggregate telemetry only: never log coordinates or tags.
        obs.count('presence.jump', 1);
        obs.event('presence.jump', { isArch: detail.isOverheadArch });
        lastClusterPos = null;
        if (opts.onJump) {
          opts.onJump(path, detail.repPos);
        } else {
          app.sim?.send({
            v: 1,
            type: 'teleport',
            pos: detail.repPos,
            look: [0, 0],
          });
          // Sector centroids have unresolved elevation (`h = 0`); follow with a ground hop so the
          // player lands safely on dry walkable ground (or fly mode above water) and emits `view`.
          app.sim?.send({
            v: 1,
            type: 'debugHop',
            kind: 'ground',
          });
        }
        return;
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyU') return;
    if (shouldIgnorePresenceHotkey(e, doc)) return;
    e.preventDefault();
    setOverlayVisible(!overlayVisible);
  };

  doc?.addEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction);
  win?.addEventListener('keydown', onKeyDown);

  const initialView = app.readCurrentView?.();
  if (initialView) {
    lastViewPos = initialView.pos;
    if (Number.isFinite(initialView.timeS)) lastSimTimeS = initialView.timeS;
  } else {
    const live = app.readLiveView();
    if (live) lastViewPos = live.pos;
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
      offView?.();
      offRingChange?.();
      unsubFeed?.();
      unsubFeed = null;
      feed?.dispose();
      feed = null;
      doc?.removeEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction);
      win?.removeEventListener('keydown', onKeyDown);
      doc?.dispatchEvent(
        new CustomEvent<SkyArchBeaconsPanelDetail>(SKY_ARCH_BEACONS_EVENT, {
          detail: { active: false },
        }),
      );
    },
  };
}
