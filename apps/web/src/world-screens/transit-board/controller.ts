// Runtime controller for `web-world-screen-transit-board` (#4900, design 44: Screens in the world):
// Mounts a departures board (`createWorldScreen`) at each transit station in view when BOTH
// `?flags=world-screens` and `?flags=transit` are enabled. No station in view -> no board.
// Picking any destination row dispatches `TRANSIT_RIDE_ACTION_EVENT` to the existing transit
// runtime without modifying how transit works.
import { deltaPosS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import {
  hitWorldScreen,
  type WorldScreenHit,
  type WorldScreenInput,
  type WorldScreenPose,
  type WorldScreenRay,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import {
  createWorldScreen,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  type WorldScreenHandle,
  type WorldScreenPointerEventType,
  type WorldScreenPointerOptions,
  type WorldScreenRoute,
  type WorldScreenTransferFrame,
} from '@arcward/ui';
import type { TransitStation } from '@arcward/worldgen';
import { prepareMainRingGenerator, sharedMainRingContext } from '../../shared-ring-context.ts';
import {
  buildBoardActionDetail,
  buildTransitBoardViewModel,
  snapshotSignature,
  type TransitDepartureRow,
} from './model.ts';
import {
  buildTransitBoardRay,
  computeTransitBoardPose,
  MAX_TRANSIT_BOARDS,
  selectVisibleStations,
  TRANSIT_BOARD_INTERACT_RADIUS_M,
  TRANSIT_BOARD_VISIBLE_RADIUS_M,
  type VisibleTransitStation,
} from './pose.ts';
import {
  createTransitBoardView,
  TRANSIT_BOARD_HEIGHT_PX,
  TRANSIT_BOARD_WIDTH_PX,
  type TransitBoardView,
} from './view.ts';

/** Structural screen descriptor matching `WorldScreenBridgeDesc` (`render-bridge.ts`). */
export interface TransitBoardScreenDesc {
  readonly id: string;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [widthM: number, heightM: number];
  readonly version?: number;
}

export interface TransitBoardPassTarget {
  setScreens(screens: readonly TransitBoardScreenDesc[]): void;
  hitScreen(ray: WorldScreenRay, maxDistanceM?: number): WorldScreenHit | null;
}

export interface TransitBoardViewState {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly fovDeg?: number;
  readonly timeS?: number;
}

export interface ActiveTransitBoard {
  readonly id: string;
  readonly stationId: string;
  readonly station: TransitStation;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [number, number];
  readonly distanceM: number;
  readonly screen: WorldScreenHandle;
  readonly element: HTMLElement;
}

export interface WorldScreenTransitBoardOptions {
  readonly doc: Document;
  /** Visible game `<canvas>` for pointer ray bounds. */
  readonly canvas?: HTMLCanvasElement | null;
  /** Dedicated drawable host `<canvas>` when separate from `canvas` (Route 3 worker bridge). */
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  /** Render worker port for streaming `ElementImage` frames (optional; or use `onUploadFrame`). */
  readonly renderPort?: MessagePort | null;
  /** Optional shared pass target for direct `setScreens` / `hitScreen` integration. */
  readonly pass?: TransitBoardPassTarget;
  /** Must be `true` (i.e. `?flags=transit` is also on). When `false`, strictly dormant. */
  readonly transitEnabled: boolean;
  readonly getView: () => TransitBoardViewState | null;
  readonly prefersReducedMotion?: boolean;
  readonly forcedUnsupported?: boolean;
  /** Maximum station distance to mount a board, metres. Default `120`. */
  readonly visibleRadiusM?: number;
  /** Close distance at which the fallback panel opens automatically when unsupported. Default `18`. */
  readonly interactRadiusM?: number;
  /** Maximum simultaneous mounted boards. Default `4`. */
  readonly maxBoards?: number;
  readonly now?: () => number;
  /** Callback invoked when the active 3D screen descriptors change (for merging in `boot.ts`). */
  readonly onScreensChange?: (ring: RingKey, screens: readonly TransitBoardScreenDesc[]) => void;
  /** Callback invoked when a board repaints a fresh transfer frame for the Render Worker. */
  readonly onUploadFrame?: (ring: RingKey, frame: WorldScreenTransferFrame) => void;
}

export interface WorldScreenTransitBoardController {
  readonly enabled: boolean;
  tick(nowMs?: number): void;
  applyTransitSnapshot(detail: TransitRidePanelDetail | null): void;
  getActiveBoards(): readonly ActiveTransitBoard[];
  getScreenDescs(): readonly TransitBoardScreenDesc[];
  getRoute(): WorldScreenRoute;
  openFallbackBoard(stationId?: string): boolean;
  handleCanvasPointer(
    clientX: number,
    clientY: number,
    type: WorldScreenPointerEventType,
    options?: WorldScreenPointerOptions,
  ): WorldScreenHit | null;
  stop(): void;
}

interface MountedBoard {
  readonly id: string;
  readonly stationId: string;
  station: TransitStation;
  pose: WorldScreenPose;
  sizeM: readonly [number, number];
  distanceM: number;
  readonly view: TransitBoardView;
  readonly screen: WorldScreenHandle;
  readonly offSourceUpdate: (() => void) | undefined;
  lastSignature: string;
  version: number;
}

const RESCAN_MOVE_M = 4;
const BOARD_REFRESH_MS = 1_000;

function nowClock(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createWorldScreenTransitBoardController(
  options: WorldScreenTransitBoardOptions,
): WorldScreenTransitBoardController {
  const { doc, transitEnabled, getView } = options;

  // Strictly dormant when `?flags=transit` is absent (zero DOM, zero listeners, zero screens).
  if (!transitEnabled) {
    return {
      enabled: false,
      tick() {},
      applyTransitSnapshot() {},
      getActiveBoards: () => [],
      getScreenDescs: () => [],
      getRoute: () => 'panel-fallback',
      openFallbackBoard: () => false,
      handleCanvasPointer: () => null,
      stop() {},
    };
  }

  const now = options.now ?? nowClock;
  const visibleRadiusM = options.visibleRadiusM ?? TRANSIT_BOARD_VISIBLE_RADIUS_M;
  const interactRadiusM = options.interactRadiusM ?? TRANSIT_BOARD_INTERACT_RADIUS_M;
  const maxBoards = options.maxBoards ?? MAX_TRANSIT_BOARDS;
  const canvas =
    options.canvas !== undefined
      ? options.canvas
      : ((doc.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          doc.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);
  const surfaceCanvas = options.surfaceCanvas !== undefined ? options.surfaceCanvas : canvas;

  let stopped = false;
  let lastSnapshot: TransitRidePanelDetail | null = null;
  let snapshotVersion = 0;
  let lastScanRing: RingKey | null = null;
  let lastScanPos: RingPos | null = null;
  let cachedVisible: VisibleTransitStation[] = [];
  let lastRefreshMs = -Infinity;
  let lastPublishedSig = '';
  let lastRingKey: RingKey | null = null;
  let activeDescs: TransitBoardScreenDesc[] = [];
  const dismissedFallbackStations = new Set<string>();
  const boards = new Map<string, MountedBoard>();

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

  const dispatchTransitAction = (detail: TransitRideActionDetail): void => {
    if (stopped || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_ACTION_EVENT, { detail }));
    } catch {
      // Isolate synthetic document dispatch errors.
    }
  };

  const disposeBoard = (stationId: string): void => {
    const entry = boards.get(stationId);
    if (!entry) return;
    boards.delete(stationId);
    dismissedFallbackStations.delete(stationId);
    entry.offSourceUpdate?.();
    entry.screen.dispose();
    entry.view.dispose();
  };

  const mountBoard = (
    spec: RingSpec,
    item: VisibleTransitStation,
    viewPos: RingPos,
  ): MountedBoard => {
    const id = `transit-board:${item.station.id}`;
    const placement = computeTransitBoardPose(spec, item.station, viewPos);
    const view = createTransitBoardView(doc, {
      onPickRow: (row: TransitDepartureRow) => {
        const action = buildBoardActionDetail(item.station.id, row);
        view.setStatus(
          action.action === 'board-route'
            ? `Boarding ${row.directionLabel.toLowerCase()} ride to ${row.destinationName}…`
            : `Selected ${row.destinationName} (${row.statusLabel}).`,
        );
        dispatchTransitAction(action);
      },
    });
    const screen = createWorldScreen({
      element: view.root,
      id,
      title: 'Transit Departures',
      widthPx: TRANSIT_BOARD_WIDTH_PX,
      heightPx: TRANSIT_BOARD_HEIGHT_PX,
      canvas: surfaceCanvas,
      autoOpenPanel: false,
      prefersReducedMotion: options.prefersReducedMotion,
      forcedUnsupported: options.forcedUnsupported,
      onPanelChange: (open) => {
        if (!open && !stopped && boards.has(item.station.id)) {
          dismissedFallbackStations.add(item.station.id);
        }
      },
    });

    const entry: MountedBoard = {
      id,
      stationId: item.station.id,
      station: item.station,
      pose: placement.pose,
      sizeM: placement.sizeM,
      distanceM: item.distanceM,
      view,
      screen,
      offSourceUpdate: undefined,
      lastSignature: '',
      version: 0,
    };

    const offUpdate = screen.textureSource?.onUpdate(() => {
      if (stopped || !screen.textureSource) return;
      const v = getView();
      if (!v) return;
      const frame = screen.textureSource.captureFrame();
      if (!frame) return;
      entry.version = frame.version;
      postUploadFrame(ringKey(v.spec), frame);
    });
    (entry as { offSourceUpdate: (() => void) | undefined }).offSourceUpdate = offUpdate;

    boards.set(item.station.id, entry);
    return entry;
  };

  const publishScreens = (rk: RingKey | null, force = false): void => {
    const next: TransitBoardScreenDesc[] = [];
    for (const entry of boards.values()) {
      if (entry.screen.supported) {
        next.push({
          id: entry.id,
          pose: entry.pose,
          sizeM: entry.sizeM,
          version: entry.screen.textureSource?.version ?? entry.version,
        });
      }
    }
    const sig = `${rk ?? ''}|${next.map((d) => `${d.id}@${d.version ?? 0}`).join(',')}`;
    if (!force && sig === lastPublishedSig) return;
    lastPublishedSig = sig;
    activeDescs = next;
    options.pass?.setScreens(next);
    if (rk !== null) {
      options.onScreensChange?.(rk, next);
    }
  };

  const syncFallbackPanels = (): void => {
    // When HTML-in-canvas is unsupported, only the single nearest station within close reading
    // distance (`interactRadiusM`) opens as a fallback panel, and walking away closes it cleanly.
    let nearestUnsupported: MountedBoard | null = null;
    for (const entry of boards.values()) {
      if (entry.screen.supported) continue;
      if (entry.distanceM <= interactRadiusM) {
        if (!nearestUnsupported || entry.distanceM < nearestUnsupported.distanceM) {
          nearestUnsupported = entry;
        }
      }
    }
    for (const entry of boards.values()) {
      if (entry.screen.supported) continue;
      if (entry === nearestUnsupported) {
        if (!entry.screen.panelOpen && !dismissedFallbackStations.has(entry.stationId)) {
          entry.screen.openAsPanel();
        }
      } else {
        if (entry.screen.panelOpen) entry.screen.closePanel();
        if (entry.distanceM > interactRadiusM * 1.25) {
          dismissedFallbackStations.delete(entry.stationId);
        }
      }
    }
  };

  const needsStationRescan = (rk: RingKey, pos: RingPos, circM: number): boolean => {
    if (lastScanRing !== rk || !lastScanPos) return true;
    const ds = deltaPosS(lastScanPos, pos, circM);
    const du = pos.u - lastScanPos.u;
    const dh = pos.h - lastScanPos.h;
    return Math.hypot(ds, du, dh) >= RESCAN_MOVE_M;
  };

  const tick = (nowMs = now()): void => {
    if (stopped) return;
    const view = getView();
    if (!view?.spec || !view.pos) {
      if (boards.size > 0) {
        for (const id of [...boards.keys()]) disposeBoard(id);
        publishScreens(lastRingKey, true);
      }
      return;
    }

    const rk = ringKey(view.spec);
    if (lastRingKey !== null && lastRingKey !== rk) {
      for (const id of [...boards.keys()]) disposeBoard(id);
      cachedVisible = [];
      lastScanPos = null;
      lastScanRing = null;
    }
    lastRingKey = rk;

    if (needsStationRescan(rk, view.pos, view.spec.circumferenceM)) {
      const pending = prepareMainRingGenerator(view.spec);
      if (pending) {
        cachedVisible = [];
        void pending.then((ready) => {
          if (ready && !stopped && lastScanRing === rk) lastScanPos = null;
        });
      } else {
        const ringCtx = sharedMainRingContext(view.spec);
        cachedVisible = selectVisibleStations(ringCtx, view.pos, visibleRadiusM, maxBoards);
      }
      lastScanRing = rk;
      lastScanPos = { ts0: view.pos.ts0, s: view.pos.s, u: view.pos.u, h: view.pos.h };
    }

    const visibleIds = new Set(cachedVisible.map((v) => v.station.id));
    for (const id of [...boards.keys()]) {
      if (!visibleIds.has(id)) disposeBoard(id);
    }

    const shouldRefreshText =
      nowMs - lastRefreshMs >= BOARD_REFRESH_MS ||
      snapshotVersion > 0 ||
      boards.size < visibleIds.size;
    if (shouldRefreshText) {
      lastRefreshMs = nowMs;
      snapshotVersion = 0;
    }

    const timeS = Number.isFinite(view.timeS) ? (view.timeS as number) : nowMs / 1000;

    for (const item of cachedVisible) {
      let entry = boards.get(item.station.id);
      if (!entry) {
        entry = mountBoard(view.spec, item, view.pos);
      } else {
        entry.station = item.station;
        entry.distanceM = item.distanceM;
        const placement = computeTransitBoardPose(view.spec, item.station, view.pos);
        entry.pose = placement.pose;
        entry.sizeM = placement.sizeM;
      }

      if (shouldRefreshText || entry.lastSignature === '') {
        const vm = buildTransitBoardViewModel(view.spec, item.station, lastSnapshot, timeS);
        const sig = snapshotSignature(vm);
        if (sig !== entry.lastSignature) {
          entry.lastSignature = sig;
          entry.view.update(vm);
          entry.screen.paintNow();
          entry.version = entry.screen.textureSource?.version ?? entry.version + 1;
        }
      }
    }

    syncFallbackPanels();
    publishScreens(rk);
  };

  const onTransitEvent = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const detail = (ev as CustomEvent<TransitRidePanelDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    lastSnapshot = detail;
    snapshotVersion++;
    if (boards.size > 0) tick();
  };

  doc.addEventListener(TRANSIT_RIDE_EVENT, onTransitEvent);
  if (typeof CustomEvent === 'function') {
    try {
      doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_READY_EVENT));
    } catch {
      // Ignore synthetic document dispatch errors.
    }
  }

  return {
    enabled: true,
    tick,
    applyTransitSnapshot(detail) {
      lastSnapshot = detail;
      snapshotVersion++;
    },
    getActiveBoards() {
      return [...boards.values()].map((b) => ({
        id: b.id,
        stationId: b.stationId,
        station: b.station,
        pose: b.pose,
        sizeM: b.sizeM,
        distanceM: b.distanceM,
        screen: b.screen,
        element: b.view.root,
      }));
    },
    getScreenDescs: () => activeDescs,
    getRoute() {
      const first = boards.values().next().value as MountedBoard | undefined;
      return first ? first.screen.route : 'panel-fallback';
    },
    openFallbackBoard(stationId?: string) {
      if (stopped || boards.size === 0) return false;
      const target = stationId
        ? boards.get(stationId)
        : ([...boards.values()].sort((a, b) => a.distanceM - b.distanceM)[0] ?? undefined);
      if (!target) return false;
      dismissedFallbackStations.delete(target.stationId);
      return target.screen.openAsPanel() !== null;
    },
    handleCanvasPointer(clientX, clientY, type, pointerOpts) {
      if (stopped || boards.size === 0 || !canvas) return null;
      const view = getView();
      if (!view?.spec || !view.pos) return null;
      const rect = canvas.getBoundingClientRect?.();
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;

      const ray = buildTransitBoardRay(
        view.pos,
        view.look,
        view.fovDeg ?? 75,
        clientX,
        clientY,
        rect,
      );
      const inputs: WorldScreenInput[] = [];
      for (const b of boards.values()) {
        inputs.push({
          id: b.id,
          pose: b.pose,
          sizeM: b.sizeM,
          texture: null as unknown as GPUTexture,
          version: b.version,
        });
      }
      const hit = options.pass
        ? options.pass.hitScreen(ray, visibleRadiusM)
        : hitWorldScreen(view.spec, ray, inputs, visibleRadiusM);
      if (!hit) return null;
      for (const b of boards.values()) {
        if (b.id === hit.id) {
          b.screen.pointerAt(hit.u, hit.v, type, pointerOpts);
          return hit;
        }
      }
      return null;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      doc.removeEventListener(TRANSIT_RIDE_EVENT, onTransitEvent);
      for (const id of [...boards.keys()]) disposeBoard(id);
      activeDescs = [];
      options.pass?.setScreens([]);
      if (lastRingKey !== null) {
        options.onScreensChange?.(lastRingKey, []);
      }
    },
  };
}
