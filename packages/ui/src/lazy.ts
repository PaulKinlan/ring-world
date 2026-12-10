// Eager core + bare-default panel registry and lazy-loaded dormant panel descriptors (#4765).
// Dormant feature panels stay out of the cold-boot `@arcward/ui` bundle until their trigger
// event or pre-mount dataset flag activates, preserving synchronous `<section data-panel>` slots
// and `#959` READY_EVENT replay semantics.
import { A11Y_SETTINGS_EVENT, A11Y_SETTINGS_READY_EVENT } from './panels/a11y-settings/types.ts';
import {
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
} from './panels/artifacts/types.ts';
import atlasPanel from './panels/atlas/panel.ts';
import audioCaptionsPanel from './panels/audio-captions/panel.ts';
import { BUILDING_HUD_EVENT, BUILDING_READY_EVENT } from './panels/building/types.ts';
import { SIGNAL_CAIRNS_EVENT, SIGNAL_CAIRNS_READY_EVENT } from './panels/cairns/types.ts';
import { CAVES_HUD_EVENT, CAVES_HUD_READY_EVENT } from './panels/caves-hud/types.ts';
import chordArcPanel from './panels/chord-arc/panel.ts';
import compassPanel from './panels/compass/panel.ts';
import controlsHintPanel from './panels/controls-hint/panel.ts';
import { CORIOLIS_HOPS_EVENT, CORIOLIS_HOPS_READY_EVENT } from './panels/coriolis-hops/types.ts';
import craftPanel from './panels/craft/panel.ts';
import discoveryToastPanel from './panels/discovery-toast/panel.ts';
import {
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
} from './panels/echo-stones/types.ts';
import errorsPanel from './panels/errors/panel.ts';
import { FAUNA_GUIDE_EVENT, FAUNA_GUIDE_READY_EVENT } from './panels/fauna-guide/types.ts';
import fieldJournalPanel from './panels/field-journal/panel.ts';
import { FLAG_HUB_EVENT, FLAG_HUB_READY_EVENT } from './panels/flag-hub/types.ts';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
} from './panels/flight-overdrive/types.ts';
import { GEAR_HUD_EVENT, GEAR_READY_EVENT } from './panels/gear/types.ts';
import helpPanel from './panels/help/panel.ts';
import { HYDRO_SKIMMER_EVENT, HYDRO_SKIMMER_READY_EVENT } from './panels/hydro-skimmer/types.ts';
import { INVENTORY_HUD_EVENT, INVENTORY_READY_EVENT } from './panels/inventory/types.ts';
import mobileMenuPanel from './panels/mobile-menu/panel.ts';
import modePanel from './panels/mode/panel.ts';
import optionsPanel from './panels/options/panel.ts';
import perfHudPanel from './panels/perf-hud/panel.ts';
import presencePanel from './panels/presence/panel.ts';
import reticlePanel from './panels/reticle/panel.ts';
import { RIM_ASCENDER_EVENT, RIM_ASCENDER_READY_EVENT } from './panels/rim-ascender/types.ts';
import ringPickerPanel from './panels/ring-picker/panel.ts';
import { SCRIPT_DECODER_EVENT, SCRIPT_DECODER_READY_EVENT } from './panels/script-decoder/types.ts';
import sharePanel from './panels/share/panel.ts';
import {
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
} from './panels/survey-callouts/types.ts';
import surveyReadoutPanel from './panels/survey-readout/panel.ts';
import { SURVIVAL_HUD_EVENT, SURVIVAL_READY_EVENT } from './panels/survival/types.ts';
import telemetryNoticePanel from './panels/telemetry-notice/panel.ts';
import thermalsPanel from './panels/thermals/panel.ts';
import timePanel from './panels/time/panel.ts';
import toolDockPanel from './panels/tool-dock/panel.ts';
import touchControlsPanel from './panels/touch-controls/panel.ts';
import { TRANSIT_RIDE_EVENT, TRANSIT_RIDE_READY_EVENT } from './panels/transit-ride/types.ts';
import { UNIVERSE_CHART_EVENT, UNIVERSE_CHART_READY_EVENT } from './panels/universe-chart/types.ts';
import waypointsPanel from './panels/waypoints/panel.ts';
import {
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
} from './panels/weather-hud/types.ts';
import { WORLD_LAB_EVENT, WORLD_LAB_READY_EVENT } from './panels/world-lab/types.ts';
import {
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
} from './panels/world-markings/types.ts';
import type { Panel, PanelArea, PanelContext, PanelInstance } from './types.ts';

export const EAGER_PANELS: readonly Panel[] = [
  atlasPanel,
  audioCaptionsPanel,
  chordArcPanel,
  compassPanel,
  controlsHintPanel,
  craftPanel,
  discoveryToastPanel,
  errorsPanel,
  fieldJournalPanel,
  helpPanel,
  mobileMenuPanel,
  modePanel,
  optionsPanel,
  perfHudPanel,
  presencePanel,
  reticlePanel,
  ringPickerPanel,
  sharePanel,
  surveyReadoutPanel,
  telemetryNoticePanel,
  thermalsPanel,
  timePanel,
  toolDockPanel,
  touchControlsPanel,
  waypointsPanel,
];

export interface DormantPanelSpec {
  readonly id: string;
  readonly area: PanelArea;
  readonly order: number;
  readonly events: readonly string[];
  readonly readyEvent?: string;
  readonly readyAction?: {
    readonly event: string;
    readonly detail: Readonly<Record<string, unknown>>;
  };
  readonly datasetKey?: string;
  readonly load: () => Promise<{ readonly default: Panel }>;
}

export const DORMANT_PANEL_SPECS: readonly DormantPanelSpec[] = [
  {
    id: 'a11y-settings',
    area: 'bottom-left',
    order: 74,
    events: [A11Y_SETTINGS_EVENT],
    readyEvent: A11Y_SETTINGS_READY_EVENT,
    load: () => import('./panels/a11y-settings/panel.ts'),
  },
  {
    id: 'artifacts',
    area: 'bottom-left',
    order: 55,
    events: [PHYSICAL_ARTIFACTS_EVENT],
    readyEvent: PHYSICAL_ARTIFACTS_READY_EVENT,
    load: () => import('./panels/artifacts/panel.ts'),
  },
  {
    id: 'building',
    area: 'bottom-left',
    order: 69,
    events: [BUILDING_HUD_EVENT],
    readyEvent: BUILDING_READY_EVENT,
    load: () => import('./panels/building/panel.ts'),
  },
  {
    id: 'cairns',
    area: 'bottom-left',
    order: 54,
    events: [SIGNAL_CAIRNS_EVENT],
    readyEvent: SIGNAL_CAIRNS_READY_EVENT,
    load: () => import('./panels/cairns/panel.ts'),
  },
  {
    id: 'caves-hud',
    area: 'bottom-left',
    order: 35,
    events: [CAVES_HUD_EVENT],
    readyEvent: CAVES_HUD_READY_EVENT,
    load: () => import('./panels/caves-hud/panel.ts'),
  },
  {
    id: 'coriolis-hops',
    area: 'bottom-left',
    order: 26,
    events: [CORIOLIS_HOPS_EVENT],
    readyEvent: CORIOLIS_HOPS_READY_EVENT,
    load: () => import('./panels/coriolis-hops/panel.ts'),
  },
  {
    id: 'echo-stones',
    area: 'bottom-left',
    order: 55,
    events: [ECHO_STONES_EVENT],
    readyEvent: ECHO_STONES_READY_EVENT,
    datasetKey: ECHO_STONES_DATASET_KEY,
    load: () => import('./panels/echo-stones/panel.ts'),
  },
  {
    id: 'fauna-guide',
    area: 'bottom-left',
    order: 60,
    events: [FAUNA_GUIDE_EVENT],
    readyEvent: FAUNA_GUIDE_READY_EVENT,
    load: () => import('./panels/fauna-guide/panel.ts'),
  },
  {
    id: 'flag-hub',
    area: 'bottom-left',
    order: 78,
    events: [FLAG_HUB_EVENT],
    readyEvent: FLAG_HUB_READY_EVENT,
    load: () => import('./panels/flag-hub/panel.ts'),
  },
  {
    id: 'flight-overdrive',
    area: 'bottom-right',
    order: 2,
    events: [FLIGHT_OVERDRIVE_EVENT],
    readyEvent: FLIGHT_OVERDRIVE_READY_EVENT,
    load: () => import('./panels/flight-overdrive/panel.ts'),
  },
  {
    id: 'gear',
    area: 'bottom-left',
    order: 75,
    events: [GEAR_HUD_EVENT],
    readyEvent: GEAR_READY_EVENT,
    load: () => import('./panels/gear/panel.ts'),
  },
  {
    id: 'hydro-skimmer',
    area: 'bottom-left',
    order: 28,
    events: [HYDRO_SKIMMER_EVENT],
    readyEvent: HYDRO_SKIMMER_READY_EVENT,
    load: () => import('./panels/hydro-skimmer/panel.ts'),
  },
  {
    id: 'inventory',
    area: 'bottom-left',
    order: 67,
    events: [INVENTORY_HUD_EVENT],
    readyEvent: INVENTORY_READY_EVENT,
    load: () => import('./panels/inventory/panel.ts'),
  },
  {
    id: 'rim-ascender',
    area: 'bottom-left',
    order: 27,
    events: [RIM_ASCENDER_EVENT],
    readyEvent: RIM_ASCENDER_READY_EVENT,
    load: () => import('./panels/rim-ascender/panel.ts'),
  },
  {
    id: 'script-decoder',
    area: 'bottom-left',
    order: 70,
    events: [SCRIPT_DECODER_EVENT],
    readyEvent: SCRIPT_DECODER_READY_EVENT,
    load: () => import('./panels/script-decoder/panel.ts'),
  },
  {
    id: 'survey-callouts',
    area: 'top-left',
    order: 99,
    events: [SURVEY_CALLOUTS_EVENT],
    readyEvent: SURVEY_CALLOUTS_READY_EVENT,
    datasetKey: SURVEY_CALLOUTS_DATASET_KEY,
    load: () => import('./panels/survey-callouts/panel.ts'),
  },
  {
    id: 'survival',
    area: 'bottom-left',
    order: 66,
    events: [SURVIVAL_HUD_EVENT],
    readyEvent: SURVIVAL_READY_EVENT,
    load: () => import('./panels/survival/panel.ts'),
  },
  {
    id: 'transit-ride',
    area: 'bottom-left',
    order: 72,
    events: [TRANSIT_RIDE_EVENT],
    readyEvent: TRANSIT_RIDE_READY_EVENT,
    load: () => import('./panels/transit-ride/panel.ts'),
  },
  {
    id: 'universe-chart',
    area: 'bottom-left',
    order: 76,
    events: [UNIVERSE_CHART_EVENT],
    readyEvent: UNIVERSE_CHART_READY_EVENT,
    load: () => import('./panels/universe-chart/panel.ts'),
  },
  {
    id: 'weather-hud',
    area: 'bottom-left',
    order: 32,
    events: [WEATHER_PRECIP_HUD_EVENT],
    readyEvent: WEATHER_PRECIP_HUD_READY_EVENT,
    load: () => import('./panels/weather-hud/panel.ts'),
  },
  {
    id: 'world-lab',
    area: 'top-right',
    order: 6,
    events: [WORLD_LAB_EVENT],
    readyEvent: WORLD_LAB_READY_EVENT,
    load: () => import('./panels/world-lab/panel.ts'),
  },
  {
    id: 'world-markings',
    area: 'bottom-left',
    order: 58,
    events: [WORLD_MARKINGS_EVENT],
    readyAction: { event: WORLD_MARKINGS_ACTION_EVENT, detail: { type: 'ready' } },
    load: () => import('./panels/world-markings/panel.ts'),
  },
];

/** Returns true when a dormant trigger payload represents an inactive/off state rather than activation. */
export function isDormantDeactivationEvent(event: Event): boolean {
  const detail = (event as CustomEvent<unknown> | undefined)?.detail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return true;
  const rec = detail as Record<string, unknown>;
  if (Object.hasOwn(rec, 'active') && rec.active !== true) return true;
  if (Object.hasOwn(rec, 'enabled') && rec.enabled !== true) return true;
  if (
    !Object.hasOwn(rec, 'active') &&
    !Object.hasOwn(rec, 'enabled') &&
    Object.hasOwn(rec, 'visible') &&
    rec.visible === false &&
    rec.open !== true
  ) {
    return true;
  }
  return false;
}

interface CapturedListener {
  readonly type: string;
  readonly listener: EventListenerOrEventListenerObject;
}

function invokeEventListener(
  listener: EventListenerOrEventListenerObject,
  target: EventTarget,
  event: Event,
): void {
  if (typeof listener === 'function') {
    listener.call(target, event);
  } else {
    listener.handleEvent(event);
  }
}

export interface LazySlotHandlers {
  readonly isDestroyed: () => boolean;
  readonly onMounted: (panel: Panel, inst: PanelInstance) => void;
  readonly onLoadError: (err: unknown) => void;
  readonly onMountError: (err: unknown) => void;
}

/**
 * Installs a lightweight dormant listener stub for `spec` onto `doc`, buffering triggering events
 * and dynamically loading `spec.load()` on first activation. Returning a `PanelInstance` whose
 * `destroy()` cleanly cancels pending loads and listeners.
 */
export function installDormantStub(
  spec: DormantPanelSpec,
  ctx: PanelContext,
  handlers: LazySlotHandlers,
): PanelInstance {
  const doc = ctx.el.ownerDocument;
  let cancelled = false;
  let loading = false;
  let mounted = false;
  let listenersDetached = false;
  const bufferedByType = new Map<string, Event>();
  const docTriggerSet = new Set(spec.events);

  const detachTriggerListeners = () => {
    if (listenersDetached) return;
    listenersDetached = true;
    for (const type of spec.events) {
      doc.removeEventListener(type, onDocTrigger);
    }
  };

  const mountLoadedPanel = (realPanel: Panel) => {
    if (cancelled || mounted || handlers.isDestroyed()) return;
    mounted = true;
    detachTriggerListeners();

    const captured: CapturedListener[] = [];
    const liveTypesDuringMount = new Set<string>();
    const onLiveDoc = (e: Event) => liveTypesDuringMount.add(e.type);

    for (const type of spec.events) doc.addEventListener(type, onLiveDoc);

    const prevDocAdd = doc.addEventListener;
    doc.addEventListener = function interceptDocAdd(
      this: Document,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (listener && docTriggerSet.has(type)) {
        captured.push({ type, listener });
      }
      return prevDocAdd.call(this, type, listener as EventListenerOrEventListenerObject, options);
    } as Document['addEventListener'];

    let inst: PanelInstance | undefined;
    try {
      inst = realPanel.mount(ctx) ?? {};
    } catch (err) {
      bufferedByType.clear();
      handlers.onMountError(err);
      return;
    } finally {
      doc.addEventListener = prevDocAdd;
      for (const type of spec.events) doc.removeEventListener(type, onLiveDoc);
    }

    if (cancelled || handlers.isDestroyed()) {
      bufferedByType.clear();
      try {
        inst?.destroy?.();
      } catch {
        // Ignore teardown errors if host destroyed mid-mount.
      }
      return;
    }

    handlers.onMounted(realPanel, inst);

    for (const event of bufferedByType.values()) {
      if (liveTypesDuringMount.has(event.type)) continue;
      for (const entry of captured) {
        if (entry.type === event.type) {
          invokeEventListener(entry.listener, doc, event);
        }
      }
    }
    bufferedByType.clear();
  };

  const startLoad = () => {
    if (loading || cancelled || mounted || handlers.isDestroyed()) return;
    loading = true;
    spec.load().then(
      (mod) => {
        if (cancelled || mounted || handlers.isDestroyed()) {
          bufferedByType.clear();
          return;
        }
        mountLoadedPanel(mod.default);
      },
      (err) => {
        bufferedByType.clear();
        detachTriggerListeners();
        if (!cancelled && !handlers.isDestroyed()) {
          handlers.onLoadError(err);
        }
      },
    );
  };

  const onDocTrigger = (event: Event) => {
    if (cancelled || mounted || handlers.isDestroyed()) return;
    if (!loading && isDormantDeactivationEvent(event)) return;
    bufferedByType.delete(event.type);
    bufferedByType.set(event.type, event);
    startLoad();
  };

  try {
    for (const type of spec.events) {
      doc.addEventListener(type, onDocTrigger);
    }
  } catch {
    // Ignore minimal host documents that lack listener methods.
  }

  // `#959` async startup safety: probe pre-booted dataset flags and active feature controllers
  // right after attaching listeners.
  if (spec.datasetKey && doc.documentElement?.dataset?.[spec.datasetKey] === '1') {
    startLoad();
  } else if (typeof CustomEvent === 'function') {
    try {
      if (spec.readyEvent) {
        doc.dispatchEvent(new CustomEvent(spec.readyEvent));
      } else if (spec.readyAction) {
        doc.dispatchEvent(
          new CustomEvent(spec.readyAction.event, { detail: spec.readyAction.detail }),
        );
      }
    } catch {
      // Ignore throwing pre-mount probe listeners.
    }
  }

  return {
    destroy() {
      if (cancelled) return;
      cancelled = true;
      detachTriggerListeners();
      bufferedByType.clear();
    },
  };
}
