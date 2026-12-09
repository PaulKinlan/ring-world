// Runtime controller for `?flags=waypoints` (Ring-Address Waypoints & Live Azimuth/Bearing Compass).
import { floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  addUserWaypoint,
  computeWaypointBearing,
  curatedRingLandmarks,
  loadUserWaypoints,
  type RingWaypoint,
  removeUserWaypoint,
  ringCardinalLabel,
  type StorageLike,
  saveUserWaypoints,
  shouldIgnoreWaypointHotkey,
  type TravelSpeedProfile,
  WAYPOINT_CYCLE_KEY,
  WAYPOINT_DROP_KEY,
  type WaypointBearing,
  waypointSharePath,
} from './state.ts';
import { createWaypointsUi, type WaypointsUi } from './ui.ts';

export const WAYPOINTS_EVENT = 'arcward:waypoints';

const TWO_PI = 2 * Math.PI;
const RAD_TO_DEG = 180 / Math.PI;

export interface WaypointsSnapshot {
  readonly open: boolean;
  readonly activeId: string;
  readonly profile: TravelSpeedProfile;
  readonly landmarks: readonly RingWaypoint[];
  readonly userPins: readonly RingWaypoint[];
  readonly bearing: WaypointBearing | null;
}

export interface WaypointsController {
  readonly snapshot: WaypointsSnapshot;
  setOpen(open: boolean): void;
  select(id: string): boolean;
  cycleNext(): string;
  dropPinAtCurrentView(label?: string): RingWaypoint | null;
  deletePin(id: string): boolean;
  setProfile(profile: TravelSpeedProfile): void;
  copyShareLink(id?: string): Promise<string | null>;
  stop(): void;
}

export interface AttachWaypointsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: StorageLike | null;
  readonly copyText?: (text: string) => Promise<void>;
  readonly mountUi?: boolean;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from compass & waypoint navigation.
  }
}

function readPose(
  app: App,
  fallbackMode: TravelSpeedProfile,
): { pos: RingPos; yawRad: number; timeS: number; mode: TravelSpeedProfile } {
  try {
    const live = app.readLiveView?.();
    const cur = app.readCurrentView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
    const look = live?.look ?? cur?.look ?? [0, 0];
    const yawRad = Array.isArray(look) && Number.isFinite(look[0]) ? look[0] : 0;
    const timeS = cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const mode = cur?.mode === 'fly' && fallbackMode === 'walk' ? 'flycycle' : fallbackMode;
    return { pos, yawRad, timeS, mode };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 2 }, yawRad: 0, timeS: 0, mode: fallbackMode };
  }
}

/** Attaches the `?flags=waypoints` compass strip, landmark catalog, and pin controller cleanly to `app`. */
export function attachWaypoints(app: App, opts: AttachWaypointsOptions = {}): WaypointsController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountUi = safeOpts.mountUi ?? true;

  let currentSpec: RingSpec | undefined = app?.spec;
  let open = false;
  let profile: TravelSpeedProfile = 'walk';
  let landmarks: readonly RingWaypoint[] = currentSpec ? curatedRingLandmarks(currentSpec) : [];
  let userPins: readonly RingWaypoint[] = currentSpec
    ? loadUserWaypoints(currentSpec.name, safeOpts.storage)
    : [];
  let activeId: string = userPins[0]?.id ?? landmarks[0]?.id ?? '';
  let pinSeq = userPins.length + 1;
  let stopped = false;

  const allWaypoints = (): readonly RingWaypoint[] => [...userPins, ...landmarks];

  const computeSnapshot = (): WaypointsSnapshot => {
    const list = allWaypoints();
    const selected = list.find((w) => w.id === activeId) ?? list[0] ?? null;
    if (selected && selected.id !== activeId) activeId = selected.id;
    const pose = readPose(app, profile);
    const bearing =
      currentSpec && selected
        ? computeWaypointBearing(currentSpec, pose.pos, pose.yawRad, selected, pose.mode)
        : null;
    return {
      open,
      activeId,
      profile,
      landmarks,
      userPins,
      bearing,
    };
  };

  let snap = computeSnapshot();
  let ui: WaypointsUi | null = null;

  const emitSnapshot = (): void => {
    if (stopped) return;
    snap = computeSnapshot();
    const pose = readPose(app, profile);
    const headingDeg = floorMod(pose.yawRad, TWO_PI) * RAD_TO_DEG;
    ui?.sync({
      open: snap.open,
      headingDeg,
      cardinal: ringCardinalLabel(headingDeg),
      activeBearing: snap.bearing,
      waypoints: allWaypoints(),
      activeId: snap.activeId,
      profile: snap.profile,
    });
    if (doc && typeof doc.dispatchEvent === 'function') {
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent(WAYPOINTS_EVENT, { detail: snap }));
        } else {
          doc.dispatchEvent({ type: WAYPOINTS_EVENT, detail: snap } as unknown as Event);
        }
      } catch {
        // Isolate DOM listener exceptions.
      }
    }
  };

  const select = (id: string): boolean => {
    if (stopped) return false;
    const found = allWaypoints().find((w) => w.id === id);
    if (!found) return false;
    activeId = found.id;
    emitSnapshot();
    safeObsEvent('waypoints.select', { id: found.id, kind: found.kind });
    return true;
  };

  const cycleNext = (): string => {
    if (stopped) return activeId;
    const list = allWaypoints();
    if (list.length === 0) return '';
    const idx = list.findIndex((w) => w.id === activeId);
    const next = list[(idx + 1) % list.length] ?? list[0];
    if (next) {
      activeId = next.id;
      emitSnapshot();
      ui?.setStatus(`Target: ${next.label}`);
      safeObsEvent('waypoints.cycle', { id: next.id });
      return next.id;
    }
    return activeId;
  };

  const dropPinAtCurrentView = (label?: string): RingWaypoint | null => {
    if (stopped || !currentSpec) return null;
    const pose = readPose(app, profile);
    const nextList = addUserWaypoint(
      userPins,
      label ?? `Pin ${pinSeq}`,
      pose.pos,
      pinSeq++,
      'Marked at current Ring Address',
    );
    const created = nextList[nextList.length - 1] ?? null;
    userPins = nextList;
    if (created) activeId = created.id;
    saveUserWaypoints(currentSpec.name, userPins, safeOpts.storage);
    emitSnapshot();
    if (created) {
      ui?.setStatus(`Pinned "${created.label}"`);
      safeObsEvent('waypoints.pin.drop', { count: userPins.length });
    }
    return created;
  };

  const deletePin = (id: string): boolean => {
    if (stopped || !currentSpec) return false;
    const next = removeUserWaypoint(userPins, id);
    if (next.length === userPins.length) return false;
    userPins = next;
    saveUserWaypoints(currentSpec.name, userPins, safeOpts.storage);
    emitSnapshot();
    ui?.setStatus('Removed pin');
    return true;
  };

  const copyShareLink = async (id = activeId): Promise<string | null> => {
    if (stopped || !currentSpec) return null;
    const target = allWaypoints().find((w) => w.id === id);
    if (!target) return null;
    const pose = readPose(app, profile);
    const path = waypointSharePath(currentSpec, app.address, target, pose.timeS);
    const fullUrl =
      typeof win?.location?.origin === 'string' && win.location.origin
        ? `${win.location.origin}${path}`
        : path;
    const copyFn =
      safeOpts.copyText ??
      (typeof navigator !== 'undefined' && navigator.clipboard?.writeText
        ? (text: string) => navigator.clipboard.writeText(text)
        : undefined);
    if (typeof copyFn === 'function') {
      try {
        await copyFn(fullUrl);
        if (!stopped) ui?.setStatus(`Copied link for ${target.label}`);
      } catch {
        if (!stopped) ui?.setStatus(`Share path: ${path}`);
      }
    } else if (!stopped) {
      ui?.setStatus(`Share path: ${path}`);
    }
    return fullUrl;
  };

  if (mountUi && doc && typeof doc.createElement === 'function') {
    ui = createWaypointsUi(doc, {
      onToggleOpen: () => {
        if (stopped) return;
        open = !open;
        emitSnapshot();
      },
      onSelect: (id) => {
        select(id);
      },
      onDropPin: () => {
        dropPinAtCurrentView();
      },
      onCycleNext: () => {
        cycleNext();
      },
      onCopyLink: (id) => {
        void copyShareLink(id);
      },
      onDeletePin: (id) => {
        deletePin(id);
      },
      onSetProfile: (nextProfile) => {
        if (stopped) return;
        profile = nextProfile;
        emitSnapshot();
      },
    });
  }

  emitSnapshot();

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    if (!shouldIgnoreWaypointHotkey(ke, doc, WAYPOINT_DROP_KEY)) {
      ke.preventDefault?.();
      dropPinAtCurrentView();
      return;
    }
    if (!shouldIgnoreWaypointHotkey(ke, doc, WAYPOINT_CYCLE_KEY)) {
      ke.preventDefault?.();
      cycleNext();
    }
  };
  win?.addEventListener?.('keydown', onKeyDown);

  let offView: (() => void) | undefined;
  try {
    offView = app?.sim?.on?.('view', (m) => {
      if (stopped || !m || typeof m !== 'object') return;
      emitSnapshot();
    });
  } catch {
    offView = undefined;
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || !next.spec) return;
      currentSpec = next.spec;
      landmarks = curatedRingLandmarks(next.spec);
      userPins = loadUserWaypoints(next.spec.name, safeOpts.storage);
      pinSeq = userPins.length + 1;
      activeId = userPins[0]?.id ?? landmarks[0]?.id ?? '';
      emitSnapshot();
    });
  } catch {
    offRing = undefined;
  }

  return {
    get snapshot() {
      return snap;
    },
    setOpen(nextOpen: boolean) {
      if (stopped) return;
      open = Boolean(nextOpen);
      emitSnapshot();
    },
    select,
    cycleNext,
    dropPinAtCurrentView,
    deletePin,
    setProfile(nextProfile: TravelSpeedProfile) {
      if (stopped) return;
      profile = nextProfile;
      emitSnapshot();
    },
    copyShareLink,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        win?.removeEventListener?.('keydown', onKeyDown);
      } catch {
        // Ignore teardown listener removal errors.
      }
      try {
        offView?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      ui?.dispose();
      ui = null;
    },
  };
}
