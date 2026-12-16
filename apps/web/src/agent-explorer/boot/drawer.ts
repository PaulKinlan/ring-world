import type { RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import type { AgentExplorerEngine } from '../engine.ts';
import { type PerceptionCanvas2DLike, renderPerceptionGridCanvas } from '../lens.ts';
import {
  AGENT_EXPLORER_PERSONAS,
  formatStripTelemetry,
  getAgentPersona,
  resolveGeneratorCommentary,
} from '../personas.ts';
import { type AgentWorldSignalsState, formatWorldSignalsSummary } from '../signals.ts';
import {
  AGENT_EXPLORER_PRESETS,
  AGENT_GOAL_LABELS,
  type AgentExplorerPersonaId,
  MAX_AGENT_COMPANIONS,
} from '../types.ts';
import { createButton } from './guards.ts';
import { type AgentExplorerController, type ExplorerHudRefs, GOALS } from './types.ts';

export function createEmptyHudRefs(): ExplorerHudRefs {
  return {
    root: null,
    pillBtn: null,
    pillLabel: null,
    drawer: null,
    rosterRow: null,
    lensCanvas: null,
    statName: null,
    statBearing: null,
    statIntent: null,
    statBadge: null,
    metricBiome: null,
    metricAltitude: null,
    metricStrip: null,
    metricWaypoint: null,
    metricIntent: null,
    metricSignals: null,
    circuitBtn: null,
    circuitBar: null,
    circuitStatusEl: null,
    copyStatusEl: null,
    logList: null,
    pauseBtn: null,
    dismissBtn: null,
    jumpBtn: null,
    rideBtn: null,
    sharedNote: null,
    spawnBtns: new Map(),
    personaBtns: new Map(),
    goalBtns: new Map(),
  };
}

export function buildExplorerDrawer(
  doc: Document,
  refs: ExplorerHudRefs,
  controller: AgentExplorerController,
  engine: AgentExplorerEngine | null,
  activePersonaId: AgentExplorerPersonaId,
  sharedWorld: boolean,
  getOpen: () => boolean,
  getRideAlongId: () => string | null,
): HTMLElement {
  const drawer = doc.createElement('section');
  drawer.className = 'aw-ae-drawer';
  drawer.setAttribute('role', 'region');
  drawer.setAttribute('aria-label', 'AI Explorer Companions & Perception Lens');
  drawer.hidden = !getOpen();

  const header = doc.createElement('div');
  header.className = 'aw-ae-header';
  const heading = doc.createElement('h2');
  heading.className = 'aw-ae-title';
  heading.textContent = 'AI Explorer Companions';
  const closeBtn = createButton(doc, 'Close', 'aw-ae-btn');
  closeBtn.setAttribute('aria-label', 'Close AI Explorer Companions');
  closeBtn.addEventListener('click', () => controller.setOpen(false));
  header.append(heading, closeBtn);

  const spawnRow = doc.createElement('div');
  spawnRow.className = 'aw-ae-row';
  for (const preset of AGENT_EXPLORER_PRESETS) {
    const btn = createButton(doc, `+ ${preset.name}`, 'aw-ae-btn');
    btn.title = preset.role;
    btn.addEventListener('click', () => {
      controller.spawn(preset.id);
    });
    refs.spawnBtns.set(preset.id, btn);
    spawnRow.appendChild(btn);
  }
  const circuitBtn = createButton(doc, 'Scenic Circuit (4 Stops)', 'aw-ae-chip');
  circuitBtn.dataset.action = 'scenic-circuit';
  circuitBtn.title =
    "Launch a deterministic 4-stop wrap-safe scenic tour (stays on solid Land Strips on O'Neill Option B)";
  circuitBtn.setAttribute('aria-pressed', 'false');
  circuitBtn.addEventListener('click', () => {
    controller.startScenicCircuit();
  });
  spawnRow.appendChild(circuitBtn);

  const circuitBar = doc.createElement('div');
  circuitBar.className = 'aw-ae-circuit-bar';
  circuitBar.dataset.aeCircuit = 'bar';
  circuitBar.hidden = true;
  const circuitStatusEl = doc.createElement('span');
  circuitStatusEl.className = 'aw-ae-circuit-status';
  circuitStatusEl.dataset.aeCircuitStatus = '';
  circuitStatusEl.setAttribute('role', 'status');
  circuitStatusEl.setAttribute('aria-live', 'polite');
  circuitBar.appendChild(circuitStatusEl);

  const rosterRow = doc.createElement('div');
  rosterRow.className = 'aw-ae-row';

  const personaBlock = doc.createElement('div');
  personaBlock.className = 'aw-ae-persona-block';
  const personaLabel = doc.createElement('p');
  personaLabel.className = 'aw-ae-section-label';
  personaLabel.textContent = 'Mission Persona';
  const personaRow = doc.createElement('div');
  personaRow.className = 'aw-ae-row';
  personaRow.setAttribute('role', 'group');
  personaRow.setAttribute('aria-label', 'Exploration Mission Persona');
  for (const persona of AGENT_EXPLORER_PERSONAS) {
    const btn = createButton(doc, persona.label, 'aw-ae-chip');
    btn.dataset.persona = persona.id;
    btn.title = `${persona.summary} (${persona.preferredAltitudeBand})`;
    btn.setAttribute('aria-pressed', persona.id === activePersonaId ? 'true' : 'false');
    btn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      controller.setPersona(sel?.id ?? null, persona.id);
    });
    refs.personaBtns.set(persona.id, btn);
    personaRow.appendChild(btn);
  }
  personaBlock.append(personaLabel, personaRow);

  const goalRow = doc.createElement('div');
  goalRow.className = 'aw-ae-row';
  for (const goal of GOALS) {
    const btn = createButton(doc, AGENT_GOAL_LABELS[goal], 'aw-ae-chip');
    btn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      if (sel) controller.setGoal(sel.id, goal);
    });
    refs.goalBtns.set(goal, btn);
    goalRow.appendChild(btn);
  }

  const lensWrap = doc.createElement('div');
  lensWrap.className = 'aw-ae-lens-wrap';
  const lensCanvas = doc.createElement('canvas');
  lensCanvas.className = 'aw-ae-canvas';
  lensCanvas.width = 119;
  lensCanvas.height = 119;
  lensCanvas.setAttribute('role', 'img');
  lensCanvas.setAttribute('aria-label', '17 by 17 ego-oriented AI perception grid');

  const meta = doc.createElement('div');
  meta.className = 'aw-ae-meta';
  const statName = doc.createElement('div');
  statName.className = 'aw-ae-stat';
  const statBearing = doc.createElement('div');
  statBearing.className = 'aw-ae-stat';
  const statIntent = doc.createElement('div');
  statIntent.className = 'aw-ae-intent';
  statIntent.setAttribute('role', 'status');
  statIntent.setAttribute('aria-live', 'polite');
  const statBadge = doc.createElement('span');
  statBadge.className = 'aw-ae-badge';
  meta.append(statName, statBearing, statIntent, statBadge);
  lensWrap.append(lensCanvas, meta);

  const makeMetric = (
    keyLabel: string,
    metricKey: string,
    fullWidth = false,
    live = false,
  ): { readonly wrap: HTMLDivElement; readonly value: HTMLSpanElement } => {
    const wrap = doc.createElement('div');
    wrap.className = fullWidth ? 'aw-ae-metric aw-ae-metric-full' : 'aw-ae-metric';
    const k = doc.createElement('span');
    k.className = 'aw-ae-metric-k';
    k.textContent = keyLabel;
    const v = doc.createElement('span');
    v.className = 'aw-ae-metric-v';
    v.dataset.aeMetric = metricKey;
    if (live) {
      v.setAttribute('role', 'status');
      v.setAttribute('aria-live', 'polite');
    }
    wrap.append(k, v);
    return { wrap, value: v };
  };

  const perceptionCard = doc.createElement('div');
  perceptionCard.className = 'aw-ae-perception';
  perceptionCard.dataset.aePerception = 'readout';
  perceptionCard.setAttribute('aria-label', 'What the Agent Sees');
  const perceptionHead = doc.createElement('div');
  perceptionHead.className = 'aw-ae-perception-head';
  perceptionHead.textContent = 'What the Agent Sees';
  const biomeCell = makeMetric('Generator · Biome', 'biome');
  const altCell = makeMetric('Altitude', 'altitude');
  const stripCell = makeMetric('Option B Strip · Avoids', 'strip');
  const waypointCell = makeMetric('Next Waypoint', 'waypoint');
  const intentCell = makeMetric('Live Intent', 'intent', true, true);
  const signalsCell = makeMetric('World Signals (M3/M4/M5)', 'signals', true, true);
  perceptionCard.append(
    perceptionHead,
    biomeCell.wrap,
    altCell.wrap,
    stripCell.wrap,
    waypointCell.wrap,
    intentCell.wrap,
    signalsCell.wrap,
  );

  const logList = doc.createElement('ul');
  logList.className = 'aw-ae-log';
  logList.setAttribute('aria-live', 'polite');

  const actionRow = doc.createElement('div');
  actionRow.className = 'aw-ae-row';
  const pauseBtn = createButton(doc, 'Pause', 'aw-ae-btn');
  pauseBtn.addEventListener('click', () => {
    const sel = engine?.selectedSnapshot();
    if (sel) controller.setPaused(sel.id, !sel.paused);
  });
  const dismissBtn = createButton(doc, 'Dismiss', 'aw-ae-btn');
  dismissBtn.addEventListener('click', () => {
    const sel = engine?.selectedSnapshot();
    if (sel) controller.dismiss(sel.id);
  });
  const jumpBtn = createButton(doc, 'Jump to Agent', 'aw-ae-btn');
  jumpBtn.addEventListener('click', () => {
    const sel = engine?.selectedSnapshot();
    if (sel) controller.jumpToAgent(sel.id);
  });
  const rideBtn = createButton(doc, 'Follow Agent', 'aw-ae-btn');
  rideBtn.addEventListener('click', () => {
    const sel = engine?.selectedSnapshot();
    if (!sel) return;
    controller.setRideAlong(getRideAlongId() === sel.id ? null : sel.id);
  });
  actionRow.append(pauseBtn, dismissBtn, jumpBtn, rideBtn);

  const mcpRow = doc.createElement('div');
  mcpRow.className = 'aw-ae-mcp-row';
  const copyMcpBtn = createButton(doc, 'Copy MCP Mission Prompt', 'aw-ae-copy-btn');
  copyMcpBtn.dataset.action = 'copy-mcp-prompt';
  copyMcpBtn.title = 'Copy a ready-to-use MCP exploration prompt for this world & companion';
  copyMcpBtn.addEventListener('click', () => {
    void controller.copyMcpMissionPrompt();
  });
  const copyLogBtn = createButton(doc, 'Copy Agent Log', 'aw-ae-copy-btn');
  copyLogBtn.dataset.action = 'copy-agent-log';
  copyLogBtn.title = 'Copy current companion telemetry, Scenic Circuit leg & recent reasoning log';
  copyLogBtn.addEventListener('click', () => {
    void controller.copyAgentLog();
  });
  const copyStatusEl = doc.createElement('span');
  copyStatusEl.className = 'aw-ae-copy-status';
  copyStatusEl.dataset.aeCopyStatus = '';
  copyStatusEl.setAttribute('role', 'status');
  copyStatusEl.setAttribute('aria-live', 'polite');
  mcpRow.append(copyMcpBtn, copyLogBtn, copyStatusEl);

  const sharedNote = doc.createElement('p');
  sharedNote.className = 'aw-ae-note';
  sharedNote.textContent = 'Shared /w/ world: Jump-to-Agent & Ride-Along disabled (AG3).';
  sharedNote.hidden = !sharedWorld;

  drawer.append(
    header,
    spawnRow,
    circuitBar,
    rosterRow,
    personaBlock,
    goalRow,
    lensWrap,
    perceptionCard,
    logList,
    actionRow,
    mcpRow,
    sharedNote,
  );

  refs.drawer = drawer;
  refs.rosterRow = rosterRow;
  refs.lensCanvas = lensCanvas;
  refs.statName = statName;
  refs.statBearing = statBearing;
  refs.statIntent = statIntent;
  refs.statBadge = statBadge;
  refs.metricBiome = biomeCell.value;
  refs.metricAltitude = altCell.value;
  refs.metricStrip = stripCell.value;
  refs.metricWaypoint = waypointCell.value;
  refs.metricIntent = intentCell.value;
  refs.metricSignals = signalsCell.value;
  refs.circuitBtn = circuitBtn;
  refs.circuitBar = circuitBar;
  refs.circuitStatusEl = circuitStatusEl;
  refs.copyStatusEl = copyStatusEl;
  refs.logList = logList;
  refs.pauseBtn = pauseBtn;
  refs.dismissBtn = dismissBtn;
  refs.jumpBtn = jumpBtn;
  refs.rideBtn = rideBtn;
  refs.sharedNote = sharedNote;

  return drawer;
}

interface RenderHudParams {
  readonly doc: Document | undefined;
  readonly refs: ExplorerHudRefs;
  readonly engine: AgentExplorerEngine | null;
  readonly controller: AgentExplorerController;
  readonly app: App;
  readonly open: boolean;
  readonly sharedWorld: boolean;
  readonly activeSpec: RingSpec | undefined;
  readonly activePersonaId: AgentExplorerPersonaId;
  readonly rideAlongId: string | null;
  readonly fallbackSignals: AgentWorldSignalsState;
}

export function renderExplorerHud(params: RenderHudParams): void {
  const { doc, refs, engine, controller, app } = params;
  if (!doc || !refs.root || !refs.pillBtn || !refs.pillLabel || !refs.drawer) return;
  const snaps = engine?.snapshots() ?? [];
  const sel = engine?.selectedSnapshot() ?? null;

  refs.pillLabel.textContent =
    snaps.length > 0
      ? `AI Companions (${snaps.length}/${MAX_AGENT_COMPANIONS}) · Alt+Shift+G`
      : 'AI Companions · Alt+Shift+G';
  refs.pillBtn.setAttribute('aria-expanded', params.open ? 'true' : 'false');
  refs.drawer.hidden = !params.open;

  const atCap = snaps.length >= MAX_AGENT_COMPANIONS || !engine;
  for (const btn of refs.spawnBtns.values()) {
    btn.disabled = atCap;
  }

  if (refs.rosterRow) {
    while (refs.rosterRow.firstChild) refs.rosterRow.firstChild.remove();
    if (snaps.length === 0) {
      const empty = doc.createElement('span');
      empty.className = 'aw-ae-note';
      empty.textContent = 'No active companions. Deploy Scout, Surveyor, or Glider above.';
      refs.rosterRow.appendChild(empty);
    } else {
      for (const s of snaps) {
        const chip = createButton(doc, `${s.name}${s.paused ? ' (Paused)' : ''}`, 'aw-ae-chip');
        chip.setAttribute('aria-pressed', sel?.id === s.id ? 'true' : 'false');
        chip.addEventListener('click', () => controller.select(s.id));
        refs.rosterRow.appendChild(chip);
      }
    }
  }

  const displayedPersonaId = sel?.personaId ?? params.activePersonaId;
  for (const [personaId, btn] of refs.personaBtns) {
    btn.setAttribute('aria-pressed', displayedPersonaId === personaId ? 'true' : 'false');
  }
  for (const [goal, btn] of refs.goalBtns) {
    btn.disabled = !sel;
    btn.setAttribute('aria-pressed', sel?.goal === goal ? 'true' : 'false');
  }

  if (refs.circuitBtn) {
    refs.circuitBtn.disabled = !engine;
    refs.circuitBtn.setAttribute('aria-pressed', sel?.goal === 'scenic_circuit' ? 'true' : 'false');
  }
  if (refs.circuitBar && refs.circuitStatusEl) {
    const c = sel?.circuit ?? null;
    refs.circuitBar.hidden = !c;
    refs.circuitStatusEl.textContent = c
      ? `Stop ${c.stopIndex + 1}/${c.totalStops} · ${c.stopLabel} · Brg ${Math.round(c.bearingDeg)}° · ${Math.round(c.distanceM)} m`
      : '';
  }

  if (refs.pauseBtn) {
    refs.pauseBtn.disabled = !sel;
    refs.pauseBtn.textContent = sel?.paused ? 'Resume' : 'Pause';
  }
  if (refs.dismissBtn) refs.dismissBtn.disabled = !sel;
  if (refs.jumpBtn) {
    refs.jumpBtn.disabled = !sel || params.sharedWorld || !app.sim;
    refs.jumpBtn.title = params.sharedWorld
      ? 'Solo /r/ worlds only (AG3)'
      : 'Jump camera near companion';
  }
  if (refs.rideBtn) {
    const riding = Boolean(sel && params.rideAlongId === sel.id);
    refs.rideBtn.disabled = !sel || params.sharedWorld || !app.sim;
    refs.rideBtn.setAttribute('aria-pressed', riding ? 'true' : 'false');
    refs.rideBtn.textContent = riding ? 'Stop Follow' : 'Follow Agent';
    refs.rideBtn.title = params.sharedWorld
      ? 'Solo /r/ worlds only (AG3)'
      : 'Spectate companion live (press movement keys or Esc to release)';
  }
  if (refs.sharedNote) refs.sharedNote.hidden = !params.sharedWorld;

  if (refs.statName && refs.statBearing && refs.statBadge) {
    if (!sel) {
      refs.statName.textContent = 'Perception Lens (17×17)';
      refs.statBearing.textContent = 'Deploy an AI companion to inspect its live spatial grid.';
      if (refs.statIntent) refs.statIntent.textContent = 'Intent: Standby';
      refs.statBadge.textContent = 'Idle';
    } else {
      const stripLabel = sel.isCylinder
        ? sel.stripStatus === 'window'
          ? 'Cavity Window'
          : sel.stripStatus === 'land'
            ? 'Land Strip'
            : "O'Neill Rim"
        : 'Open Ring';
      refs.statName.textContent = `${sel.name} · ${sel.targetLabel}`;
      refs.statBearing.textContent = `Brg ${Math.round(sel.bearingDeg)}° · ${Math.round(sel.distanceToGoalM)} m · h ${Math.round(sel.pos.h)} m`;
      if (refs.statIntent) {
        refs.statIntent.textContent = `${sel.intent} · ${sel.effectiveGravityG.toFixed(2)} g (${stripLabel})`;
      }
      refs.statBadge.textContent = sel.paused
        ? 'Paused'
        : sel.recoveryPhase !== 'none'
          ? `Recovery: ${sel.recoveryPhase}`
          : `Status: ${sel.status}`;
    }
  }

  if (
    refs.metricBiome &&
    refs.metricAltitude &&
    refs.metricStrip &&
    refs.metricWaypoint &&
    refs.metricIntent
  ) {
    if (!sel) {
      const gen = resolveGeneratorCommentary(params.activeSpec?.generator);
      const persona = getAgentPersona(params.activePersonaId);
      refs.metricBiome.textContent = `${gen.label} · Standby`;
      refs.metricAltitude.textContent = persona.preferredAltitudeBand;
      refs.metricStrip.textContent =
        params.activeSpec?.ends === 'caps'
          ? "O'Neill Cylinder · 0 avoids"
          : 'Open Ring · continuous';
      refs.metricWaypoint.textContent = 'No active waypoint';
      refs.metricIntent.textContent = `Standby (${persona.label})`;
    } else {
      refs.metricBiome.textContent = `${sel.generatorLabel} · ${sel.biomeLabel}`;
      refs.metricAltitude.textContent = sel.isCylinder
        ? `${Math.round(sel.pos.h)} m · ${sel.effectiveGravityG.toFixed(2)} g`
        : `${Math.round(sel.pos.h)} m AGL`;
      refs.metricStrip.textContent = formatStripTelemetry(
        sel.isCylinder,
        sel.stripStatus,
        sel.stripIndex,
        sel.stripCount,
        sel.avoidedWindowStrips,
      );
      refs.metricWaypoint.textContent = `${Math.round(sel.distanceToGoalM)} m · Brg ${Math.round(sel.bearingDeg)}°`;
      refs.metricIntent.textContent = `${sel.intent} (${sel.personaLabel})`;
    }
  }

  if (refs.metricSignals) {
    const currentSignals = engine?.worldSignals() ?? params.fallbackSignals;
    refs.metricSignals.textContent = formatWorldSignalsSummary(currentSignals);
  }

  if (refs.lensCanvas) {
    try {
      const ctx2d = refs.lensCanvas.getContext('2d') as PerceptionCanvas2DLike | null;
      if (ctx2d) {
        renderPerceptionGridCanvas(
          ctx2d,
          refs.lensCanvas.width,
          refs.lensCanvas.height,
          sel?.grid ?? null,
        );
      }
    } catch {
      // Headless DOM shims without Canvas2D remain non-fatal.
    }
  }

  if (refs.logList) {
    while (refs.logList.firstChild) refs.logList.firstChild.remove();
    const entries = sel?.reasoning ?? [];
    if (entries.length === 0) {
      const li = doc.createElement('li');
      li.textContent = 'Awaiting companion perception tick…';
      refs.logList.appendChild(li);
    } else {
      for (const entry of entries) {
        const li = doc.createElement('li');
        li.textContent = `t+${entry.simTimeS.toFixed(1)}s · ${entry.text}`;
        refs.logList.appendChild(li);
      }
    }
  }
}
