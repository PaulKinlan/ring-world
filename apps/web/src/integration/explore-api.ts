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
import type { UiApi, UiHandle, UiRing, UiState } from '@arcward/ui';
import type { App } from '../app.ts';
import { sectorCounts } from '../world.ts';

export const EXPLORE_FLAG = 'ui-atlas-and-waypoints';
/** Matches `DEFAULT_FOV_RAD` in `@arcward/sim` (`packages/sim/src/core/world.ts`), inlined to keep `@arcward/sim` off the cold-boot main thread. */
export const EXPLORE_DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));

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
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return 0;
  }
  try {
    const { along, maxAbsJ } = sectorCounts(spec);
    return along * (2 * maxAbsJ + 1);
  } catch {
    return 0;
  }
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function writePose(
  out: ViewState,
  tick: number,
  pos: RingPos,
  yaw: number,
  pitch: number,
): boolean {
  if (
    !out ||
    typeof out !== 'object' ||
    Array.isArray(out) ||
    !Number.isFinite(tick) ||
    !isFinitePos(pos) ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch)
  ) {
    return false;
  }
  out.tick = tick;
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  out.yaw = yaw;
  out.pitch = pitch;
  out.fovRad = EXPLORE_DEFAULT_FOV_RAD;
  return true;
}

export function createExploreBinding(app: ExploreApp, spec: RingSpec): ExploreUiBinding {
  if (!Array.isArray(app?.flags) || !app.flags.includes(EXPLORE_FLAG)) return NOOP_BINDING;

  let mounted: Pick<UiHandle, 'update'> | null = null;
  let disposed = false;
  let pendingAtlas: AtlasSnapshot | undefined;
  let pendingDiscovery: AtlasEntry | undefined;

  let hasFallbackView = false;
  let fallbackTick = 0;
  const fallbackPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let fallbackYaw = 0;
  let fallbackPitch = 0;

  const offAtlas = app.sim?.on('atlas', (m) => {
    if (disposed || !m?.snapshot) return;
    if (mounted) {
      try {
        mounted.update({ atlas: m.snapshot });
      } catch {
        // Isolate overlay update throws.
      }
    } else {
      pendingAtlas = m.snapshot;
    }
  });
  const offDiscovery = app.sim?.on('discovery', (m) => {
    if (disposed || !m?.entry) return;
    if (mounted) {
      try {
        mounted.update({ latestDiscovery: m.entry });
      } catch {
        // Isolate overlay update throws.
      }
    } else {
      pendingDiscovery = m.entry;
    }
  });
  const offView = app.sim?.on('view', (m) => {
    if (
      disposed ||
      !m ||
      !isFinitePos(m.pos) ||
      !Array.isArray(m.look) ||
      !Number.isFinite(m.look[0]) ||
      !Number.isFinite(m.look[1])
    ) {
      return;
    }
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
      if (disposed || !waypoint || typeof waypoint !== 'object' || !isFinitePos(waypoint.pos)) {
        return;
      }
      try {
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
      } catch {
        // Isolate closed sim channel.
      }
    },
    clearWaypoint(id) {
      if (disposed || !Number.isFinite(id)) return;
      try {
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'clearWaypoint', id });
      } catch {
        // Isolate closed sim channel.
      }
    },
    readViewSnapshot(out) {
      if (disposed) return false;
      let live: ReturnType<ExploreApp['readLiveView']> | null | undefined;
      try {
        live = app.readLiveView?.();
      } catch {
        live = null;
      }
      if (
        live != null &&
        Array.isArray(live.look) &&
        writePose(out, live.tick, live.pos, live.look[0], live.look[1])
      ) {
        return true;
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
      circumferenceM:
        Number.isFinite(spec?.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 0,
      totalSectors: totalRingSectors(spec),
    },
    initialState() {
      const init: Pick<UiState, 'atlas' | 'latestDiscovery'> = {};
      if (pendingAtlas !== undefined) init.atlas = pendingAtlas;
      if (pendingDiscovery !== undefined) init.latestDiscovery = pendingDiscovery;
      return init;
    },
    attach(ui) {
      if (disposed) return;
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
      for (const unsub of [offAtlas, offDiscovery, offView]) {
        try {
          unsub?.();
        } catch {
          // Ensure all remaining sim listeners tear down even if one throws.
        }
      }
    },
  };
}
