// Task ui-atlas-and-waypoints (#473): connects the overlay's explore HUD (named survey
// readout + Mark action, projected waypoint markers, discovery toast and atlas panel) to
// the sim worker channel and shared per-tick ViewSnapshot behind `?flags=ui-atlas-and-waypoints`.
// Subscribes synchronously so an initial restored `atlas` snapshot emitted before the
// lazy `@arcward/ui` chunk finishes loading is buffered instead of dropped.
import {
  type AtlasEntry,
  type AtlasSnapshot,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { UiApi, UiHandle, UiRing, UiState } from '@arcward/ui';
import type { App } from '../app.ts';
import { sectorCounts } from '../world.ts';

export const EXPLORE_FLAG = 'ui-atlas-and-waypoints';

type ExploreApp = Pick<App, 'flags' | 'sim' | 'readLiveView'>;
type ExploreApi = Pick<UiApi, 'explore' | 'setWaypoint' | 'clearWaypoint' | 'readViewSnapshot'>;
type ExploreRing = Pick<UiRing, 'circumferenceM' | 'totalSectors'>;

export interface ExploreUiBinding {
  readonly enabled: boolean;
  readonly api: ExploreApi;
  readonly ring: ExploreRing;
  /** Supplies any buffered `atlas` / `latestDiscovery` received prior to `mountUi`. */
  initialState(): Pick<UiState, 'atlas' | 'latestDiscovery'>;
  /** Streams subsequent `atlas` and `discovery` sim messages straight into the mounted overlay. */
  attach(ui: Pick<UiHandle, 'update'>): void;
  /** Tears down all sim listeners registered by this binding. */
  dispose(): void;
}

const NOOP_BINDING: ExploreUiBinding = {
  enabled: false,
  api: {},
  ring: {},
  initialState: () => ({}),
  attach: () => {},
  dispose: () => {},
};

/** Total addressable sectors across the ring, matching `world.ts`'s sector grid caps. */
export function totalRingSectors(spec: RingSpec): number {
  if (!spec) return 0;
  const { along, maxAbsJ } = sectorCounts(spec);
  return along * (2 * maxAbsJ + 1);
}

function isFinitePose(pos: RingPos | null | undefined, yaw: number, pitch: number): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h) &&
    Number.isFinite(yaw) &&
    Number.isFinite(pitch)
  );
}

function writePose(
  out: ViewState,
  tick: number,
  pos: RingPos,
  yaw: number,
  pitch: number,
): boolean {
  if (!out || !isFinitePose(pos, yaw, pitch)) return false;
  out.tick = Number.isFinite(tick) ? tick : 0;
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  out.yaw = yaw;
  out.pitch = pitch;
  out.fovRad = DEFAULT_FOV_RAD;
  return true;
}

export function createExploreBinding(app: ExploreApp, spec: RingSpec): ExploreUiBinding {
  if (!app || !Array.isArray(app.flags) || !app.flags.includes(EXPLORE_FLAG) || !spec) {
    return NOOP_BINDING;
  }

  let mounted: Pick<UiHandle, 'update'> | null = null;
  let disposed = false;
  let pendingAtlas: AtlasSnapshot | undefined;
  let pendingDiscovery: AtlasEntry | undefined;

  let hasFallbackView = false;
  let fallbackTick = 0;
  const fallbackPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let fallbackYaw = 0;
  let fallbackPitch = 0;

  const safeUpdate = (patch: Partial<UiState>) => {
    if (!mounted) return;
    try {
      mounted.update(patch);
    } catch {
      // Isolate UI callback errors from the sim message loop.
    }
  };

  const offAtlas = app.sim?.on('atlas', (m) => {
    if (disposed || !m) return;
    if (mounted) {
      safeUpdate({ atlas: m.snapshot });
    } else {
      pendingAtlas = m.snapshot;
    }
  });
  const offDiscovery = app.sim?.on('discovery', (m) => {
    if (disposed || !m) return;
    if (mounted) {
      safeUpdate({ latestDiscovery: m.entry });
    } else {
      pendingDiscovery = m.entry;
    }
  });
  const offView = app.sim?.on('view', (m) => {
    if (disposed || !m?.pos || !Array.isArray(m.look)) return;
    if (!isFinitePose(m.pos, m.look[0], m.look[1])) return;
    hasFallbackView = true;
    fallbackTick += 1;
    fallbackPos.ts0 = m.pos.ts0;
    fallbackPos.s = m.pos.s;
    fallbackPos.u = m.pos.u;
    fallbackPos.h = m.pos.h;
    fallbackYaw = m.look[0];
    fallbackPitch = m.look[1];
  });

  const api: ExploreApi = {
    explore: true,
    setWaypoint(waypoint) {
      if (!waypoint?.pos) return;
      app.sim?.send(
        waypoint.feature !== undefined
          ? {
              v: PROTOCOL_VERSION,
              type: 'setWaypoint',
              pos: waypoint.pos,
              label: waypoint.label,
              feature: waypoint.feature,
            }
          : {
              v: PROTOCOL_VERSION,
              type: 'setWaypoint',
              pos: waypoint.pos,
              label: waypoint.label,
            },
      );
    },
    clearWaypoint(id) {
      if (typeof id !== 'number' || !Number.isFinite(id)) return;
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'clearWaypoint', id });
    },
    readViewSnapshot(out) {
      if (!out) return false;
      let live: ReturnType<ExploreApp['readLiveView']> = null;
      try {
        live = typeof app.readLiveView === 'function' ? app.readLiveView() : null;
      } catch {
        live = null;
      }
      if (live?.pos && Array.isArray(live.look)) {
        if (writePose(out, live.tick, live.pos, live.look[0], live.look[1])) return true;
      }
      if (hasFallbackView) {
        return writePose(out, fallbackTick, fallbackPos, fallbackYaw, fallbackPitch);
      }
      return false;
    },
  };

  return {
    enabled: true,
    api,
    ring: {
      circumferenceM: Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0,
      totalSectors: totalRingSectors(spec),
    },
    initialState() {
      const init: Pick<UiState, 'atlas' | 'latestDiscovery'> = {};
      if (pendingAtlas !== undefined) init.atlas = pendingAtlas;
      if (pendingDiscovery !== undefined) init.latestDiscovery = pendingDiscovery;
      return init;
    },
    attach(ui) {
      if (disposed || !ui) return;
      mounted = ui;
      pendingAtlas = undefined;
      pendingDiscovery = undefined;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mounted = null;
      pendingAtlas = undefined;
      pendingDiscovery = undefined;
      for (const off of [offAtlas, offDiscovery, offView]) {
        try {
          off?.();
        } catch {
          // Isolate teardown errors so every listener unsubscribes.
        }
      }
    },
  };
}
