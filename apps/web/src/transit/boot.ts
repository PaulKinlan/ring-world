// Lazy ?flags=transit Web Runtime Coordinator (`web-transit-flag`, #1355).
// Bridges `@arcward/worldgen` ring transit topology (#1262), `@arcward/sim` trajectory/unlock
// rules (#1303), dormant `@arcward/ui` Transit Network HUD (`arcward:transit-ride*`, #1322),
// and optional GPU ride telemetry callback (#1334). Zero cost when `?flags=transit` is inactive.
import {
  absS,
  deltaPosS,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  findTransitRoute,
  getTransitLayout,
  type RingContext,
  stationById,
  stationsNear,
  type TransitRoute,
  type TransitStation,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { yieldAnimationFrame } from '../skeleton/frame-yield.ts';
import { createTransitAudioBridge, type TransitAudioCreator } from './audio.ts';
import {
  clampShadowFlickerHz,
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  computeTransitRidePhase,
  effectiveGravityG,
  formatStationName,
  isWeightlessRegime,
  normalizeCompressedRideS,
  RIM_DISCOVER_RADIUS_M,
  resolveEffectiveSegmentStates,
  SURFACE_DISCOVER_RADIUS_M,
  sampleCompressedRidePose,
  sampleShadowFlickerInto,
  shadowBandCountForSpec,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitFlickerSample,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  toSimDirection,
  transitSegmentKey,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRoutePreview,
  type UiTransitStation,
  UNDERCROFT_DISCOVER_RADIUS_M,
  worstSegmentState,
} from './contract.ts';
import {
  applyRelaySpeedToRideS,
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  nextMonotonicRelayStage,
  parseRelayStage,
  resolveStationLineClass,
  sampleWebTransitTimetableInto,
  snapTransitArrivalToSafeLandStrip,
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  WEB_TRANSIT_RELAY_FREQUENCY_BOOST,
  WEB_TRANSIT_RELAY_SPEED_BOOST,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
} from './relay-bridge.ts';
import {
  createTransitRideSender,
  type TransitRideRenderTelemetry,
  type TransitRideSender,
} from './render-bridge.ts';

export {
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
};

/** Collision-free keyboard shortcut toggling the Transit Network selector `<dialog>`. */
export const TRANSIT_HOTKEY_CODE = 'KeyZ';
/** Idle proximity discovery & preview cadence (10 Hz). */
export const TRANSIT_POLL_MS = 100;
/** Smooth compressed-ride telemetry & camera interpolation cadence (20 Hz). */
export const TRANSIT_RIDE_STEP_MS = 50;

const MIN_QUERY_RADIUS_M = 80_000;
const LOCAL_TRUNK_SCAN_RADIUS_M = 512;
const RESCAN_MOVE_THRESHOLD_M = 48;
const MAX_UI_STATIONS = 24;

function buildTrunkCandidateIds(c: RingContext, pos: RingPos, radiusM: number): string[] {
  const layout = getTransitLayout(c);
  const circ = c.spec.circumferenceM;
  const rawS = pos.ts0 * TILE_BASE_M + pos.s;
  const centreS = ((rawS % circ) + circ) % circ;
  const maxProbePadM = Math.min(256, layout.cellSpanS * 0.25);
  const sSearchM = radiusM + layout.cellSpanS * 0.25 + maxProbePadM;
  const fullSweep = sSearchM * 2 >= circ;
  const colsSpan = fullSweep
    ? layout.cellsS
    : Math.min(layout.cellsS, Math.ceil((sSearchM * 2) / layout.cellSpanS) + 2);
  const startCol = fullSweep ? 0 : Math.floor((centreS - sSearchM) / layout.cellSpanS);
  const ids: string[] = [];
  for (let r = 0; r < layout.rowCount; r++) {
    const baseU = layout.rowBaseU[r] ?? 0;
    const jU = (layout.rowJitterU[r] ?? 0) + maxProbePadM;
    if (pos.u < baseU - jU - radiusM || pos.u > baseU + jU + radiusM) continue;
    const cu = layout.cellU[r] ?? 0;
    for (let k = 0; k < colsSpan; k++) {
      const rawCol = startCol + k;
      const col = ((rawCol % layout.cellsS) + layout.cellsS) % layout.cellsS;
      ids.push(`st:${col}:${cu}`);
    }
  }
  return ids;
}

export type TransitRenderBridgePayload = TransitRideRenderTelemetry;

export interface TransitBootHandle {
  /** Stops timers/listeners, clears any active render telemetry, and hides the dormant HUD. */
  stop(): void;
  /** Manually advances discovery/ride simulation by `dtS` seconds (useful for deterministic tests). */
  tick(dtS: number): void;
  /** Returns the most recently dispatched `TransitRidePanelDetail` snapshot. */
  getSnapshot(): TransitRidePanelDetail;
  /** Restores/advances a transit relay hub (`damaged -> salvaged -> online`), boosting speed & headway. */
  restoreRelay(stationId?: string, stage?: WebTransitRelayStage): TransitRelayRestoreResult;
  /** Returns the current M5 relay stage for `stationId`. */
  getRelayStage(stationId: string): WebTransitRelayStage;
  /** Returns the latest zero-allocation live corridor timetable sample for the active origin station. */
  getTimetable(): Readonly<WebTransitTimetableSample> | null;
}

export interface AttachTransitBootOptions {
  readonly doc?: Document;
  readonly win?: Window;
  /** Dedicated `MessagePort` transferred into the render worker (`configure` hook). */
  readonly renderPort?: MessagePort | null;
  /** Overrides polling timer interval in ms (`0` disables background interval timers in unit tests). */
  readonly intervalMs?: number;
  /** When `true`, disables automatic initial trunk survey at spawn so only close proximity unlocks. */
  readonly strictProximityOnly?: boolean;
  /** Test/runtime hook receiving active GPU speed-line telemetry or `null` when idle. */
  readonly onRenderTelemetry?: (payload: TransitRenderBridgePayload | null) => void;
  /** Optional wall-clock override (ms) used for delta-time steps when timer ticks fire. */
  readonly nowMs?: () => number;
  /** Enables Web Audio acoustics; defaults to `true` when `window.AudioContext` exists. */
  readonly enableAudio?: boolean;
  /** Optional test hook overriding `new AudioContext()` creation. */
  readonly createAudioContext?: () => BaseAudioContext | null;
  /** Optional test hook overriding `@arcward/audio` `startTransitAudio`. */
  readonly createAudioHandle?: TransitAudioCreator;
  /** Defers distant trunk station materialization incrementally across frames so flag boot stays < 50 ms. */
  readonly progressiveTrunkScan?: boolean;
}

interface ActiveRideState {
  readonly route: TransitRoute;
  readonly from: TransitStation;
  readonly to: TransitStation;
  readonly direction: UiTransitDirection;
  readonly isRimExpress: boolean;
  readonly preRideMode: 'walk' | 'fly';
  readonly totalDurationS: number;
  readonly visualSpeedMps: number;
  elapsedS: number;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function posDistance3dM(circ: number, a: Readonly<RingPos>, b: Readonly<RingPos>): number {
  const ds = deltaPosS(a, b, circ);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  return Math.hypot(ds, du, dh);
}

function isReducedMotionPreferred(win: Pick<Window, 'matchMedia'> | undefined): boolean {
  try {
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Guards `KeyZ` against modifiers, key-repeat, editable text inputs, `.aw-clean`, and any
 * unrelated modal `<dialog open>` (while allowing `KeyZ` to toggle closed the transit dialog itself).
 */
export function shouldIgnoreTransitHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (e.code !== TRANSIT_HOTKEY_CODE) return true;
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
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  let ariaModalOpen = false;
  let ownDialogOpen = false;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      ariaModalOpen = doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
      ownDialogOpen = doc.querySelector('dialog.aw-transit-dialog[open]') !== null;
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  if ((hasOpenModalDialog(doc) || ariaModalOpen) && !ownDialogOpen) {
    return true;
  }
  return false;
}

/**
 * Attaches the lazy `?flags=transit` discovery, selector dialog (`KeyZ`), repair/board
 * action handler, compressed ride trajectory stepper, and WCAG-safe flicker bridge to `app`.
 */
export function attachTransitBoot(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachTransitBootOptions = {},
): TransitBootHandle {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);

  let activeSpec: RingSpec | undefined = app.spec;
  if (!activeSpec || !doc) {
    return {
      stop() {},
      tick() {},
      getSnapshot(): TransitRidePanelDetail {
        return { active: false };
      },
      restoreRelay(): TransitRelayRestoreResult {
        return {
          ok: false,
          changed: false,
          stationId: null,
          previousStage: 'damaged',
          stage: 'damaged',
          speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST.damaged,
          frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST.damaged,
        };
      },
      getRelayStage(): WebTransitRelayStage {
        return defaultRelayStageForSpec(activeSpec);
      },
      getTimetable(): Readonly<WebTransitTimetableSample> | null {
        return null;
      },
    };
  }

  let stopped = false;
  let openDialog = false;
  let ctx: RingContext | null = null;
  let lastScanPos: RingPos | null = null;
  let cachedNearby: readonly TransitStation[] = [];
  let cachedUiStations: readonly UiTransitStation[] = [];
  let stationListDirty = true;
  const discoveredIds = new Set<string>();
  const discoveredStations = new Map<string, TransitStation>();
  const repairedKeys = new Set<string>();
  const relayStages = new Map<string, WebTransitRelayStage>();
  let currentStationId: string | undefined;
  let selectedStationId: string | undefined;
  let statusMessage: string | undefined;
  let ride: ActiveRideState | null = null;
  let lastSnapshot: TransitRidePanelDetail = { active: true, openDialog: false };
  const timetableScratch = createWebTransitTimetableSample();
  let hasTimetable = false;

  const ridePosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const rideLookScratch = { yaw: 0, pitch: 0 };
  const flickerScratch: TransitFlickerSample = {
    sunVisible: 1,
    dayNightTransitionsPerS: 0,
    flickerHz: 0,
    bandPhase: 0,
    safePulseGain: 1,
    epilepsySafeClamped: false,
  };
  let lastEffectiveG = 1;
  let lastWeightless = false;

  const getCtx = (spec: RingSpec): RingContext => {
    if (!ctx || ctx.spec !== spec) {
      ctx = sharedMainRingContext(spec);
    }
    return ctx;
  };

  let progressiveTrunkPending = Boolean(opts.progressiveTrunkScan);
  let progressiveGen = 0;
  let progressiveQueue: string[] = [];

  const flushProgressiveTrunkScan = (spec: RingSpec): void => {
    if (!progressiveTrunkPending) return;
    progressiveGen++;
    const c = getCtx(spec);
    for (const id of progressiveQueue) {
      stationById(c, id);
    }
    progressiveQueue = [];
    progressiveTrunkPending = false;
    lastScanPos = null;
  };

  const readPlayerPos = (): RingPos => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) return live.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    try {
      const current = app.readCurrentView?.();
      if (current && isFinitePos(current.pos)) return current.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    return { ts0: 0, s: 0, u: 0, h: 12 };
  };

  const dispatchPanel = (detail: TransitRidePanelDetail): void => {
    lastSnapshot = detail;
    if (typeof CustomEvent === 'function') {
      try {
        doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_EVENT, { detail }));
      } catch {
        // Isolate DOM listener throws from transit state transitions.
      }
    }
  };

  const renderSender: TransitRideSender | null = opts.renderPort
    ? createTransitRideSender(opts.renderPort)
    : null;
  const audioBridge = createTransitAudioBridge({
    spec: activeSpec,
    doc,
    win,
    nowMs: opts.nowMs,
    enableAudio: opts.enableAudio,
    createAudioContext: opts.createAudioContext,
    createAudioHandle: opts.createAudioHandle,
  });

  const emitRenderTelemetry = (payload: TransitRenderBridgePayload | null): void => {
    try {
      opts.onRenderTelemetry?.(payload);
    } catch {
      // Isolate telemetry observer errors.
    }
    if (!renderSender || !activeSpec) return;
    let rk: string;
    try {
      rk = ringKey(activeSpec);
    } catch {
      return;
    }
    if (!payload) {
      renderSender.clear(rk);
    } else {
      renderSender.send(rk, payload);
    }
  };

  const discoverStationsAround = (spec: RingSpec, pos: RingPos, force: boolean): void => {
    const c = getCtx(spec);
    const circ = spec.circumferenceM;
    if (
      !force &&
      lastScanPos &&
      posDistance3dM(circ, lastScanPos, pos) < RESCAN_MOVE_THRESHOLD_M &&
      cachedNearby.length > 0
    ) {
      return;
    }

    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      circ * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    const radiusM = progressiveTrunkPending
      ? Math.min(fullRadiusM, LOCAL_TRUNK_SCAN_RADIUS_M)
      : fullRadiusM;
    cachedNearby = stationsNear(c, pos, radiusM).slice(0, MAX_UI_STATIONS);
    lastScanPos = { ...pos };
    stationListDirty = true;

    // Proximity discovery across surface hubs, buried undercrofts, and rim terminals.
    let nearestStation: TransitStation | undefined;
    let nearestDistM = Infinity;
    for (const st of cachedNearby) {
      const targetPos = st.kind === 'buried-undercroft' ? st.vaultPos : st.surfacePos;
      const d = posDistance3dM(circ, pos, targetPos);
      if (d < nearestDistM) {
        nearestDistM = d;
        nearestStation = st;
      }
      const threshold =
        st.kind === 'buried-undercroft'
          ? UNDERCROFT_DISCOVER_RADIUS_M
          : st.kind === 'rim-terminal'
            ? RIM_DISCOVER_RADIUS_M
            : SURFACE_DISCOVER_RADIUS_M;
      if (d <= threshold && !discoveredIds.has(st.id)) {
        discoveredIds.add(st.id);
        discoveredStations.set(st.id, st);
        if (!force && !ride) audioBridge.onStationDiscovered(st);
        obs.event('transit.station.discovered', {
          stationId: st.id,
          kind: st.kind,
          method: st.kind === 'buried-undercroft' ? 'undercroft-breach' : 'surface-proximity',
        });
      }
    }

    // Ensure players testing `?flags=transit` at any spawn have an origin hub + starter trunk.
    if (!opts.strictProximityOnly && cachedNearby.length > 0) {
      const anchor = cachedNearby.find((s) => s.accessibleFromSurface) ?? cachedNearby[0];
      if (anchor) {
        if (!currentStationId) currentStationId = anchor.id;
        discoveredIds.add(anchor.id);
        discoveredStations.set(anchor.id, anchor);
        let extraUnlocked = 0;
        for (const st of cachedNearby) {
          if (st.id === anchor.id) continue;
          if (st.kind === 'buried-undercroft') continue;
          if (!discoveredIds.has(st.id) && extraUnlocked < 4) {
            discoveredIds.add(st.id);
            discoveredStations.set(st.id, st);
            extraUnlocked++;
          }
        }
      }
    } else if (nearestStation && discoveredIds.has(nearestStation.id)) {
      currentStationId = nearestStation.id;
    }

    if (!selectedStationId || !cachedNearby.some((s) => s.id === selectedStationId)) {
      const candidate =
        cachedNearby.find((s) => s.id !== currentStationId && discoveredIds.has(s.id)) ??
        cachedNearby.find((s) => s.id !== currentStationId) ??
        cachedNearby[0];
      selectedStationId = candidate?.id;
    }
  };

  const getRelayStage = (stationId: string): WebTransitRelayStage => {
    if (!stationId) return defaultRelayStageForSpec(activeSpec);
    return relayStages.get(stationId) ?? defaultRelayStageForSpec(activeSpec);
  };

  const buildSnapshot = (spec: RingSpec, pos: RingPos): TransitRidePanelDetail => {
    const c = getCtx(spec);
    const reducedMotion = isReducedMotionPreferred(win);
    const originStation =
      (currentStationId ? stationById(c, currentStationId) : null) ??
      cachedNearby.find((s) => s.id === currentStationId) ??
      discoveredStations.get(currentStationId ?? '') ??
      cachedNearby[0] ??
      null;
    const originPos = originStation?.surfacePos ?? pos;

    if (originStation) {
      const clockS = app.readCurrentView?.()?.timeS ?? 0;
      sampleWebTransitTimetableInto(
        spec,
        originStation,
        getRelayStage(originStation.id),
        resolveStationLineClass(originStation),
        clockS,
        timetableScratch,
      );
      hasTimetable = true;
    } else {
      hasTimetable = false;
    }

    if (stationListDirty) {
      const mergedStations = new Map<string, TransitStation>();
      for (const st of cachedNearby) mergedStations.set(st.id, st);
      for (const [id, st] of discoveredStations) {
        if (!mergedStations.has(id) && mergedStations.size < MAX_UI_STATIONS) {
          mergedStations.set(id, st);
        }
      }

      const nextStations: UiTransitStation[] = [];
      for (const st of mergedStations.values()) {
        const distKm = Math.abs(deltaPosS(originPos, st.surfacePos, spec.circumferenceM)) / 1000;
        const dir = computeTransitDirection(spec, originPos, st.surfacePos);
        const route =
          originStation && originStation.id !== st.id
            ? findTransitRoute(c, originStation.id, st.id, { allowBroken: true })
            : null;
        const segStates = route ? resolveEffectiveSegmentStates(route, repairedKeys) : [];
        const segState = route ? worstSegmentState(segStates) : 'intact';
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        const estRideS = route
          ? applyRelaySpeedToRideS(
              normalizeCompressedRideS(route),
              originStation ? getRelayStage(originStation.id) : defaultRelayStageForSpec(spec),
              getRelayStage(st.id),
            )
          : 0;

        nextStations.push({
          id: st.id,
          name: formatStationName(spec, st),
          kind: st.kind,
          lineIds: st.lineIds,
          unlocked: discoveredIds.has(st.id),
          accessibleFromSurface: st.accessibleFromSurface,
          distanceKm: distKm,
          direction: dir,
          segmentState: segState,
          estimatedRideS: estRideS,
          brokenHops,
        });
      }
      cachedUiStations = nextStations;
      stationListDirty = false;
    }
    const stations = cachedUiStations;

    let routePreview: UiTransitRoutePreview | null = null;
    if (originStation && selectedStationId && selectedStationId !== originStation.id) {
      const selected =
        stationById(c, selectedStationId) ?? cachedNearby.find((s) => s.id === selectedStationId);
      const route = selected
        ? findTransitRoute(c, originStation.id, selected.id, { allowBroken: true })
        : null;
      if (selected && route) {
        const segStates = resolveEffectiveSegmentStates(route, repairedKeys);
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        routePreview = {
          fromId: originStation.id,
          toId: selected.id,
          direction: computeTransitDirection(spec, originStation.surfacePos, selected.surfacePos),
          distanceKm: route.distanceM / 1000,
          compressedRideS: applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            getRelayStage(originStation.id),
            getRelayStage(selected.id),
          ),
          brokenHops,
          rimTerminal: originStation.kind === 'rim-terminal' || selected.kind === 'rim-terminal',
          segmentStates: segStates,
        };
      }
    }

    let rideHud: UiTransitActiveRide | null = null;
    if (ride) {
      const progress = Math.min(1, Math.max(0, ride.elapsedS / ride.totalDurationS));
      const remainingS = Math.max(0, ride.totalDurationS - ride.elapsedS);
      const phase = computeTransitRidePhase(progress, ride.isRimExpress);
      rideHud = {
        phase,
        fromName: formatStationName(spec, ride.from),
        toName: formatStationName(spec, ride.to),
        direction: ride.direction,
        progress,
        remainingS,
        totalDurationS: ride.totalDurationS,
        speedKms: ride.visualSpeedMps / 1000,
        effectiveG: lastEffectiveG,
        rimWeightless: lastWeightless,
        shadowBandCount: shadowBandCountForSpec(spec),
        shadowFlickerPhase: flickerScratch.bandPhase,
        shadowFlickerHz: clampShadowFlickerHz(flickerScratch.flickerHz, reducedMotion),
      };
    }

    return {
      active: true,
      openDialog,
      reducedMotion,
      currentStationId: originStation?.id,
      currentStationName: originStation ? formatStationName(spec, originStation) : undefined,
      stations,
      routePreview,
      ride: rideHud,
      statusMessage,
    };
  };

  const refreshAndPublish = (forceScan = false): void => {
    if (stopped || !activeSpec) return;
    const pos = readPlayerPos();
    discoverStationsAround(activeSpec, pos, forceScan);
    if (!ride) audioBridge.syncIdle(pos, cachedNearby[0], activeSpec);
    dispatchPanel(buildSnapshot(activeSpec, pos));
  };

  const completeRide = (spec: RingSpec, activeRide: ActiveRideState): void => {
    const landPos: RingPos = {
      ts0: activeRide.to.surfacePos.ts0,
      s: activeRide.to.surfacePos.s,
      u: activeRide.to.surfacePos.u,
      h: activeRide.to.surfacePos.h + TRANSIT_DEFAULT_EYE_HEIGHT_M,
    };
    snapTransitArrivalToSafeLandStrip(spec, landPos, landPos);
    const finalMode = activeRide.to.kind === 'rim-terminal' ? 'fly' : 'walk';
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: finalMode });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: landPos,
      look: [0, 0],
    });
    discoveredIds.add(activeRide.to.id);
    discoveredStations.set(activeRide.to.id, activeRide.to);
    currentStationId = activeRide.to.id;
    selectedStationId = activeRide.to.id;
    ride = null;
    statusMessage = `Arrived at ${formatStationName(spec, activeRide.to)}.`;
    emitRenderTelemetry(null);
    audioBridge.onArrival(activeRide.to, activeRide.direction, spec);
    obs.event('transit.ride.completed', {
      fromId: activeRide.from.id,
      toId: activeRide.to.id,
      distanceM: Math.round(activeRide.route.distanceM),
      durationS: Math.round(activeRide.totalDurationS),
      rimExpress: activeRide.isRimExpress,
    });
    discoverStationsAround(spec, landPos, true);
    dispatchPanel(buildSnapshot(spec, landPos));
  };

  const tick = (dtS: number): void => {
    if (stopped || !activeSpec) return;
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 1) : 0;

    if (!ride) {
      refreshAndPublish(false);
      return;
    }

    ride.elapsedS += safeDt;
    const progress = Math.min(1, Math.max(0, ride.elapsedS / ride.totalDurationS));
    if (progress >= 1) {
      completeRide(activeSpec, ride);
      return;
    }

    const { dsDerivScale, duDerivScale } = sampleCompressedRidePose(
      activeSpec,
      ride.from.surfacePos,
      ride.to.surfacePos,
      progress,
      ride.from.surfacePos.h,
      ride.to.surfacePos.h,
      ride.from.vaultPos.h,
      ride.to.vaultPos.h,
      ride.isRimExpress,
      ridePosScratch,
      rideLookScratch,
      TRANSIT_DEFAULT_EYE_HEIGHT_M,
    );
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: ridePosScratch,
      look: [rideLookScratch.yaw, rideLookScratch.pitch],
    });

    const reducedMotion = isReducedMotionPreferred(win);
    const simDir = toSimDirection(ride.direction);
    const physicalSpeedMps = computePhysicalCarriageSpeedMps(
      activeSpec,
      simDir,
      ride.isRimExpress,
      ridePosScratch.h,
      progress,
    );
    lastEffectiveG = effectiveGravityG(activeSpec, physicalSpeedMps, ridePosScratch.h);
    lastWeightless = isWeightlessRegime(lastEffectiveG);

    const ds = deltaPosS(ride.from.surfacePos, ride.to.surfacePos, activeSpec.circumferenceM);
    const du = ride.to.surfacePos.u - ride.from.surfacePos.u;
    const speedS_Mps = (ds * dsDerivScale) / ride.totalDurationS;
    const speedU_Mps = (du * duDerivScale) / ride.totalDurationS;
    const timeS = app.readCurrentView?.()?.timeS ?? 0;

    sampleShadowFlickerInto(
      activeSpec,
      absS(ridePosScratch),
      ridePosScratch.u,
      timeS,
      speedS_Mps,
      speedU_Mps,
      reducedMotion,
      flickerScratch,
    );

    emitRenderTelemetry({
      phase: 'riding',
      direction: simDir,
      isRimExpress: ride.isRimExpress,
      progress,
      visualSpeedMps: ride.visualSpeedMps,
      effectiveG: lastEffectiveG,
      weightless: lastWeightless,
      altitudeM: ridePosScratch.h,
      flicker: {
        sunVisible: flickerScratch.sunVisible,
        dayNightTransitionsPerS: flickerScratch.dayNightTransitionsPerS,
        flickerHz: clampShadowFlickerHz(flickerScratch.flickerHz, reducedMotion),
        bandPhase: flickerScratch.bandPhase,
        safePulseGain: flickerScratch.safePulseGain,
        epilepsySafeClamped: flickerScratch.epilepsySafeClamped,
      },
      reducedMotion,
    });
    audioBridge.syncRide({
      spec: activeSpec,
      altitudeM: ridePosScratch.h,
      visualSpeedMps: ride.visualSpeedMps,
      physicalSpeedMps,
      direction: ride.direction,
      isRimExpress: ride.isRimExpress,
      nearestStation: ride.to,
    });

    dispatchPanel(buildSnapshot(activeSpec, ridePosScratch));
  };

  const handleAction = (detail: TransitRideActionDetail | null | undefined): void => {
    if (stopped || !activeSpec || !detail || typeof detail !== 'object' || Array.isArray(detail)) {
      return;
    }
    const c = getCtx(activeSpec);

    switch (detail.action) {
      case 'open-selector': {
        openDialog = true;
        flushProgressiveTrunkScan(activeSpec);
        app.exitPointerLock?.();
        refreshAndPublish(true);
        break;
      }
      case 'close-selector': {
        openDialog = false;
        refreshAndPublish(false);
        break;
      }
      case 'select-station': {
        if (typeof detail.stationId === 'string' && detail.stationId.length > 0) {
          selectedStationId = detail.stationId;
          statusMessage = undefined;
          refreshAndPublish(false);
        }
        break;
      }
      case 'repair-segment': {
        if (typeof detail.fromId !== 'string' || typeof detail.toId !== 'string') break;
        const route = findTransitRoute(c, detail.fromId, detail.toId, { allowBroken: true });
        if (!route) break;
        let repaired = 0;
        for (const hop of route.hops) {
          if (hop.state !== 'intact') {
            const key = transitSegmentKey(hop.fromId, hop.toId);
            if (!repairedKeys.has(key)) {
              repairedKeys.add(key);
              repaired++;
            }
          }
        }
        statusMessage =
          repaired > 0
            ? `Repaired ${repaired} degraded/broken transit segment${repaired === 1 ? '' : 's'}.`
            : 'Transit corridor is already intact.';
        obs.event('transit.segment.repaired', {
          fromId: detail.fromId,
          toId: detail.toId,
          repaired,
        });
        stationListDirty = true;
        refreshAndPublish(false);
        break;
      }
      case 'board-route': {
        if (ride || typeof detail.fromId !== 'string' || typeof detail.toId !== 'string') break;
        flushProgressiveTrunkScan(activeSpec);
        const fromSt =
          stationById(c, detail.fromId) ?? cachedNearby.find((s) => s.id === detail.fromId);
        const toSt = stationById(c, detail.toId) ?? cachedNearby.find((s) => s.id === detail.toId);
        if (!fromSt || !toSt || fromSt.id === toSt.id) break;
        if (!discoveredIds.has(toSt.id)) {
          statusMessage = 'Discover destination station before boarding.';
          refreshAndPublish(false);
          break;
        }
        const route = findTransitRoute(c, fromSt.id, toSt.id, { allowBroken: true });
        if (!route) {
          statusMessage = 'No transit corridor connects those stations.';
          refreshAndPublish(false);
          break;
        }
        const segStates = resolveEffectiveSegmentStates(route, repairedKeys);
        const brokenCount = segStates.filter((s) => s === 'broken').length;
        if (brokenCount > 0) {
          statusMessage = 'Repair broken transit segment before boarding.';
          refreshAndPublish(false);
          break;
        }

        const totalDurationS = Math.max(
          1,
          applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            getRelayStage(fromSt.id),
            getRelayStage(toSt.id),
          ),
        );
        const isRimExpress = fromSt.kind === 'rim-terminal' || toSt.kind === 'rim-terminal';
        const preRideMode = app.readCurrentView?.()?.mode === 'fly' ? 'fly' : 'walk';
        const direction =
          detail.direction ??
          computeTransitDirection(activeSpec, fromSt.surfacePos, toSt.surfacePos);

        ride = {
          route,
          from: fromSt,
          to: toSt,
          direction,
          isRimExpress,
          preRideMode,
          totalDurationS,
          visualSpeedMps: route.distanceM / totalDurationS,
          elapsedS: 0,
        };
        openDialog = false;
        statusMessage = `Departing ${formatStationName(activeSpec, fromSt)} for ${formatStationName(activeSpec, toSt)}.`;
        obs.event('transit.ride.started', {
          fromId: fromSt.id,
          toId: toSt.id,
          direction,
          distanceM: Math.round(route.distanceM),
          compressedRideS: Math.round(totalDurationS),
          isRimExpress,
        });
        audioBridge.onDeparture(fromSt, direction, isRimExpress, activeSpec);
        tick(0.016);
        break;
      }
      case 'abort-ride': {
        if (!ride) break;
        const aborted = ride;
        ride = null;
        emitRenderTelemetry(null);
        const pos = readPlayerPos();
        audioBridge.onAbort(pos, activeSpec);
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setMode',
          mode: aborted.isRimExpress ? 'fly' : 'walk',
        });
        statusMessage = `Aborted transit ride near ${formatStationName(activeSpec, aborted.from)}.`;
        obs.event('transit.ride.aborted', {
          fromId: aborted.from.id,
          toId: aborted.to.id,
        });
        dispatchPanel(buildSnapshot(activeSpec, pos));
        break;
      }
    }
  };

  const restoreRelayInternal = (
    stationId?: string,
    requestedStage?: WebTransitRelayStage,
    worldPos?: RingPos,
    radiusM?: number,
  ): TransitRelayRestoreResult => {
    const fallbackStage = defaultRelayStageForSpec(activeSpec);
    if (stopped || !activeSpec) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const c = getCtx(activeSpec);
    let targetStation: TransitStation | null = null;
    if (typeof stationId === 'string' && stationId.length > 0) {
      targetStation =
        stationById(c, stationId) ??
        cachedNearby.find((s) => s.id === stationId) ??
        discoveredStations.get(stationId) ??
        null;
    }
    if (!targetStation && worldPos && isFinitePos(worldPos)) {
      const limitM =
        typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 2_000;
      let bestDist = limitM;
      for (const st of cachedNearby) {
        const d = posDistance3dM(activeSpec.circumferenceM, worldPos, st.surfacePos);
        if (d <= bestDist) {
          bestDist = d;
          targetStation = st;
        }
      }
    }
    if (!targetStation) {
      const fallbackId = currentStationId ?? cachedNearby[0]?.id;
      if (fallbackId) {
        targetStation =
          stationById(c, fallbackId) ??
          cachedNearby.find((s) => s.id === fallbackId) ??
          discoveredStations.get(fallbackId) ??
          null;
      }
    }

    const resolvedId =
      targetStation?.id ??
      (typeof stationId === 'string' && stationId.length > 0 ? stationId : null);
    if (!resolvedId) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const previousStage = getRelayStage(resolvedId);
    const nextStage = nextMonotonicRelayStage(previousStage, requestedStage);
    const changed = nextStage !== previousStage;
    relayStages.set(resolvedId, nextStage);

    if (nextStage === 'online') {
      discoveredIds.add(resolvedId);
      if (targetStation) discoveredStations.set(resolvedId, targetStation);
    }

    if (changed) {
      stationListDirty = true;
      const label = targetStation ? formatStationName(activeSpec, targetStation) : resolvedId;
      statusMessage =
        nextStage === 'online'
          ? `Transit relay online at ${label} (2x frequency, 1.45x corridor speed).`
          : `Transit relay salvaged at ${label} (1.35x frequency, 1.18x corridor speed).`;
      obs.event('transit.relay.repaired', {
        stationId: resolvedId,
        previousStage,
        stage: nextStage,
      });
      refreshAndPublish(false);
    }

    return {
      ok: true,
      changed,
      stationId: resolvedId,
      previousStage,
      stage: nextStage,
      speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[nextStage],
      frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[nextStage],
    };
  };

  const onReady = (): void => {
    if (stopped) return;
    refreshAndPublish(false);
  };

  const onAction = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<TransitRideActionDetail>;
    handleAction(custom.detail);
  };

  const onRelayRepaired = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const detail = (ev as CustomEvent<TransitRelayRepairedDetail>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
      restoreRelayInternal();
      return;
    }
    const stationId =
      typeof detail.stationId === 'string' && detail.stationId.length > 0
        ? detail.stationId
        : undefined;
    const stage = parseRelayStage(detail.stage);
    restoreRelayInternal(stationId, stage, detail.worldPos, detail.radiusM);
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnoreTransitHotkey(ke, doc)) return;
    ke.preventDefault();
    openDialog = !openDialog;
    if (openDialog) {
      if (activeSpec) flushProgressiveTrunkScan(activeSpec);
      app.exitPointerLock?.();
    }
    refreshAndPublish(openDialog);
  };

  const startProgressiveTrunkScan = (spec: RingSpec, pos: RingPos): void => {
    if (!opts.progressiveTrunkScan) {
      progressiveTrunkPending = false;
      progressiveQueue = [];
      return;
    }
    progressiveTrunkPending = true;
    const gen = ++progressiveGen;
    const c = getCtx(spec);
    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      spec.circumferenceM * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    const queue = buildTrunkCandidateIds(c, pos, fullRadiusM);
    progressiveQueue = queue;
    void (async () => {
      while (progressiveQueue.length > 0) {
        await yieldAnimationFrame();
        if (stopped || gen !== progressiveGen || activeSpec !== spec) return;
        const nextId = progressiveQueue.shift();
        if (nextId) stationById(c, nextId);
      }
      if (stopped || gen !== progressiveGen || activeSpec !== spec) return;
      progressiveTrunkPending = false;
      refreshAndPublish(true);
    })();
  };

  doc.addEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
  doc.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
  doc.addEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
  win?.addEventListener('keydown', onKeyDown, true);

  const removeRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    progressiveGen++;
    const interruptedRide = ride;
    ride = null;
    emitRenderTelemetry(null);
    if (interruptedRide) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: interruptedRide.preRideMode });
    }
    activeSpec = next.spec;
    ctx = null;
    lastScanPos = null;
    cachedNearby = [];
    cachedUiStations = [];
    stationListDirty = true;
    discoveredIds.clear();
    discoveredStations.clear();
    repairedKeys.clear();
    relayStages.clear();
    hasTimetable = false;
    currentStationId = undefined;
    selectedStationId = undefined;
    openDialog = false;
    statusMessage = undefined;
    emitRenderTelemetry(null);
    if (!activeSpec) {
      dispatchPanel({ active: false, openDialog: false });
      return;
    }
    audioBridge.onRingSwap(activeSpec);
    startProgressiveTrunkScan(activeSpec, readPlayerPos());
    refreshAndPublish(true);
  });

  // Initial proximity scan & HUD hydration.
  startProgressiveTrunkScan(activeSpec, readPlayerPos());
  refreshAndPublish(true);

  const rawInterval = opts.intervalMs ?? TRANSIT_RIDE_STEP_MS;
  const intervalMs =
    rawInterval === 0
      ? 0
      : Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.min(2_147_483_647, Math.max(16, rawInterval))
        : TRANSIT_RIDE_STEP_MS;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const initialNow = nowFn();
  let lastWallMs = Number.isFinite(initialNow) ? initialNow : 0;
  let idleAccumMs = 0;
  const timerId =
    intervalMs > 0 && win
      ? win.setInterval(() => {
          const now = nowFn();
          const dtMs = Number.isFinite(now) ? Math.max(1, now - lastWallMs) : intervalMs;
          if (Number.isFinite(now)) lastWallMs = now;
          if (ride) {
            idleAccumMs = 0;
            tick(dtMs / 1000);
            return;
          }
          idleAccumMs += dtMs;
          if (idleAccumMs >= TRANSIT_POLL_MS) {
            const stepS = idleAccumMs / 1000;
            idleAccumMs = 0;
            tick(stepS);
          }
        }, intervalMs)
      : undefined;

  return {
    tick,
    getSnapshot: () => lastSnapshot,
    restoreRelay: (stationId?: string, stage?: WebTransitRelayStage) =>
      restoreRelayInternal(stationId, stage),
    getRelayStage,
    getTimetable: () => (hasTimetable ? timetableScratch : null),
    stop(): void {
      if (stopped) return;
      stopped = true;
      progressiveGen++;
      progressiveQueue = [];
      progressiveTrunkPending = false;
      if (timerId !== undefined && win) {
        try {
          win.clearInterval(timerId);
        } catch {
          // Isolate teardown errors.
        }
      }
      try {
        removeRingChange?.();
      } catch {
        // Isolate teardown errors.
      }
      try {
        doc.removeEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
        doc.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
        doc.removeEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
        win?.removeEventListener('keydown', onKeyDown, true);
      } catch {
        // Isolate teardown errors.
      }
      const interruptedRide = ride;
      ride = null;
      if (interruptedRide) {
        try {
          app.sim?.send({
            v: PROTOCOL_VERSION,
            type: 'setMode',
            mode: interruptedRide.preRideMode,
          });
        } catch {
          // Isolate teardown errors.
        }
      }
      emitRenderTelemetry(null);
      try {
        audioBridge.stop();
      } catch {
        // Isolate teardown errors.
      }
      try {
        renderSender?.close();
      } catch {
        // Isolate teardown errors.
      }
      discoveredIds.clear();
      discoveredStations.clear();
      repairedKeys.clear();
      relayStages.clear();
      hasTimetable = false;
      cachedNearby = [];
      cachedUiStations = [];
      ctx = null;
      dispatchPanel({ active: false, openDialog: false });
    },
  };
}
