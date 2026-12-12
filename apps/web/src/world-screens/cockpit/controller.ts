// Runtime controller for `web-world-screen-cockpit` (#4901, design 44: Screens in the world):
// Mounts a craft-anchored cockpit panel (`createWorldScreen`) when the player is mounted in a
// Flycycle or Ship, updates telemetry at 10 Hz matching the Flight Deck / Craft HUD, removes the
// screen immediately upon leaving the craft, and leaves existing HUD readouts intact as fallback.
import type { CraftTelemetry, RingKey, RingPos, RingSpec, Waypoint } from '@arcward/core';
import type { WorldScreenPose } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import {
  createWorldScreen,
  type WorldScreenHandle,
  type WorldScreenRoute,
  type WorldScreenTransferFrame,
} from '@arcward/ui';
import type { App } from '../../app.ts';
import { readLatestCraftTelemetry, subscribeCraftTelemetry } from '../../craft/bridge.ts';
import { buildCockpitViewModel, COCKPIT_REFRESH_MS, cockpitSignature } from './model.ts';
import { type CockpitCraftTier, computeCockpitPanelPose, isCockpitCraft } from './pose.ts';
import {
  COCKPIT_HEIGHT_PX,
  COCKPIT_WIDTH_PX,
  type CockpitView,
  createCockpitView,
} from './view.ts';

/** Structural screen descriptor matching `WorldScreenBridgeDesc` (`render-bridge.ts`). */
export interface CockpitScreenDesc {
  readonly id: string;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [widthM: number, heightM: number];
  readonly version?: number;
}

export interface CockpitViewState {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface ActiveCockpitPanel {
  readonly id: string;
  readonly tier: CockpitCraftTier;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [number, number];
  readonly screen: WorldScreenHandle;
  readonly element: HTMLElement;
}

export interface WorldScreenCockpitOptions {
  readonly doc: Document;
  readonly app?: Pick<App, 'sim' | 'flags' | 'spec'>;
  /** Visible game `<canvas>` (or default host when `surfaceCanvas` is omitted). */
  readonly canvas?: HTMLCanvasElement | null;
  /** Dedicated drawable host `<canvas>` when separate from `canvas` (Route 3 worker bridge). */
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  /** Optional Render Worker port for streaming `ElementImage` frames (or use `onUploadFrame`). */
  readonly renderPort?: MessagePort | null;
  readonly getView: () => CockpitViewState | null;
  readonly prefersReducedMotion?: boolean;
  readonly forcedUnsupported?: boolean;
  readonly now?: () => number;
  readonly onActiveChange?: (active: boolean) => void;
  readonly onScreensChange?: (ring: RingKey, screens: readonly CockpitScreenDesc[]) => void;
  readonly onUploadFrame?: (ring: RingKey, frame: WorldScreenTransferFrame) => void;
}

export interface WorldScreenCockpitController {
  isActive(): boolean;
  tick(nowMs?: number): void;
  applyCraftTelemetry(craft: CraftTelemetry | null): void;
  applyWaypoints(waypoints: readonly Waypoint[]): void;
  getActivePanel(): ActiveCockpitPanel | null;
  getScreenDescs(): readonly CockpitScreenDesc[];
  getRoute(): WorldScreenRoute;
  stop(): void;
}

const COCKPIT_SCREEN_ID = 'cockpit';

function nowClock(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createWorldScreenCockpitController(
  options: WorldScreenCockpitOptions,
): WorldScreenCockpitController {
  const { doc, app, getView } = options;
  const now = options.now ?? nowClock;
  const canvas =
    options.canvas !== undefined
      ? options.canvas
      : ((doc.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          doc.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);
  const surfaceCanvas = options.surfaceCanvas !== undefined ? options.surfaceCanvas : canvas;

  let stopped = false;
  let latestCraft: CraftTelemetry | null = app
    ? (readLatestCraftTelemetry(app as App) ?? null)
    : null;
  let latestWaypoints: readonly Waypoint[] = [];
  let mountedTier: CockpitCraftTier | null = null;
  let viewHandle: CockpitView | null = null;
  let screenHandle: WorldScreenHandle | null = null;
  let offSourceUpdate: (() => void) | undefined;
  let lastPose: WorldScreenPose | null = null;
  let lastSizeM: readonly [number, number] | null = null;
  let lastSignature = '';
  let lastTextRefreshMs = -Infinity;
  let lastPublishedSig = '';
  let lastRingKey: RingKey | null = null;
  let activeDescs: CockpitScreenDesc[] = [];
  let version = 0;

  const postUploadFrame = (rk: RingKey, frame: WorldScreenTransferFrame): void => {
    if (options.onUploadFrame) {
      options.onUploadFrame(rk, frame);
      return;
    }
    if (!options.renderPort) return;
    try {
      const transfer = [...frame.transferables];
      if (transfer.length > 0) {
        options.renderPort.postMessage({ type: 'uploadFrame', ringKey: rk, frame }, transfer);
      } else {
        options.renderPort.postMessage({ type: 'uploadFrame', ringKey: rk, frame });
      }
    } catch {
      // Ignore closed/stub MessagePort errors.
    }
  };

  const publish = (rk: RingKey | null, force = false): void => {
    const next: CockpitScreenDesc[] =
      screenHandle?.supported && lastPose && lastSizeM
        ? [
            {
              id: COCKPIT_SCREEN_ID,
              pose: lastPose,
              sizeM: lastSizeM,
              version: screenHandle.textureSource?.version ?? version,
            },
          ]
        : [];
    const sig =
      next.length === 0
        ? `${rk ?? ''}|empty`
        : `${rk ?? ''}|${next[0]?.id}@${next[0]?.version ?? 0}|${next[0]?.pose.pos.s.toFixed(2)},${next[0]?.pose.pos.u.toFixed(2)},${next[0]?.pose.pos.h.toFixed(2)},${next[0]?.pose.yawRad.toFixed(3)},${(next[0]?.pose.pitchRad ?? 0).toFixed(3)}`;
    if (!force && sig === lastPublishedSig) return;
    lastPublishedSig = sig;
    activeDescs = next;
    if (rk !== null) {
      options.onScreensChange?.(rk, next);
    }
  };

  const unmountCockpit = (): void => {
    if (!viewHandle && !screenHandle) return;
    offSourceUpdate?.();
    offSourceUpdate = undefined;
    screenHandle?.dispose();
    screenHandle = null;
    viewHandle?.dispose();
    viewHandle = null;
    mountedTier = null;
    lastPose = null;
    lastSizeM = null;
    lastSignature = '';
    lastTextRefreshMs = -Infinity;
    publish(lastRingKey, true);
    options.onActiveChange?.(false);
  };

  const mountCockpit = (tier: CockpitCraftTier): void => {
    if (viewHandle && screenHandle) {
      mountedTier = tier;
      return;
    }
    const vh = createCockpitView(doc);
    // `autoOpenPanel: false` keeps the existing Craft / Flight Deck HUD readouts as the fallback
    // when HTML-in-canvas is unsupported (no duplicate floating overlay).
    const sh = createWorldScreen({
      element: vh.root,
      id: COCKPIT_SCREEN_ID,
      title: `${tier === 'ship' ? 'Ship' : 'Flycycle'} Cockpit`,
      widthPx: COCKPIT_WIDTH_PX,
      heightPx: COCKPIT_HEIGHT_PX,
      canvas: surfaceCanvas,
      autoOpenPanel: false,
      prefersReducedMotion: options.prefersReducedMotion,
      forcedUnsupported: options.forcedUnsupported,
    });
    offSourceUpdate = sh.textureSource?.onUpdate(() => {
      if (stopped || !sh.textureSource) return;
      const v = getView();
      if (!v) return;
      const frame = sh.textureSource.captureFrame();
      if (!frame) return;
      version = frame.version;
      postUploadFrame(ringKey(v.spec), frame);
    });
    viewHandle = vh;
    screenHandle = sh;
    mountedTier = tier;
    lastSignature = '';
    lastTextRefreshMs = -Infinity;
    options.onActiveChange?.(true);
  };

  const tick = (nowMs = now()): void => {
    if (stopped) return;
    const view = getView();
    if (!view?.spec || !view.pos || !isCockpitCraft(latestCraft)) {
      unmountCockpit();
      return;
    }

    const rk = ringKey(view.spec);
    lastRingKey = rk;

    const craft = latestCraft;
    const tierChanged = mountedTier !== craft.tier;
    if (!viewHandle || !screenHandle) {
      mountCockpit(craft.tier);
    } else if (tierChanged) {
      mountedTier = craft.tier;
    }

    const placement = computeCockpitPanelPose(view.spec, view.pos, view.look, craft.tier);
    lastPose = placement.pose;
    lastSizeM = placement.sizeM;

    // Update instrument readouts at 10 Hz (or immediately on mount / craft switch).
    if (tierChanged || lastSignature === '' || nowMs - lastTextRefreshMs >= COCKPIT_REFRESH_MS) {
      lastTextRefreshMs = nowMs;
      const vm = buildCockpitViewModel({
        spec: view.spec,
        pos: view.pos,
        look: view.look,
        craft,
        waypoints: latestWaypoints,
      });
      const sig = cockpitSignature(vm);
      if (sig !== lastSignature && viewHandle && screenHandle) {
        lastSignature = sig;
        viewHandle.update(vm);
        screenHandle.paintNow();
        version = screenHandle.textureSource?.version ?? version + 1;
      }
    }

    publish(rk);
  };

  const offCraft = app
    ? subscribeCraftTelemetry(app as App, (telemetry) => {
        if (stopped) return;
        latestCraft = telemetry;
        if (!isCockpitCraft(telemetry)) {
          unmountCockpit();
        } else {
          tick();
        }
      })
    : undefined;

  const offAtlas = app?.sim?.on?.('atlas', (msg) => {
    if (stopped || !msg?.snapshot) return;
    latestWaypoints = Array.isArray(msg.snapshot.waypoints) ? msg.snapshot.waypoints : [];
  });

  return {
    isActive: () => Boolean(viewHandle && screenHandle && mountedTier !== null),
    tick,
    applyCraftTelemetry(craft) {
      latestCraft = craft;
      if (!isCockpitCraft(craft)) {
        unmountCockpit();
      }
    },
    applyWaypoints(waypoints) {
      latestWaypoints = Array.isArray(waypoints) ? waypoints.slice() : [];
    },
    getActivePanel() {
      if (!viewHandle || !screenHandle || !mountedTier || !lastPose || !lastSizeM) return null;
      return {
        id: COCKPIT_SCREEN_ID,
        tier: mountedTier,
        pose: lastPose,
        sizeM: lastSizeM,
        screen: screenHandle,
        element: viewHandle.root,
      };
    },
    getScreenDescs: () => activeDescs,
    getRoute: () => screenHandle?.route ?? 'panel-fallback',
    stop() {
      if (stopped) return;
      stopped = true;
      offCraft?.();
      offAtlas?.();
      unmountCockpit();
    },
  };
}
