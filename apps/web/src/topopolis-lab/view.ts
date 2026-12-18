// Zero-innerHTML DOM builder and ref-counted Clean-View stylesheet for Topopolis Systems Lab.
// Canonical HUD z-index ladder: 15 pill / 50 drawer.
import {
  summarizeTopopolisBiosphere,
  TOPOPOLIS_CLADE_IDS,
  TOPOPOLIS_SCENARIO_IDS,
  type TopopolisBiosphereState,
  type TopopolisControlOverrides,
  type TopopolisScenarioId,
} from '@arcward/worldgen';
import {
  renderDoubleShellSchematic,
  renderQuadRiverMap,
  renderTrophicSparklines,
  type TopopolisHistorySample,
} from './renderers.ts';

type TopopolisLabTabId = 'rivers' | 'shell' | 'biosphere' | 'governor';

interface TopopolisLabViewCallbacks {
  readonly onSelectSegment: (idx: number) => void;
  readonly onScenario: (scenario: TopopolisScenarioId) => void;
  readonly onControlChange: (overrides: Partial<TopopolisControlOverrides>) => void;
  readonly onTimeJump: (years: number) => void;
  readonly onSwitchToTopopolis: () => void;
}

export interface TopopolisLabView {
  readonly pill: HTMLButtonElement;
  readonly drawer: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  setTab(tab: TopopolisLabTabId): void;
  render(
    state: TopopolisBiosphereState,
    selectedSegment: number,
    isTopopolisActive: boolean,
    history: readonly TopopolisHistorySample[],
  ): void;
  destroy(): void;
}

const STYLE_ATTR = 'data-aw-topopolis-lab-css';
let styleRefCount = 0;
let styleNode: HTMLStyleElement | null = null;

export const TOPOPOLIS_LAB_CSS = `
.aw-topo-pill {
  position: fixed;
  right: 16px;
  bottom: 64px;
  z-index: 15;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(111, 227, 255, 0.45);
  background: rgba(11, 20, 32, 0.88);
  color: #e6f3ff;
  font: 600 12px/1.2 ui-sans-serif, system-ui, sans-serif;
  cursor: pointer;
}
.aw-topo-drawer {
  position: fixed;
  right: 16px;
  bottom: 104px;
  z-index: 50;
  width: min(440px, calc(100vw - 32px));
  max-height: min(560px, calc(100vh - 130px));
  overflow-y: auto;
  border-radius: 12px;
  border: 1px solid rgba(111, 227, 255, 0.35);
  background: rgba(10, 18, 29, 0.95);
  color: #e6f3ff;
  font: 12px/1.4 ui-sans-serif, system-ui, sans-serif;
  padding: 12px;
  box-sizing: border-box;
}
.aw-topo-drawer[hidden] { display: none; }
.aw-topo-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 8px; }
.aw-topo-tabs { display: flex; gap: 4px; margin-bottom: 10px; flex-wrap: wrap; }
.aw-topo-btn {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid rgba(140, 175, 215, 0.35);
  background: rgba(24, 42, 66, 0.85);
  color: #dbeeff;
  font-size: 11px;
  cursor: pointer;
}
.aw-topo-btn[aria-selected="true"] {
  border-color: #6fe3ff;
  background: rgba(38, 86, 132, 0.9);
}
.aw-topo-canvas {
  width: 100%;
  height: 150px;
  display: block;
  border-radius: 8px;
  border: 1px solid rgba(111, 227, 255, 0.2);
  margin-bottom: 8px;
}
.aw-topo-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  font-family: ui-monospace, monospace;
  font-size: 11px;
  margin-bottom: 8px;
}
.aw-topo-slider-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
html.aw-clean .aw-topo-pill,
html.aw-clean .aw-topo-drawer,
body.aw-clean .aw-topo-pill,
body.aw-clean .aw-topo-drawer,
.aw-clean .aw-topo-pill,
.aw-clean .aw-topo-drawer {
  display: none;
}
`;

function retainStyle(doc: Document): void {
  styleRefCount += 1;
  if (styleNode || !doc.head) return;
  const existing = doc.head.querySelector(`style[${STYLE_ATTR}]`) as HTMLStyleElement | null;
  if (existing) {
    styleNode = existing;
    return;
  }
  const el = doc.createElement('style');
  el.setAttribute(STYLE_ATTR, '1');
  el.textContent = TOPOPOLIS_LAB_CSS;
  doc.head.appendChild(el);
  styleNode = el;
}

function releaseStyle(): void {
  styleRefCount = Math.max(0, styleRefCount - 1);
  if (styleRefCount === 0 && styleNode) {
    styleNode.remove();
    styleNode = null;
  }
}

function makeButton(
  doc: Document,
  label: string,
  onClick: () => void,
  className = 'aw-topo-btn',
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function makeMetricCell(doc: Document, label: string): { root: HTMLElement; value: HTMLElement } {
  const box = doc.createElement('div');
  const title = doc.createElement('div');
  title.textContent = label;
  const value = doc.createElement('strong');
  value.textContent = '--';
  box.append(title, value);
  return { root: box, value };
}

/** Creates and attaches the Topopolis Systems Lab pill and 4-tab drawer using zero innerHTML. */
export function createTopopolisLabView(
  doc: Document,
  callbacks: TopopolisLabViewCallbacks,
): TopopolisLabView {
  retainStyle(doc);

  let open = false;
  let activeTab: TopopolisLabTabId = 'rivers';

  const pill = makeButton(
    doc,
    'Topopolis Lab',
    () => {
      setOpen(!open);
    },
    'aw-topo-pill aw-pill',
  );
  pill.setAttribute('aria-expanded', 'false');
  pill.title = 'Topopolis Systems Lab (Alt+Shift+PgUp)';

  const drawer = doc.createElement('section');
  drawer.className = 'aw-topo-drawer';
  drawer.setAttribute('data-panel', 'topopolis-lab');
  drawer.setAttribute('aria-label', 'Topopolis Systems Lab');
  drawer.hidden = true;

  // Header + 1-click Switch to Topopolis banner
  const header = doc.createElement('div');
  header.className = 'aw-topo-row';
  const titleEl = doc.createElement('strong');
  titleEl.textContent = 'Topopolis Systems Lab';
  const statusEl = doc.createElement('span');
  statusEl.textContent = '';
  const switchBtn = makeButton(doc, 'Switch to Topopolis', callbacks.onSwitchToTopopolis);
  const closeBtn = makeButton(doc, 'Close', () => setOpen(false));
  header.append(titleEl, statusEl, switchBtn, closeBtn);

  // Tabs
  const tabBar = doc.createElement('div');
  tabBar.className = 'aw-topo-tabs';
  const tabDefs: ReadonlyArray<readonly [TopopolisLabTabId, string]> = [
    ['rivers', 'Rivers & Segments'],
    ['shell', 'Double-Shell & Thermal'],
    ['biosphere', 'Biosphere & Drift'],
    ['governor', 'Governor & Scenarios'],
  ];
  const tabButtons = new Map<TopopolisLabTabId, HTMLButtonElement>();
  const panels = new Map<TopopolisLabTabId, HTMLElement>();

  // Tab 1: Rivers & Segments
  const riversPanel = doc.createElement('div');
  const mapCanvas = doc.createElement('canvas');
  mapCanvas.className = 'aw-topo-canvas';
  mapCanvas.width = 400;
  mapCanvas.height = 150;
  const segSelectRow = doc.createElement('div');
  segSelectRow.className = 'aw-topo-row';
  const segLabel = doc.createElement('span');
  segLabel.textContent = 'Segment:';
  const segSelect = doc.createElement('select');
  segSelect.addEventListener('change', () => {
    callbacks.onSelectSegment(Number(segSelect.value));
  });
  segSelectRow.append(segLabel, segSelect);
  const riverMetrics = doc.createElement('div');
  riverMetrics.className = 'aw-topo-metrics';
  const mFlow = makeMetricCell(doc, 'Mean River Flow');
  const mDo = makeMetricCell(doc, 'Dissolved O2 / Clarity');
  const mIce = makeMetricCell(doc, 'Boreal Ice Fraction');
  const mCraft = makeMetricCell(doc, 'Catamarans / Barges');
  riverMetrics.append(mFlow.root, mDo.root, mIce.root, mCraft.root);
  riversPanel.append(mapCanvas, segSelectRow, riverMetrics);

  // Tab 2: Double-Shell & Thermal
  const shellPanel = doc.createElement('div');
  const shellCanvas = doc.createElement('canvas');
  shellCanvas.className = 'aw-topo-canvas';
  shellCanvas.width = 400;
  shellCanvas.height = 150;
  const shellMetrics = doc.createElement('div');
  shellMetrics.className = 'aw-topo-metrics';
  const mThermo = makeMetricCell(doc, 'Thermoelectric Recovery');
  const mRad = makeMetricCell(doc, 'Anti-Solar Radiator');
  const mShellTemp = makeMetricCell(doc, 'Interior / Outer K');
  const mArch = makeMetricCell(doc, 'Dual-Layer Hull Specs');
  shellMetrics.append(mThermo.root, mRad.root, mShellTemp.root, mArch.root);
  shellPanel.append(shellCanvas, shellMetrics);

  // Tab 3: Biosphere & Drift
  const bioPanel = doc.createElement('div');
  const sparkCanvas = doc.createElement('canvas');
  sparkCanvas.className = 'aw-topo-canvas';
  sparkCanvas.width = 400;
  sparkCanvas.height = 150;
  const bioMetrics = doc.createElement('div');
  bioMetrics.className = 'aw-topo-metrics';
  const mCohort = makeMetricCell(doc, 'Mean Cohort Size / Gait');
  const mDrift = makeMetricCell(doc, 'Tool-Use Aptitude Drift');
  const mCladeSummary = makeMetricCell(doc, 'Producers / Apex Index');
  const mTime = makeMetricCell(doc, 'Simulated Age');
  bioMetrics.append(mCohort.root, mDrift.root, mCladeSummary.root, mTime.root);
  const jumpRow = doc.createElement('div');
  jumpRow.className = 'aw-topo-row';
  for (const yrs of [1, 10, 100]) {
    jumpRow.appendChild(makeButton(doc, `+${yrs} yr`, () => callbacks.onTimeJump(yrs)));
  }
  bioPanel.append(sparkCanvas, bioMetrics, jumpRow);

  // Tab 4: Governor & Scenarios
  const govPanel = doc.createElement('div');
  const govMetrics = doc.createElement('div');
  govMetrics.className = 'aw-topo-metrics';
  const mTech = makeMetricCell(doc, 'Pre-Steam Tech / Surv.');
  const mReloc = makeMetricCell(doc, 'Relocations / Aux.');
  const mDissident = makeMetricCell(doc, 'Dissident / Pressure');
  const mCoin = makeMetricCell(doc, 'Trace Metal / Coinage');
  govMetrics.append(mTech.root, mReloc.root, mDissident.root, mCoin.root);

  const scenarioRow = doc.createElement('div');
  scenarioRow.className = 'aw-topo-row';
  const scenarioButtons = new Map<TopopolisScenarioId, HTMLButtonElement>();
  for (const sc of TOPOPOLIS_SCENARIO_IDS) {
    const btn = makeButton(doc, sc, () => callbacks.onScenario(sc));
    scenarioButtons.set(sc, btn);
    scenarioRow.appendChild(btn);
  }

  const sliderSpecs: ReadonlyArray<{
    readonly key: keyof Pick<
      TopopolisControlOverrides,
      'impellerPowerScale' | 'lampDutyScale' | 'radiatorEfficiencyScale' | 'governorStrictness'
    >;
    readonly label: string;
    readonly min: number;
    readonly max: number;
  }> = [
    { key: 'impellerPowerScale', label: 'Impeller Power', min: 0.1, max: 1.5 },
    { key: 'lampDutyScale', label: 'Lamp & Baffle Duty', min: 0.1, max: 1.5 },
    { key: 'radiatorEfficiencyScale', label: 'Radiator Efficiency', min: 0.1, max: 1.5 },
    { key: 'governorStrictness', label: 'Governor Strictness', min: 0.05, max: 1.0 },
  ];
  const sliderMap = new Map<string, HTMLInputElement>();
  const slidersWrap = doc.createElement('div');
  for (const spec of sliderSpecs) {
    const row = doc.createElement('label');
    row.className = 'aw-topo-slider-row';
    const text = doc.createElement('span');
    text.textContent = spec.label;
    const input = doc.createElement('input');
    input.type = 'range';
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = '0.05';
    input.addEventListener('input', () => {
      callbacks.onControlChange({ [spec.key]: Number(input.value) });
    });
    sliderMap.set(spec.key, input);
    row.append(text, input);
    slidersWrap.appendChild(row);
  }
  govPanel.append(govMetrics, scenarioRow, slidersWrap);

  panels.set('rivers', riversPanel);
  panels.set('shell', shellPanel);
  panels.set('biosphere', bioPanel);
  panels.set('governor', govPanel);

  function syncTabs(): void {
    for (const [id, btn] of tabButtons) {
      btn.setAttribute('aria-selected', id === activeTab ? 'true' : 'false');
    }
    for (const [id, panel] of panels) {
      panel.hidden = id !== activeTab;
    }
  }

  for (const [id, label] of tabDefs) {
    const btn = makeButton(doc, label, () => setTab(id));
    tabButtons.set(id, btn);
    tabBar.appendChild(btn);
  }
  drawer.append(header, tabBar, riversPanel, shellPanel, bioPanel, govPanel);
  syncTabs();

  if (doc.body) {
    doc.body.append(pill, drawer);
  }

  function setOpen(next: boolean): void {
    open = next;
    drawer.hidden = !next;
    pill.setAttribute('aria-expanded', next ? 'true' : 'false');
  }

  function setTab(tab: TopopolisLabTabId): void {
    activeTab = tab;
    syncTabs();
  }

  function render(
    state: TopopolisBiosphereState,
    selectedSegment: number,
    isTopopolisActive: boolean,
    history: readonly TopopolisHistorySample[],
  ): void {
    const sum = summarizeTopopolisBiosphere(state);
    const seg = state.segments[selectedSegment] ?? state.segments[0];
    statusEl.textContent = isTopopolisActive ? 'Active (topopolis-v1)' : 'Preview Mode';
    switchBtn.hidden = isTopopolisActive;

    // Sync segment selector options when segment count changes.
    if (segSelect.options.length !== state.segmentCount) {
      while (segSelect.firstChild) segSelect.firstChild.remove();
      for (let i = 0; i < state.segmentCount; i++) {
        const opt = doc.createElement('option');
        opt.value = String(i);
        opt.textContent = `Segment ${i}`;
        segSelect.appendChild(opt);
      }
    }
    segSelect.value = String(selectedSegment);

    mFlow.value.textContent = `${sum.meanFlowSpeedMS.toFixed(2)} m/s`;
    mDo.value.textContent = `${(sum.meanDissolvedOxygen * 100).toFixed(0)}% DO / ${(sum.meanClarity * 100).toFixed(0)}% clr`;
    mIce.value.textContent = `${(sum.meanIceFraction * 100).toFixed(1)}%`;
    mCraft.value.textContent = `${Math.round(sum.totalCatamarans)} cat / ${Math.round(sum.totalPaddleBarges)} brg`;

    mThermo.value.textContent = `${sum.totalThermoelectricMW.toFixed(1)} MW`;
    mRad.value.textContent = `${sum.totalRadiatorRejectionMW.toFixed(1)} MW`;
    mShellTemp.value.textContent = seg
      ? `${seg.tempC.toFixed(1)} C / ${seg.outerShellTempK.toFixed(0)} K`
      : '--';
    mArch.value.textContent = 'R 88.7 km | 0.86 g | +91.4 m gap';

    mCohort.value.textContent = seg
      ? `${seg.amphibious.meanCohortSize.toFixed(2)} (<=4) | ${seg.amphibious.gait}`
      : '--';
    mDrift.value.textContent = `${(sum.meanToolUseAptitude * 100).toFixed(1)}%`;
    const prodMean =
      TOPOPOLIS_CLADE_IDS.slice(0, 3).reduce((acc, k) => acc + sum.cladeTotals[k], 0) / 3;
    mCladeSummary.value.textContent = `${prodMean.toFixed(2)} / ${sum.cladeTotals.apexRiparians.toFixed(2)}`;
    mTime.value.textContent = `${sum.simYears.toFixed(2)} yr`;

    mTech.value.textContent = `${(sum.preSteamTechIndex * 100).toFixed(0)}% / ${(sum.surveillanceCoverage * 100).toFixed(0)}%`;
    mReloc.value.textContent = `${sum.relocationEvents} / ${(state.governor.enforcementAuxiliaries * 100).toFixed(0)}%`;
    mDissident.value.textContent = `${(sum.dissidentTechnicians * 100).toFixed(0)}% / ${(sum.interventionPressure * 100).toFixed(0)}%`;
    mCoin.value.textContent = `${(state.governor.traceMetalReserve * 100).toFixed(0)}% / ${(state.governor.coinageCirculation * 100).toFixed(0)}%`;

    for (const [id, btn] of scenarioButtons) {
      btn.setAttribute('aria-selected', id === sum.activeScenario ? 'true' : 'false');
    }
    const imp = sliderMap.get('impellerPowerScale');
    if (imp) imp.value = String(state.controls.impellerPowerScale);
    const lmp = sliderMap.get('lampDutyScale');
    if (lmp) lmp.value = String(state.controls.lampDutyScale);
    const rad = sliderMap.get('radiatorEfficiencyScale');
    if (rad) rad.value = String(state.controls.radiatorEfficiencyScale);
    const st = sliderMap.get('governorStrictness');
    if (st) st.value = String(state.controls.governorStrictness);

    if (typeof mapCanvas.getContext === 'function') {
      renderQuadRiverMap(
        mapCanvas.getContext('2d'),
        mapCanvas.width,
        mapCanvas.height,
        state,
        selectedSegment,
      );
    }
    if (typeof shellCanvas.getContext === 'function') {
      renderDoubleShellSchematic(
        shellCanvas.getContext('2d'),
        shellCanvas.width,
        shellCanvas.height,
        state,
        selectedSegment,
      );
    }
    if (typeof sparkCanvas.getContext === 'function') {
      renderTrophicSparklines(
        sparkCanvas.getContext('2d'),
        sparkCanvas.width,
        sparkCanvas.height,
        history,
      );
    }
  }

  function destroy(): void {
    pill.remove();
    drawer.remove();
    releaseStyle();
  }

  return { pill, drawer, isOpen: () => open, setOpen, setTab, render, destroy };
}
