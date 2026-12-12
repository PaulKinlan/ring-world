// Eager core + bare-default panel registry and lazy-loaded panel descriptors (#4765, #5374).
// Dormant feature panels and inactive conditional panels stay out of the cold-boot `@arcward/ui`
// bundle until their trigger event, pre-mount dataset flag, or host state activates, preserving
// synchronous `<section data-panel>` slots and `#959` READY_EVENT replay semantics.
import {
  attachPhoneLayoutTriggers,
  attachTouchControlsTriggers,
  type ConditionalPanelSpec,
  destroySafely,
  isCoarsePointerDevice,
  isPhoneViewportActive,
  type LazySlotHandlers,
  startPanelLoad,
} from './conditional-stub.ts';
import audioCaptionsPanel from './panels/audio-captions/panel.ts';
import compassPanel from './panels/compass/panel.ts';
import controlsHintPanel from './panels/controls-hint/panel.ts';
import craftPanel from './panels/craft/panel.ts';
import helpPanel from './panels/help/panel.ts';
import modePanel from './panels/mode/panel.ts';
import optionsPanel from './panels/options/panel.ts';
import reticlePanel from './panels/reticle/panel.ts';
import ringPickerPanel from './panels/ring-picker/panel.ts';
import sharePanel from './panels/share/panel.ts';
import telemetryNoticePanel from './panels/telemetry-notice/panel.ts';
import timePanel from './panels/time/panel.ts';
import toolDockPanel from './panels/tool-dock/panel.ts';
import type { Panel, PanelArea, PanelContext, PanelInstance, UiApi, UiState } from './types.ts';

export {
  type ConditionalPanelSpec,
  type ConditionalSlot,
  installConditionalStub,
  type LazySlotHandlers,
} from './conditional-stub.ts';

export const EAGER_PANELS: readonly Panel[] = [
  audioCaptionsPanel,
  compassPanel,
  controlsHintPanel,
  craftPanel,
  helpPanel,
  modePanel,
  optionsPanel,
  reticlePanel,
  ringPickerPanel,
  sharePanel,
  telemetryNoticePanel,
  timePanel,
  toolDockPanel,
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

// Inline event and dataset constants keep dormant `panels/*/types.ts` modules out of the
// cold-boot `@arcward/web` onboarding chunk; `lazy.test.ts` enforces 1:1 parity with `types.ts`.
export type LazyMountEntry =
  | { readonly kind: 'eager'; readonly panel: Panel }
  | {
      readonly kind: 'dormant';
      readonly spec: DormantPanelSpec;
      readonly id: string;
      readonly area: PanelArea;
      readonly order: number;
      readonly devOnly?: boolean;
      readonly toggled?: boolean;
    }
  | {
      readonly kind: 'conditional';
      readonly spec: ConditionalPanelSpec;
      readonly id: string;
      readonly area: PanelArea;
      readonly order: number;
      readonly devOnly?: boolean;
      readonly toggled?: boolean;
    };

/** Builds canonical panel mount entries (custom override list or EAGER + DORMANT + CONDITIONAL partition). */
export function resolveMountEntries(
  panels: readonly Panel[] | undefined,
  dev: boolean | undefined,
): LazyMountEntry[] {
  if (panels) {
    return panels
      .filter((p) => dev || !p.devOnly)
      .map((panel) => ({ kind: 'eager' as const, panel }));
  }
  return [
    ...EAGER_PANELS.filter((p) => dev || !p.devOnly).map((panel) => ({
      kind: 'eager' as const,
      panel,
    })),
    ...DORMANT_PANEL_SPECS.map((spec) => ({
      kind: 'dormant' as const,
      spec,
      id: spec.id,
      area: spec.area,
      order: spec.order,
    })),
    ...CONDITIONAL_PANEL_SPECS.filter((spec) => dev || !spec.devOnly).map((spec) => ({
      kind: 'conditional' as const,
      spec,
      id: spec.id,
      area: spec.area,
      order: spec.order,
      devOnly: spec.devOnly,
      toggled: spec.toggled,
    })),
  ].sort((a, b) => {
    const orderA = a.kind === 'eager' ? a.panel.order : a.order;
    const orderB = b.kind === 'eager' ? b.panel.order : b.order;
    const idA = a.kind === 'eager' ? a.panel.id : a.id;
    const idB = b.kind === 'eager' ? b.panel.id : b.id;
    return orderA - orderB || idA.localeCompare(idB);
  });
}

export const DORMANT_PANEL_SPECS: readonly DormantPanelSpec[] = [
  {
    id: 'a11y-settings',
    area: 'bottom-left',
    order: 74,
    events: ['arcward:a11y-settings'],
    readyEvent: 'arcward:a11y-settings-ready',
    load: () => import('./panels/a11y-settings/panel.ts'),
  },
  {
    id: 'artifacts',
    area: 'bottom-left',
    order: 55,
    events: ['arcward:physical-artifacts'],
    readyEvent: 'arcward:physical-artifacts-ready',
    load: () => import('./panels/artifacts/panel.ts'),
  },
  {
    id: 'building',
    area: 'top-right',
    order: 8,
    events: ['arcward:building'],
    readyEvent: 'arcward:building-ready',
    load: () => import('./panels/building/panel.ts'),
  },
  {
    id: 'cairns',
    area: 'bottom-left',
    order: 54,
    events: ['arcward:signal-cairns'],
    readyEvent: 'arcward:signal-cairns-ready',
    load: () => import('./panels/cairns/panel.ts'),
  },
  {
    id: 'caves-hud',
    area: 'bottom-left',
    order: 35,
    events: ['arcward:caves-hud'],
    readyEvent: 'arcward:caves-hud-ready',
    load: () => import('./panels/caves-hud/panel.ts'),
  },
  {
    id: 'chord-arc',
    area: 'bottom-right',
    order: 6,
    events: ['arcward:chord-drive'],
    readyEvent: 'arcward:chord-drive-ready',
    load: () => import('./panels/chord-arc/panel.ts'),
  },
  {
    id: 'coriolis-hops',
    area: 'bottom-left',
    order: 26,
    events: ['arcward:coriolis-hops'],
    readyEvent: 'arcward:coriolis-hops-ready',
    load: () => import('./panels/coriolis-hops/panel.ts'),
  },
  {
    id: 'echo-stones',
    area: 'bottom-left',
    order: 55,
    events: ['arcward:echo-stones'],
    readyEvent: 'arcward:echo-stones-ready',
    datasetKey: 'awEchoStonesEnabled',
    load: () => import('./panels/echo-stones/panel.ts'),
  },
  {
    id: 'fauna-guide',
    area: 'bottom-left',
    order: 60,
    events: ['arcward:fauna-guide'],
    readyEvent: 'arcward:fauna-guide-ready',
    load: () => import('./panels/fauna-guide/panel.ts'),
  },
  {
    id: 'field-journal',
    area: 'bottom-left',
    order: 68,
    events: ['arcward:field-journal'],
    readyEvent: 'arcward:field-journal-ready',
    load: () => import('./panels/field-journal/panel.ts'),
  },
  {
    id: 'flag-hub',
    area: 'bottom-left',
    order: 78,
    events: ['arcward:flag-hub'],
    readyEvent: 'arcward:flag-hub-ready',
    load: () => import('./panels/flag-hub/panel.ts'),
  },
  {
    id: 'flight-overdrive',
    area: 'bottom-right',
    order: 2,
    events: ['arcward:flight-overdrive'],
    readyEvent: 'arcward:flight-overdrive-ready',
    load: () => import('./panels/flight-overdrive/panel.ts'),
  },
  {
    id: 'gear',
    area: 'bottom-left',
    order: 75,
    events: ['arcward:gear'],
    readyEvent: 'arcward:gear-ready',
    load: () => import('./panels/gear/panel.ts'),
  },
  {
    id: 'hydro-skimmer',
    area: 'bottom-left',
    order: 28,
    events: ['arcward:hydro-skimmer'],
    readyEvent: 'arcward:hydro-skimmer-ready',
    load: () => import('./panels/hydro-skimmer/panel.ts'),
  },
  {
    id: 'inventory',
    area: 'bottom-left',
    order: 67,
    events: ['arcward:inventory'],
    readyEvent: 'arcward:inventory-ready',
    load: () => import('./panels/inventory/panel.ts'),
  },
  {
    id: 'presence',
    area: 'top-left',
    order: 20,
    events: ['arcward:sky-arch-beacons'],
    readyAction: { event: 'arcward:sky-arch-beacons-action', detail: { type: 'ready' } },
    load: () => import('./panels/presence/panel.ts'),
  },
  {
    id: 'rim-ascender',
    area: 'bottom-left',
    order: 27,
    events: ['arcward:rim-ascender'],
    readyEvent: 'arcward:rim-ascender-ready',
    load: () => import('./panels/rim-ascender/panel.ts'),
  },
  {
    id: 'script-decoder',
    area: 'bottom-left',
    order: 70,
    events: ['arcward:script-decoder'],
    readyEvent: 'arcward:script-decoder-ready',
    load: () => import('./panels/script-decoder/panel.ts'),
  },
  {
    id: 'survey-callouts',
    area: 'top-left',
    order: 99,
    events: ['arcward:ui-survey-callouts'],
    readyEvent: 'arcward:ui-survey-callouts-ready',
    datasetKey: 'awSurveyCalloutsEnabled',
    load: () => import('./panels/survey-callouts/panel.ts'),
  },
  {
    id: 'survival',
    area: 'bottom-left',
    order: 66,
    events: ['arcward:survival'],
    readyEvent: 'arcward:survival-ready',
    load: () => import('./panels/survival/panel.ts'),
  },
  {
    id: 'thermals',
    area: 'bottom-left',
    order: 25,
    events: ['arcward:ring-thermals'],
    readyEvent: 'arcward:ring-thermals-ready',
    load: () => import('./panels/thermals/panel.ts'),
  },
  {
    id: 'transit-ride',
    area: 'bottom-left',
    order: 72,
    events: ['arcward:transit-ride'],
    readyEvent: 'arcward:transit-ride-ready',
    load: () => import('./panels/transit-ride/panel.ts'),
  },
  {
    id: 'universe-chart',
    area: 'bottom-left',
    order: 76,
    events: ['arcward:universe-chart'],
    readyEvent: 'arcward:universe-chart-ready',
    load: () => import('./panels/universe-chart/panel.ts'),
  },
  {
    id: 'weather-hud',
    area: 'bottom-left',
    order: 32,
    events: ['arcward:weather-precip'],
    readyEvent: 'arcward:weather-precip-ready',
    load: () => import('./panels/weather-hud/panel.ts'),
  },
  {
    id: 'world-lab',
    area: 'top-right',
    order: 6,
    events: ['arcward:world-lab'],
    readyEvent: 'arcward:world-lab-ready',
    load: () => import('./panels/world-lab/panel.ts'),
  },
  {
    id: 'world-markings',
    area: 'top-right',
    order: 7,
    events: ['arcward:world-markings'],
    readyAction: { event: 'arcward:world-markings-action', detail: { type: 'ready' } },
    load: () => import('./panels/world-markings/panel.ts'),
  },
];

function isExploreActive(api: UiApi, state: Readonly<UiState>): boolean {
  if (api.explore !== undefined) return Boolean(api.explore);
  const flags = state.address?.flags;
  return Array.isArray(flags) && flags.includes('ui-atlas-and-waypoints');
}

export const CONDITIONAL_PANEL_SPECS: readonly ConditionalPanelSpec[] = [
  {
    id: 'atlas',
    area: 'bottom-right',
    order: 5,
    when: isExploreActive,
    load: () => import('./panels/atlas/panel.ts'),
  },
  {
    id: 'discovery-toast',
    area: 'top-left',
    order: 54,
    when: isExploreActive,
    load: () => import('./panels/discovery-toast/panel.ts'),
  },
  {
    id: 'errors',
    area: 'bottom-right',
    order: 10,
    devOnly: true,
    bufferRecords: 'errors',
    when: (api) => Boolean(api.dev),
    load: () => import('./panels/errors/panel.ts'),
  },
  {
    id: 'mobile-menu',
    area: 'top-right',
    order: -100,
    when: (api, _state, extra) =>
      Boolean(api.mobileLayout) && isPhoneViewportActive(extra?.win ?? null),
    attachTriggers: attachPhoneLayoutTriggers,
    load: () => import('./panels/mobile-menu/panel.ts'),
  },
  {
    id: 'perf-hud',
    area: 'top-right',
    order: 20,
    toggled: true,
    bufferRecords: 'perf',
    when: (api, _state, extra) => Boolean(api.dev || extra?.hudShown),
    load: () => import('./panels/perf-hud/panel.ts'),
  },
  {
    id: 'survey-readout',
    area: 'top-right',
    order: 10,
    when: (_api, state) => state.survey !== null,
    load: () => import('./panels/survey-readout/panel.ts'),
  },
  {
    id: 'touch-controls',
    area: 'bottom-right',
    order: 100,
    when: (api, _state, extra) =>
      Boolean(api.setVirtualAction) &&
      (extra?.el.dataset?.awTouchSeen === '1' || isCoarsePointerDevice(extra?.win ?? null)),
    attachTriggers: attachTouchControlsTriggers,
    load: () => import('./panels/touch-controls/panel.ts'),
  },
  {
    id: 'waypoints',
    area: 'top-left',
    order: 52,
    when: isExploreActive,
    load: () => import('./panels/waypoints/panel.ts'),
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
      destroySafely(inst);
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
    startPanelLoad(
      spec.load,
      () => cancelled || mounted || handlers.isDestroyed(),
      mountLoadedPanel,
      (err) => {
        bufferedByType.clear();
        detachTriggerListeners();
        handlers.onLoadError(err);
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
