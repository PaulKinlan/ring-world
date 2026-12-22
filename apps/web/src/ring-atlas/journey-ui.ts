// Interactive DOM controller for `#5989` Ring Atlas Journey Planner.
// Zero-`innerHTML`, keyboard/touch accessible, performs zero planning while atlas is closed,
// and discards stale async plans across ring switches or cancellations.
import {
  fromAbsS,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { ringTimeS } from '@arcward/sim';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  drawJourneyOnSvgMap,
  renderActiveJourneyBar,
  renderJourneyModeButtons,
  renderJourneyOptionCard,
} from './journey-card.ts';
import { buildJourneyCandidates, resolveJourneyVehicleAvailability } from './journey-env.ts';
import { planJourneyAsync } from './journey-planner.ts';
import type {
  ActiveJourneyState,
  JourneyEnvironmentAdapter,
  JourneyOption,
  JourneyPlaceCandidate,
  JourneyPlanResult,
  JourneyVehicleAvailability,
  JourneyVehicleMode,
} from './journey-types.ts';
import type { AtlasPathKind, RingAtlasBookmark } from './types.ts';

export interface JourneyUiHost {
  readonly doc: Document;
  readonly app: App;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly isOpen: () => boolean;
  readonly getSpec: () => RingSpec | undefined;
  readonly getAddress: () => WorldAddress;
  readonly getRingKey: () => string;
  readonly getPathKind: () => AtlasPathKind;
  readonly getBookmarks: () => readonly RingAtlasBookmark[];
  readonly getPose: () => { readonly pos: RingPos; readonly mode: 'walk' | 'fly' };
  readonly getSelectedTarget: () => { s: number; u: number; h?: number; label?: string } | null;
  readonly setTargetMarker: (
    t: { s: number; u: number; h?: number; label?: string } | null,
  ) => void;
  readonly renderMap: () => void;
  readonly setNotice: (msg: string) => void;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly getAvailabilityOverride?: () => JourneyVehicleAvailability | undefined;
  readonly envFactory?: (spec: RingSpec, flags: readonly string[]) => JourneyEnvironmentAdapter;
  readonly yieldStep?: () => Promise<void>;
}

export interface AtlasJourneyController {
  readonly element: HTMLElement;
  refreshCandidates(): void;
  setDestination(dest: JourneyPlaceCandidate | string): Promise<JourneyPlanResult | null>;
  setVehicleMode(mode: JourneyVehicleMode): Promise<JourneyPlanResult | null>;
  planNow(): Promise<JourneyPlanResult | null>;
  selectOption(id: 'direct' | 'scenic'): void;
  startRoute(id?: 'direct' | 'scenic'): ActiveJourneyState | null;
  skipStop(): ActiveJourneyState | null;
  advanceStop(): ActiveJourneyState | null;
  cancelRoute(): void;
  onRingSwitched(): void;
  getPlan(): JourneyPlanResult | null;
  getSelectedOption(): JourneyOption | null;
  getActiveJourney(): ActiveJourneyState | null;
  drawOnSvgMap(
    svgEl: Element,
    createSvgEl: (tag: string, attrs: Record<string, string | number>) => Element,
    coordToSvgXY: (sVal: number, uVal: number) => { readonly x: number; readonly y: number },
    circM: number,
    mapW: number,
  ): void;
  stop(): void;
}

function resolveClock(
  app: App,
): { readonly nowMs: number; readonly nowGameS: number; readonly rate: number } | null {
  const nowMs = app.ringNowMs?.() ?? Date.now();
  const spec = app.spec;
  if (app.ringRealTime === true && spec) {
    try {
      return { nowMs, nowGameS: ringTimeS(spec, nowMs), rate: 1 };
    } catch {
      return null;
    }
  }
  try {
    const cur = app.readCurrentView?.();
    if (cur && Number.isFinite(cur.timeS)) {
      return { nowMs, nowGameS: cur.timeS, rate: 1 };
    }
  } catch {
    // Ignore readCurrentView errors on mocks.
  }
  return null;
}

function wireChipArrowKeys(group: HTMLElement): void {
  group.addEventListener('keydown', (ev: Event) => {
    const ke = ev as KeyboardEvent;
    if (ke.key !== 'ArrowRight' && ke.key !== 'ArrowLeft') return;
    const btns = Array.from(group.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
    if (btns.length < 2) return;
    const idx = btns.indexOf(ke.target as HTMLButtonElement);
    if (idx < 0) return;
    ke.preventDefault();
    const next = (idx + (ke.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length;
    btns[next]?.focus();
  });
}

/** Creates and wires the Plan Journey section inside the Ring Atlas dialog. */
export function attachAtlasJourneySection(host: JourneyUiHost): AtlasJourneyController {
  const doc = host.doc;
  let stopped = false;
  let planGen = 0;
  let ringGen = 0;
  let candidates: JourneyPlaceCandidate[] = [];
  let customDest: JourneyPlaceCandidate | null = null;
  let selectedDestId = '';
  let requestedMode: JourneyVehicleMode | null = null;
  let lastPlan: JourneyPlanResult | null = null;
  let selectedOptionId: 'direct' | 'scenic' = 'direct';
  let activeJourney: ActiveJourneyState | null = null;
  let trackedWaypointLabel: string | null = null;
  let trackedWaypointId: number | null = null;
  let lastCraftTierSeen = '';
  const modeButtons = new Map<JourneyVehicleMode, HTMLButtonElement>();

  const section = doc.createElement('section');
  section.className = 'aw-atlas-section';
  section.setAttribute('data-section', 'atlas-journey');

  const headerRow = doc.createElement('div');
  headerRow.className = 'aw-atlas-row';
  const title = doc.createElement('h3');
  title.className = 'aw-atlas-section-title';
  title.textContent = 'Plan Journey (Terrain, Weather & Craft)';
  const perfBadge = doc.createElement('span');
  perfBadge.className = 'aw-atlas-badge';
  perfBadge.setAttribute('data-atlas-journey-perf', 'true');
  headerRow.appendChild(title);
  headerRow.appendChild(perfBadge);

  const controlsRow = doc.createElement('div');
  controlsRow.className = 'aw-atlas-row';
  const destSelect = doc.createElement('select');
  destSelect.className = 'aw-atlas-search-input';
  destSelect.setAttribute('aria-label', 'Journey destination');
  destSelect.setAttribute('data-atlas-journey', 'destination');
  const planBtn = doc.createElement('button');
  planBtn.type = 'button';
  planBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
  planBtn.setAttribute('data-action', 'plan-journey');
  planBtn.textContent = 'Plan Journey';
  const pinTargetBtn = doc.createElement('button');
  pinTargetBtn.type = 'button';
  pinTargetBtn.className = 'aw-atlas-btn';
  pinTargetBtn.setAttribute('data-action', 'plan-selected-target');
  pinTargetBtn.textContent = 'Use Map Target';
  controlsRow.appendChild(destSelect);
  controlsRow.appendChild(planBtn);
  controlsRow.appendChild(pinTargetBtn);

  const modeGroup = doc.createElement('div');
  modeGroup.className = 'aw-atlas-row';
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', 'Travel mode');
  modeGroup.setAttribute('data-journey-modes', 'true');
  wireChipArrowKeys(modeGroup);

  const noteLine = doc.createElement('div');
  noteLine.className = 'aw-atlas-item-meta';
  noteLine.setAttribute('data-journey-note', 'true');

  const optionsList = doc.createElement('div');
  optionsList.className = 'aw-atlas-list';
  optionsList.setAttribute('data-journey-options', 'true');

  const activeBox = doc.createElement('div');
  activeBox.className = 'aw-atlas-item';
  activeBox.setAttribute('data-journey-active', 'true');
  activeBox.hidden = true;

  section.appendChild(headerRow);
  section.appendChild(controlsRow);
  section.appendChild(modeGroup);
  section.appendChild(noteLine);
  section.appendChild(optionsList);
  section.appendChild(activeBox);

  const getAvailability = (): JourneyVehicleAvailability =>
    host.getAvailabilityOverride?.() ?? resolveJourneyVehicleAvailability(host.app);

  const renderModes = (): void => {
    const avail = getAvailability();
    const activeMode =
      lastPlan?.selectedMode ??
      (requestedMode && avail.unlockedModes.includes(requestedMode)
        ? requestedMode
        : (avail.unlockedModes[avail.unlockedModes.length - 1] ?? null));
    renderJourneyModeButtons(
      doc,
      modeGroup,
      avail,
      activeMode,
      (m) => {
        void setVehicleMode(m);
      },
      modeButtons,
    );
  };

  const renderActiveBar = (): void => {
    renderActiveJourneyBar(doc, activeBox, activeJourney, {
      onAdvance: () => advanceStop(),
      onSkip: () => skipStop(),
      onCancel: () => cancelRoute(),
    });
  };

  const renderPlanResults = (): void => {
    renderModes();
    optionsList.replaceChildren();
    renderActiveBar();
    if (!lastPlan) {
      perfBadge.textContent = host.isOpen() ? 'Select destination to plan' : 'Idle until open';
      noteLine.textContent =
        'Choose any landmark, bookmark, pin, or map coordinate to compare Direct vs. Scenic options.';
      return;
    }
    perfBadge.textContent = `${lastPlan.computeTimeMs.toFixed(1)} ms · ${lastPlan.sampleCount} samples`;
    const notes: string[] = [];
    if (lastPlan.availableModes.length === 0) notes.push('No usable vehicle available.');
    if (lastPlan.scenicOmittedReason) notes.push(lastPlan.scenicOmittedReason);
    if (lastPlan.fastTravelNote) notes.push(lastPlan.fastTravelNote);
    noteLine.textContent = notes.join(' ');

    for (const opt of lastPlan.options) {
      optionsList.appendChild(
        renderJourneyOptionCard(doc, opt, opt.id === selectedOptionId, {
          onPreview: selectOption,
          onStart: (id) => startRoute(id),
          onCopyAddress: (addr) => {
            void host.copyText(addr).then((ok) => {
              host.setNotice(ok ? `Copied address: ${addr}` : addr);
            });
          },
        }),
      );
    }
  };

  const refreshCandidates = (): void => {
    const spec = host.getSpec();
    if (!spec) {
      candidates = [];
      destSelect.replaceChildren();
      renderPlanResults();
      return;
    }
    candidates = buildJourneyCandidates({
      spec,
      address: host.getAddress(),
      originPos: host.getPose().pos,
      bookmarks: host.getBookmarks(),
      watchedRingKey: host.getRingKey(),
      extraCandidates: customDest ? [customDest] : [],
      storage: host.storage,
    });
    destSelect.replaceChildren();
    for (const c of candidates) {
      const optEl = doc.createElement('option');
      optEl.value = c.id;
      optEl.textContent = `${c.name} (${c.category})`;
      destSelect.appendChild(optEl);
    }
    if (!candidates.some((c) => c.id === selectedDestId)) {
      selectedDestId = candidates[0]?.id ?? '';
    }
    destSelect.value = selectedDestId;
    renderModes();
    renderActiveBar();
  };

  const sendStopWaypoint = (stop: { readonly pos: RingPos; readonly name: string }): void => {
    trackedWaypointLabel = stop.name;
    trackedWaypointId = null;
    try {
      host.app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: stop.pos,
        label: stop.name,
      });
    } catch {
      // Isolate disconnected worker channels.
    }
  };

  const clearOwnWaypointIfTracked = (): void => {
    if (trackedWaypointId !== null) {
      try {
        host.app.sim?.send({ v: PROTOCOL_VERSION, type: 'clearWaypoint', id: trackedWaypointId });
      } catch {
        // Isolate disconnected worker channels.
      }
    }
    trackedWaypointId = null;
    trackedWaypointLabel = null;
  };

  const planNow = async (): Promise<JourneyPlanResult | null> => {
    if (stopped || !host.isOpen()) return null;
    const spec = host.getSpec();
    if (!spec) return null;
    if (candidates.length === 0) refreshCandidates();
    const dest = candidates.find((c) => c.id === selectedDestId) ?? customDest ?? candidates[0];
    if (!dest) return null;

    const myPlanGen = ++planGen;
    const myRingGen = ringGen;
    const capturedRingKey = host.getRingKey();
    const isStale = (): boolean =>
      stopped ||
      !host.isOpen() ||
      myPlanGen !== planGen ||
      myRingGen !== ringGen ||
      host.getRingKey() !== capturedRingKey;

    const flags = Array.isArray(host.app.flags) ? host.app.flags : [];
    const env = host.envFactory ? host.envFactory(spec, flags) : undefined;
    const result = await planJourneyAsync(
      {
        spec,
        address: host.getAddress(),
        pathKind: host.getPathKind(),
        ringKey: capturedRingKey,
        originPos: host.getPose().pos,
        destination: dest,
        clock: resolveClock(host.app),
        flags,
        availability: getAvailability(),
        requestedMode,
        bookmarks: host.getBookmarks(),
        extraCandidates: customDest ? [customDest] : [],
        env,
        requestId: myPlanGen,
      },
      { isStale, yieldStep: host.yieldStep },
    );

    if (!result || isStale()) return null;
    lastPlan = result;
    if (!result.options.some((o) => o.id === selectedOptionId)) selectedOptionId = 'direct';
    renderPlanResults();
    host.renderMap();
    return result;
  };

  const setDestination = async (
    dest: JourneyPlaceCandidate | string,
  ): Promise<JourneyPlanResult | null> => {
    if (typeof dest === 'string') {
      selectedDestId = dest;
    } else {
      customDest = dest;
      selectedDestId = dest.id;
      refreshCandidates();
    }
    if (destSelect.value !== selectedDestId && selectedDestId) destSelect.value = selectedDestId;
    return planNow();
  };

  const setVehicleMode = async (mode: JourneyVehicleMode): Promise<JourneyPlanResult | null> => {
    requestedMode = mode;
    return planNow();
  };

  const selectOption = (id: 'direct' | 'scenic'): void => {
    if (!lastPlan?.options.some((o) => o.id === id)) return;
    selectedOptionId = id;
    renderPlanResults();
    host.renderMap();
  };

  const startRoute = (id?: 'direct' | 'scenic'): ActiveJourneyState | null => {
    if (stopped || !lastPlan) return null;
    const opt = lastPlan.options.find((o) => o.id === (id ?? selectedOptionId));
    const first = opt?.stops[0];
    if (!opt?.feasible || !first) {
      host.setNotice(opt?.blockedReason ?? 'Route cannot be started in current vehicle.');
      return null;
    }
    selectedOptionId = opt.id;
    activeJourney = {
      optionId: opt.id,
      ringKey: lastPlan.ringKey,
      destinationName: lastPlan.destination.name,
      stops: opt.stops,
      currentStopIndex: 0,
      skippedStopIds: [],
      activeWaypointLabel: first.name,
      activeWaypointId: null,
    };
    sendStopWaypoint(first);
    renderPlanResults();
    host.renderMap();
    host.setNotice(`Started ${opt.title}: waypoint set to ${first.name}.`);
    return activeJourney;
  };

  const skipStop = (): ActiveJourneyState | null => {
    if (stopped || !activeJourney) return null;
    const cur = activeJourney.stops[activeJourney.currentStopIndex];
    const nextIdx = activeJourney.currentStopIndex + 1;
    const next = activeJourney.stops[nextIdx];
    if (!cur || !next || nextIdx >= activeJourney.stops.length) return activeJourney;
    activeJourney = {
      ...activeJourney,
      currentStopIndex: nextIdx,
      skippedStopIds: [...activeJourney.skippedStopIds, cur.id],
      activeWaypointLabel: next.name,
    };
    sendStopWaypoint(next);
    renderActiveBar();
    host.setNotice(`Skipped ${cur.name}. Next waypoint: ${next.name}.`);
    return activeJourney;
  };

  const advanceStop = (): ActiveJourneyState | null => {
    if (stopped || !activeJourney) return null;
    const nextIdx = activeJourney.currentStopIndex + 1;
    const next = activeJourney.stops[nextIdx];
    if (!next || nextIdx >= activeJourney.stops.length) {
      const destName = activeJourney.destinationName;
      clearOwnWaypointIfTracked();
      activeJourney = null;
      renderActiveBar();
      host.setNotice(`Completed journey to ${destName}.`);
      return null;
    }
    activeJourney = { ...activeJourney, currentStopIndex: nextIdx, activeWaypointLabel: next.name };
    sendStopWaypoint(next);
    renderActiveBar();
    host.setNotice(`Advancing to next stop: ${next.name}.`);
    return activeJourney;
  };

  const cancelRoute = (): void => {
    if (!activeJourney && !trackedWaypointLabel) return;
    clearOwnWaypointIfTracked();
    activeJourney = null;
    renderActiveBar();
    host.renderMap();
    host.setNotice('Cancelled active journey (unrelated pins & bookmarks preserved).');
  };

  const onRingSwitched = (): void => {
    ringGen += 1;
    planGen += 1;
    lastPlan = null;
    activeJourney = null;
    trackedWaypointLabel = null;
    trackedWaypointId = null;
    customDest = null;
    refreshCandidates();
    renderPlanResults();
    if (host.isOpen()) void planNow();
  };

  destSelect.addEventListener('change', () => {
    selectedDestId = destSelect.value;
    void planNow();
  });
  planBtn.addEventListener('click', () => {
    void planNow();
  });
  pinTargetBtn.addEventListener('click', () => {
    const spec = host.getSpec();
    const target = host.getSelectedTarget();
    if (!spec || !target) {
      host.setNotice('Click any point on the strip map first to target coordinates.');
      return;
    }
    const circ = spec.circumferenceM > 0 ? spec.circumferenceM : 262_144;
    void setDestination({
      id: 'map-target',
      name: target.label ?? `Target (${Math.round(target.s)} m, u ${Math.round(target.u)} m)`,
      category: 'pin',
      source: 'custom',
      pos: fromAbsS(target.s, circ, target.u, target.h ?? 12),
      summary: 'Selected map coordinate target',
      addressUrl: '',
    });
  });

  const offAtlas = host.app.sim?.on?.('atlas', (msg) => {
    if (stopped || !activeJourney || !trackedWaypointLabel) return;
    const snap = (
      msg as {
        readonly snapshot?: {
          readonly ringKey?: string;
          readonly waypoints?: readonly { id: number; label: string }[];
        };
      }
    )?.snapshot;
    if (!snap || snap.ringKey !== activeJourney.ringKey) return;
    const match = snap.waypoints?.findLast((w) => w.label === trackedWaypointLabel);
    if (match) {
      trackedWaypointId = match.id;
      activeJourney = { ...activeJourney, activeWaypointId: match.id };
    }
  });

  const offCraft = subscribeCraftTelemetry(host.app, (craft) => {
    if (stopped || !craft || craft.tier === lastCraftTierSeen) return;
    lastCraftTierSeen = craft.tier;
    if (!host.isOpen()) return;
    renderModes();
    if (lastPlan) void planNow();
  });

  refreshCandidates();
  renderPlanResults();

  return {
    element: section,
    refreshCandidates,
    setDestination,
    setVehicleMode,
    planNow,
    selectOption,
    startRoute,
    skipStop,
    advanceStop,
    cancelRoute,
    onRingSwitched,
    getPlan: () => lastPlan,
    getSelectedOption: () => lastPlan?.options.find((o) => o.id === selectedOptionId) ?? null,
    getActiveJourney: () => activeJourney,
    drawOnSvgMap: (svgEl, createSvgEl, coordToSvgXY, circM, mapW) =>
      drawJourneyOnSvgMap(
        svgEl,
        lastPlan?.options.find((o) => o.id === selectedOptionId),
        createSvgEl,
        coordToSvgXY,
        circM,
        mapW,
      ),
    stop() {
      if (stopped) return;
      stopped = true;
      planGen += 1;
      ringGen += 1;
      offAtlas?.();
      offCraft();
      activeJourney = null;
      lastPlan = null;
    },
  };
}
