// Lazy ?flags=transit Web Runtime Coordinator (`web-transit-flag`, #1355).
// Bridges `@arcward/worldgen` ring transit topology (#1262), `@arcward/sim` trajectory/unlock
// rules (#1303), dormant `@arcward/ui` Transit Network HUD (`arcward:transit-ride*`, #1322),
// and optional GPU ride telemetry callback (#1334). Zero cost when `?flags=transit` is inactive.
import type { RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import { cylinderLightSourcesOn } from '../flags/cylinder-light-sources.ts';
import { createTransitAudioBridge } from './audio.ts';
import { createTransitRideActions } from './boot/actions.ts';
import { createTransitDiscoveryHelpers } from './boot/discovery.ts';
import { attachTransitBootListeners } from './boot/events.ts';
import {
  type AttachTransitBootOptions,
  MAX_TRANSIT_STATION_ID_CHARS,
  safeTransitDeltaS,
  shouldCloseTransitOnEscape,
  shouldIgnoreTransitHotkey,
  TRANSIT_HOTKEY_CODE,
  TRANSIT_POLL_MS,
  TRANSIT_RIDE_STEP_MS,
  type TransitBootHandle,
  type TransitBootState,
  type TransitRenderBridgePayload,
  wrapTransitPosAbsS,
} from './boot/helpers.ts';
import {
  acquireTransitV3Styles,
  createEmptyTransitUiRefs,
  TRANSIT_V3_CSS,
  TRANSIT_V3_STYLE_ID,
} from './boot/ui.ts';
import {
  sampleShadowFlickerInto,
  type TransitFlickerSample,
  type TransitRidePanelDetail,
} from './contract.ts';
import {
  resolveWebTransitGeneratorFlavor,
  TRANSIT_FLAVOR_GENERATORS,
  TRANSIT_GENERATOR_FLAVORS,
  type WebTransitGeneratorFlavor,
} from './flavor.ts';
import {
  createWebTransitCorridorContext,
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  WEB_TRANSIT_RELAY_FREQUENCY_BOOST,
  WEB_TRANSIT_RELAY_SPEED_BOOST,
  type WebTransitCorridorContext,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
} from './relay-bridge.ts';
import { createTransitRideSender, type TransitRideSender } from './render-bridge.ts';

export {
  type AttachTransitBootOptions,
  MAX_TRANSIT_STATION_ID_CHARS,
  resolveWebTransitGeneratorFlavor,
  safeTransitDeltaS,
  shouldCloseTransitOnEscape,
  shouldIgnoreTransitHotkey,
  TRANSIT_FLAVOR_GENERATORS,
  TRANSIT_GENERATOR_FLAVORS,
  TRANSIT_HOTKEY_CODE,
  TRANSIT_POLL_MS,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_STEP_MS,
  TRANSIT_V3_CSS,
  TRANSIT_V3_STYLE_ID,
  type TransitBootHandle,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  type TransitRenderBridgePayload,
  type WebTransitCorridorContext,
  type WebTransitGeneratorFlavor,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
  wrapTransitPosAbsS,
};

/**
 * Attaches the lazy `?flags=transit` discovery, selector dialog (`KeyZ`), repair/board
 * action handler, compressed ride trajectory stepper, and WCAG-safe flicker bridge to `app`.
 */
export function attachTransitBoot(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'> &
    Partial<Pick<App, 'sim' | 'flags'>>,
  opts: AttachTransitBootOptions = {},
): TransitBootHandle {
  const safeOpts: AttachTransitBootOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);

  const initialSpec: RingSpec | undefined = app.spec;
  if (!initialSpec || !doc) {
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
        return defaultRelayStageForSpec(initialSpec);
      },
      getTimetable(): Readonly<WebTransitTimetableSample> | null {
        return null;
      },
      getCorridorContext(): Readonly<WebTransitCorridorContext> | null {
        return null;
      },
    };
  }

  acquireTransitV3Styles(doc);

  const state: TransitBootState = {
    activeSpec: initialSpec,
    stopped: false,
    openDialog: false,
    ctx: null,
    lastScanPos: null,
    cachedNearby: [],
    cachedUiStations: [],
    stationListDirty: true,
    discoveredIds: new Set(),
    discoveredStations: new Map(),
    repairedKeys: new Set(),
    relayStages: new Map(),
    currentStationId: undefined,
    selectedStationId: undefined,
    statusMessage: undefined,
    ride: null,
    lastSnapshot: { active: true, openDialog: false },
    timetableScratch: createWebTransitTimetableSample(),
    hasTimetable: false,
    corridorScratch: createWebTransitCorridorContext(),
    hasCorridorContext: false,
    ridePosScratch: { ts0: 0, s: 0, u: 0, h: 0 },
    rideLookScratch: { yaw: 0, pitch: 0 },
    flickerScratch: {
      sunVisible: 1,
      dayNightTransitionsPerS: 0,
      flickerHz: 0,
      bandPhase: 0,
      safePulseGain: 1,
      epilepsySafeClamped: false,
    },
    // `?flags=cylinder-light-sources`: the render worker picks its light fill from the page's flags once, at start, so the flicker reads them once too.
    lastEffectiveG: 1,
    lastWeightless: false,
    progressiveTrunkPending: Boolean(safeOpts.progressiveTrunkScan),
    progressiveGen: 0,
    progressiveQueue: [],
  };

  const cylinderSources = cylinderLightSourcesOn(app);
  const sampleFlicker = (
    spec: RingSpec,
    posS: number,
    posU: number,
    timeS: number,
    speedSMps: number,
    speedUMps: number,
    reducedMotion: boolean,
    out: TransitFlickerSample,
  ): void => {
    sampleShadowFlickerInto(
      spec,
      posS,
      posU,
      timeS,
      speedSMps,
      speedUMps,
      reducedMotion,
      cylinderSources,
      out,
    );
  };

  const ui = createEmptyTransitUiRefs();
  const renderSender: TransitRideSender | null = safeOpts.renderPort
    ? createTransitRideSender(safeOpts.renderPort)
    : null;
  const audioBridge = createTransitAudioBridge({
    spec: state.activeSpec,
    doc,
    win,
    nowMs: safeOpts.nowMs,
    enableAudio: safeOpts.enableAudio,
    createAudioContext: safeOpts.createAudioContext,
    createAudioHandle: safeOpts.createAudioHandle,
  });

  const discovery = createTransitDiscoveryHelpers({
    app,
    safeOpts,
    doc,
    win,
    state,
    ui,
    renderSender,
    audioBridge,
  });
  const actions = createTransitRideActions({
    app,
    win,
    state,
    audioBridge,
    discovery,
    sampleFlicker,
  });
  const stop = attachTransitBootListeners({
    app,
    safeOpts,
    doc,
    win,
    state,
    ui,
    renderSender,
    audioBridge,
    discovery,
    actions,
  });

  return {
    tick: actions.tick,
    getSnapshot: () => state.lastSnapshot,
    restoreRelay: (stationId?: string, stage?: WebTransitRelayStage) =>
      actions.restoreRelayInternal(stationId, stage),
    getRelayStage: discovery.getRelayStage,
    getTimetable: () => (state.hasTimetable ? state.timetableScratch : null),
    getCorridorContext: () => (state.hasCorridorContext ? state.corridorScratch : null),
    stop,
  };
}
