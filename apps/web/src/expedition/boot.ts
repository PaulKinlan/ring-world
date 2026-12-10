// Lazy-loaded runtime for `?flags=expedition-loop` (Lens 1 #3):
// Connects live Survey -> Lore sighting -> Discoveries -> Traversal highlights (Glider / Jump Suit /
// Flycycle / Personal Ship + optional Sandbox toggle) into one compact collapsible HUD card docked
// cleanly inside `.aw-area.aw-bottom-right` above `telemetry-notice` (zero innerHTML, Clean View &
// reduced-motion safe, zero default-bundle impact).
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  PHYSICAL_ARTIFACTS_EVENT,
  type PhysicalArtifactsPanelDetail,
  RING_THERMALS_EVENT,
  type RingThermalsHudDetail,
  SCRIPT_DECODER_EVENT,
  type ScriptDecoderPanelDetail,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { craftUiApi, subscribeCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  computeExpeditionSummary,
  createExpeditionState,
  type ExpeditionState,
  type ExpeditionSummary,
  parseExpeditionState,
  recordExpeditionArtifacts,
  recordExpeditionAtlas,
  recordExpeditionDiscovery,
  recordExpeditionGliderFlight,
  recordExpeditionLore,
  recordExpeditionSurvey,
  recordExpeditionView,
  serializeExpeditionState,
  setExpeditionActiveTier,
  setExpeditionCollapsed,
  setExpeditionSandbox,
  type TraversalHighlight,
  type TraversalHighlightId,
} from './state.ts';

/** Dispatched on `window` whenever unified Expedition Loop progress updates. */
export const EXPEDITION_LOOP_EVENT = 'arcward:expedition';

/** Dispatched on `document` when the user invokes a traversal highlight action (e.g. Glider). */
export const EXPEDITION_ACTION_EVENT = 'arcward:expedition-action';

const STORAGE_PREFIX = 'arcward.expedition.v1:';
const MAX_EXPEDITION_STORAGE_CHARS = 65_536;
const STYLE_ID = 'aw-expedition-style';
const styleRefCount = new WeakMap<Document, number>();

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

export interface ExpeditionDetail {
  readonly state: ExpeditionState;
  readonly summary: ExpeditionSummary;
}

export interface ExpeditionController {
  getState(): ExpeditionState;
  getSummary(): ExpeditionSummary;
  setSandbox(enabled: boolean): void;
  setCollapsed(collapsed: boolean): void;
  activateHighlight(id: TraversalHighlightId): boolean;
  stop(): void;
}

export interface AttachExpeditionLoopOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialCollapsed?: boolean;
  readonly initialSandbox?: boolean;
}

/**
 * Guards `Alt+Shift+E` against repeats, wrong modifiers, editable/Shadow DOM targets,
 * open modal dialogs, and Clean View (`.aw-clean`).
 */
export function shouldIgnoreExpeditionHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || typeof e !== 'object' || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyE') return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore restricted composedPath() throws.
    }
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  try {
    if (hasOpenModalDialog(doc)) return true;
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.body?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') != null ||
      doc.querySelector?.('.aw-clean') != null
    ) {
      return true;
    }
  } catch {
    // Ignore partial stub document errors.
  }
  return false;
}

function safeRingKey(spec: RingSpec | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'default';
  try {
    const rk = ringKey(spec);
    return typeof rk === 'string' && rk.length > 0 ? rk : 'default';
  } catch {
    return 'default';
  }
}

function loadPersistedState(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  rk: string,
  opts: { readonly initialCollapsed?: boolean; readonly initialSandbox?: boolean },
): ExpeditionState {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let state = createExpeditionState(rk, {
    collapsed: safeOpts.initialCollapsed,
    sandboxUnlocked: safeOpts.initialSandbox,
  });
  if (!storage || typeof storage.getItem !== 'function') return state;
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${rk}`);
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_EXPEDITION_STORAGE_CHARS) {
      const parsed = parseExpeditionState(rk, JSON.parse(raw));
      state = {
        ...parsed,
        collapsed: safeOpts.initialCollapsed ?? false,
        sandboxUnlocked: safeOpts.initialSandbox ?? parsed.sandboxUnlocked,
      };
    }
  } catch {
    // Ignore corrupt or blocked storage cleanly.
  }
  return state;
}

function savePersistedState(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  state: ExpeditionState,
): void {
  if (!storage || typeof storage.setItem !== 'function' || !state.ringKey) return;
  try {
    const serialized = JSON.stringify(serializeExpeditionState(state));
    if (serialized.length <= MAX_EXPEDITION_STORAGE_CHARS) {
      storage.setItem(`${STORAGE_PREFIX}${state.ringKey}`, serialized);
    }
  } catch {
    // Quota or private browsing storage failures never disrupt gameplay.
  }
}

export const EXPEDITION_LOOP_CSS = [
  '.aw-expedition-panel {',
  '  position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: var(--aw-z-hud-pill, 15);',
  '  width: min(304px, calc(100dvw - 2rem)); box-sizing: border-box; padding: 10px 12px;',
  '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.3);',
  '  background: rgba(11,15,24,0.88); color: #e2e8f0;',
  '  backdrop-filter: blur(8px); font: 12px/1.4 system-ui, -apple-system, sans-serif;',
  '  pointer-events: auto; user-select: none;',
  '}',
  '.aw-expedition-panel[data-open="true"], .aw-expedition-panel:has([data-open="true"]), .aw-expedition-panel:has([aria-expanded="true"]) {',
  '  z-index: var(--aw-z-hud-popover, 50);',
  '}',
  '.aw-expedition-panel[hidden], html.aw-clean .aw-expedition-panel, body.aw-clean .aw-expedition-panel, .aw-clean .aw-expedition-panel, .aw-ui.aw-clean .aw-expedition-panel, body:has(.aw-ui.aw-clean) .aw-expedition-panel { display: none; }',
  '.aw-exp-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }',
  '.aw-exp-title { font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #38bdf8; }',
  '.aw-exp-head-actions { display: inline-flex; align-items: center; gap: 6px; }',
  '.aw-exp-summary { margin-top: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #cbd5e1; }',
  '.aw-exp-bar { height: 5px; margin-top: 6px; border-radius: 999px; background: rgba(51,65,85,0.85); overflow: hidden; }',
  '.aw-exp-fill { height: 100%; width: 100%; transform-origin: left center; background: linear-gradient(90deg, #38bdf8, #7ef2a6); transition: transform 180ms ease-out; }',
  '.aw-exp-body { margin-top: 8px; }',
  '.aw-exp-body[hidden] { display: none; }',
  '.aw-exp-hint { font-size: 11px; color: #e2e8f0; margin-bottom: 8px; }',
  '.aw-exp-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 8px; }',
  '.aw-exp-stat { padding: 4px 6px; border-radius: 6px; background: rgba(30,41,59,0.72); text-align: center; }',
  '.aw-exp-stat-k { display: block; font-size: 10px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }',
  '.aw-exp-stat-v { display: block; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; font-weight: 600; color: #f8fafc; }',
  '.aw-exp-tiers { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }',
  '.aw-ui button.aw-exp-btn, .aw-exp-btn {',
  '  background: rgba(30,41,59,0.88); color: #e2e8f0; border: 1px solid rgba(148,163,184,0.32);',
  '  border-radius: 6px; padding: 4px 7px; font: 600 11px/1.25 system-ui, sans-serif; cursor: pointer;',
  '  text-align: left;',
  '}',
  '.aw-ui button.aw-exp-btn:hover:not(:disabled), .aw-exp-btn:hover:not(:disabled) { border-color: #38bdf8; }',
  '.aw-ui button.aw-exp-btn:focus-visible, .aw-exp-btn:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
  '.aw-ui button.aw-exp-btn[aria-pressed="true"], .aw-exp-btn[aria-pressed="true"] { border-color: #7ef2a6; color: #d1fae5; background: rgba(20,83,45,0.55); }',
  '.aw-ui button.aw-exp-btn:disabled, .aw-exp-btn:disabled { opacity: 0.52; cursor: not-allowed; }',
  '.aw-exp-btn-sub { display: block; font-weight: 400; font-size: 10px; color: #94a3b8; margin-top: 1px; }',
  '.aw-ui button.aw-exp-mini, .aw-exp-mini {',
  '  background: rgba(30,41,59,0.85); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.3);',
  '  border-radius: 5px; padding: 2px 6px; font: 600 10.5px/1.2 system-ui, sans-serif; cursor: pointer;',
  '}',
  '.aw-ui button.aw-exp-mini[aria-pressed="true"], .aw-exp-mini[aria-pressed="true"] { border-color: #fbbf24; color: #fef3c7; background: rgba(120,53,15,0.55); }',
  '@media (max-width: 680px) { .aw-exp-btn, .aw-exp-mini { min-height: 36px; } }',
  '@media (prefers-reduced-motion: reduce) { .aw-exp-fill { transition: none; } }',
  '@media (forced-colors: active) {',
  '  .aw-expedition-panel { forced-color-adjust: auto; background: Canvas; color: CanvasText; border-color: CanvasText; }',
  '  .aw-exp-fill { background: Highlight; forced-color-adjust: none; }',
  '  .aw-ui button.aw-exp-btn, .aw-exp-btn, .aw-ui button.aw-exp-btn:hover:not(:disabled), .aw-exp-btn:hover:not(:disabled), .aw-ui button.aw-exp-mini, .aw-exp-mini { forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-ui button.aw-exp-btn[aria-pressed="true"], .aw-exp-btn[aria-pressed="true"], .aw-ui button.aw-exp-mini[aria-pressed="true"], .aw-exp-mini[aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; }',
  '  .aw-ui button.aw-exp-btn:focus-visible, .aw-exp-btn:focus-visible, .aw-ui button.aw-exp-mini:focus-visible, .aw-exp-mini:focus-visible { outline: 2px solid Highlight; }',
  '}',
].join('\n');

function acquireStyle(doc: Document): () => void {
  if (!doc.head) return () => {};
  const prev = styleRefCount.get(doc) ?? 0;
  styleRefCount.set(doc, prev + 1);
  if (!doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = EXPEDITION_LOOP_CSS;
    doc.head.append(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = Math.max(0, (styleRefCount.get(doc) ?? 1) - 1);
    if (next === 0) {
      styleRefCount.delete(doc);
      try {
        doc.getElementById?.(STYLE_ID)?.remove();
      } catch {
        // Ignore detached DOM errors.
      }
    } else {
      styleRefCount.set(doc, next);
    }
  };
}

/** Attaches the lazy-loaded `?flags=expedition-loop` unified progression controller to `app`. */
export function attachExpeditionLoop(
  app: App,
  opts: AttachExpeditionLoopOptions = {},
): ExpeditionController {
  const safeOpts: AttachExpeditionLoopOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let storage: Pick<Storage, 'getItem' | 'setItem'> | null = null;
  if (safeOpts.storage !== undefined) {
    storage = safeOpts.storage;
  } else if (win) {
    try {
      storage = win.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  let stopped = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let state: ExpeditionState = loadPersistedState(storage, safeRingKey(activeSpec), safeOpts);
  let summary: ExpeditionSummary = computeExpeditionSummary(state);
  let releaseStyle: (() => void) | null = null;

  let rootEl: HTMLElement | null = null;
  let bodyEl: HTMLElement | null = null;
  let summaryEl: HTMLElement | null = null;
  let fillEl: HTMLElement | null = null;
  let hintEl: HTMLElement | null = null;
  let surveyValEl: HTMLElement | null = null;
  let loreValEl: HTMLElement | null = null;
  let discValEl: HTMLElement | null = null;
  let sandboxBtn: HTMLButtonElement | null = null;
  let collapseBtn: HTMLButtonElement | null = null;
  const tierBtns = new Map<TraversalHighlightId, { btn: HTMLButtonElement; sub: HTMLElement }>();

  let offView: (() => void) | undefined;
  let offSurvey: (() => void) | undefined;
  let offDiscovery: (() => void) | undefined;
  let offAtlas: (() => void) | undefined;
  let offCraft: (() => void) | undefined;
  let simAttached = false;

  function renderDom(): void {
    if (!rootEl) return;
    if (summaryEl) summaryEl.textContent = summary.compactLine;
    if (fillEl) {
      fillEl.style.transform = `scaleX(${Number(summary.progressRatio.toFixed(3))})`;
    }
    if (hintEl) hintEl.textContent = summary.nextHint;
    if (surveyValEl) surveyValEl.textContent = String(state.surveyCount);
    if (loreValEl) loreValEl.textContent = String(state.loreSightings);
    if (discValEl) discValEl.textContent = String(state.discoveryCount);
    if (bodyEl) bodyEl.hidden = state.collapsed;
    if (sandboxBtn) {
      sandboxBtn.setAttribute('aria-pressed', state.sandboxUnlocked ? 'true' : 'false');
      sandboxBtn.textContent = state.sandboxUnlocked ? 'Sandbox On' : 'Sandbox';
    }
    if (collapseBtn) {
      collapseBtn.setAttribute('aria-expanded', state.collapsed ? 'false' : 'true');
      collapseBtn.textContent = state.collapsed ? 'Expand' : 'Hide';
    }

    for (let i = 0; i < summary.highlights.length; i++) {
      const h: TraversalHighlight | undefined = summary.highlights[i];
      if (!h) continue;
      const entry = tierBtns.get(h.id);
      if (!entry) continue;
      entry.btn.disabled = !h.unlocked;
      entry.btn.setAttribute('aria-pressed', h.active ? 'true' : 'false');
      entry.sub.textContent = h.unlocked
        ? h.active
          ? 'Active'
          : state.sandboxUnlocked && !h.earned
            ? 'Sandbox'
            : 'Ready'
        : h.unlockHint;
    }
  }

  function commit(next: ExpeditionState, persist = true): void {
    if (stopped || next === state) return;
    const prevUnlocked = summary.unlockedCount;
    state = next;
    summary = computeExpeditionSummary(state);
    if (persist) savePersistedState(storage, state);
    renderDom();

    if (summary.unlockedCount > prevUnlocked) {
      try {
        obs.event('expedition.loop.unlock', {
          stage: summary.stage,
          unlockedCount: summary.unlockedCount,
          sandbox: state.sandboxUnlocked,
        });
      } catch {
        // Isolate optional telemetry failures.
      }
    }

    if (win && typeof CustomEvent !== 'undefined') {
      try {
        win.dispatchEvent(
          new CustomEvent<ExpeditionDetail>(EXPEDITION_LOOP_EVENT, {
            detail: { state, summary },
          }),
        );
      } catch {
        // Isolate custom event listener errors.
      }
    }
  }

  function activateHighlight(id: TraversalHighlightId): boolean {
    if (stopped) return false;
    const item = summary.highlights.find((h) => h.id === id);
    if (!item?.unlocked) return false;

    if (item.craftTier) {
      const api = craftUiApi(app);
      if (api.setCraftTier) {
        try {
          api.setCraftTier(item.craftTier);
        } catch {
          // Fall back to direct sim message below if bridge fails.
        }
      } else if (app.sim) {
        try {
          app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
          app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: item.craftTier });
        } catch {
          // Ignore closed sim channel.
        }
      }
    } else if (doc && typeof CustomEvent !== 'undefined') {
      try {
        doc.dispatchEvent(
          new CustomEvent(EXPEDITION_ACTION_EVENT, {
            detail: { action: 'activate-highlight', id },
          }),
        );
      } catch {
        // Isolate DOM listener throws.
      }
    }

    commit(setExpeditionActiveTier(state, id), false);
    try {
      obs.event('expedition.loop.activate', {
        tier: id,
        sandbox: state.sandboxUnlocked,
      });
    } catch {
      // Ignore telemetry failures.
    }
    return true;
  }

  // Mount compact collapsible Expedition Loop card inside `.aw-area.aw-bottom-right` (zero innerHTML).
  if (doc?.body) {
    releaseStyle = acquireStyle(doc);
    const panel = doc.createElement('aside');
    panel.className = 'aw-expedition-panel';
    panel.setAttribute('data-panel', 'expedition-loop');
    panel.setAttribute('aria-label', 'Expedition progress');

    const head = doc.createElement('div');
    head.className = 'aw-exp-head';
    const title = doc.createElement('span');
    title.className = 'aw-exp-title';
    title.textContent = 'Expedition';

    const headActions = doc.createElement('div');
    headActions.className = 'aw-exp-head-actions';
    sandboxBtn = doc.createElement('button');
    sandboxBtn.type = 'button';
    sandboxBtn.className = 'aw-exp-mini';
    sandboxBtn.setAttribute('data-action', 'toggle-sandbox');
    sandboxBtn.addEventListener('click', () => {
      commit(setExpeditionSandbox(state, !state.sandboxUnlocked));
    });

    collapseBtn = doc.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'aw-exp-mini';
    collapseBtn.setAttribute('data-action', 'toggle-collapse');
    collapseBtn.addEventListener('click', () => {
      commit(setExpeditionCollapsed(state, !state.collapsed), false);
    });

    headActions.append(sandboxBtn, collapseBtn);
    head.append(title, headActions);

    summaryEl = doc.createElement('div');
    summaryEl.className = 'aw-exp-summary';
    const bar = doc.createElement('div');
    bar.className = 'aw-exp-bar';
    fillEl = doc.createElement('div');
    fillEl.className = 'aw-exp-fill';
    bar.append(fillEl);

    bodyEl = doc.createElement('div');
    bodyEl.className = 'aw-exp-body';
    hintEl = doc.createElement('div');
    hintEl.className = 'aw-exp-hint';
    hintEl.setAttribute('aria-live', 'polite');

    const stats = doc.createElement('div');
    stats.className = 'aw-exp-stats';
    const addStat = (label: string): HTMLElement => {
      const box = doc.createElement('div');
      box.className = 'aw-exp-stat';
      const k = doc.createElement('span');
      k.className = 'aw-exp-stat-k';
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-exp-stat-v';
      v.textContent = '0';
      box.append(k, v);
      stats.append(box);
      return v;
    };
    surveyValEl = addStat('Surveys');
    loreValEl = addStat('Lore');
    discValEl = addStat('Discoveries');

    const tiers = doc.createElement('div');
    tiers.className = 'aw-exp-tiers';
    for (let i = 0; i < summary.highlights.length; i++) {
      const h = summary.highlights[i];
      if (!h) continue;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-exp-btn';
      btn.setAttribute('data-tier', h.id);
      btn.title = h.tagline;
      const nameSpan = doc.createElement('span');
      nameSpan.textContent = h.label;
      const subSpan = doc.createElement('span');
      subSpan.className = 'aw-exp-btn-sub';
      btn.append(nameSpan, subSpan);
      btn.addEventListener('click', () => {
        activateHighlight(h.id);
      });
      tierBtns.set(h.id, { btn, sub: subSpan });
      tiers.append(btn);
    }

    bodyEl.append(hintEl, stats, tiers);
    panel.append(head, summaryEl, bar, bodyEl);
    doc.body.append(panel);
    rootEl = panel;
    renderDom();
  }

  function attachSimListeners(): void {
    if (stopped || simAttached || !app.sim) return;
    simAttached = true;

    offSurvey = app.sim.on('survey', (m) => {
      if (stopped || !m) return;
      const raw = m as { kind?: string; feature?: { name?: string } };
      commit(recordExpeditionSurvey(state, raw.kind, raw.feature?.name));
    });

    offDiscovery = app.sim.on('discovery', (m) => {
      if (stopped || !m) return;
      const entry = (m as { entry?: { name?: string } }).entry;
      commit(recordExpeditionDiscovery(state, entry?.name));
    });

    offAtlas = app.sim.on('atlas', (m) => {
      if (stopped || !m?.snapshot) return;
      const snap = m.snapshot as {
        discoveries?: unknown[];
        visitedSectors?: unknown[];
      };
      const discCount = Array.isArray(snap.discoveries) ? snap.discoveries.length : 0;
      const secCount = Array.isArray(snap.visitedSectors) ? snap.visitedSectors.length : 0;
      commit(recordExpeditionAtlas(state, discCount, secCount));
    });

    offView = app.sim.on('view', (m) => {
      if (stopped || !activeSpec || !m) return;
      const next = recordExpeditionView(state, m.pos, activeSpec.circumferenceM);
      if (next !== state) {
        // Persist distance every ~25 m or on unlock threshold crossover to avoid storage churn.
        const persistNow = Math.floor(next.travelM / 25) !== Math.floor(state.travelM / 25);
        commit(next, persistNow);
      }
    });
  }

  offCraft = subscribeCraftTelemetry(app, (telemetry) => {
    if (stopped || !telemetry) return;
    const tier =
      telemetry.tier === 'suit' || telemetry.tier === 'flycycle' || telemetry.tier === 'ship'
        ? telemetry.tier
        : null;
    commit(setExpeditionActiveTier(state, tier), false);
  });

  const onLoreEvent = (ev: Event): void => {
    if (stopped || !ev) return;
    const detail = (ev as CustomEvent<Partial<ScriptDecoderPanelDetail> | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (ownProp(detail, 'active') === false) return;
    const glyphs = ownProp(detail, 'glyphs');
    if (!Array.isArray(glyphs)) return;
    let sighted = 0;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      if (!g || typeof g !== 'object' || Array.isArray(g)) continue;
      const gDecoded = ownProp(g, 'decoded');
      const gSightings = ownProp(g, 'sightings');
      if (gDecoded === true || (typeof gSightings === 'number' && gSightings > 0)) {
        sighted += 1;
      }
    }
    const events = ownProp<Array<{ headline?: string }>>(detail, 'events');
    const inscriptions = ownProp<Array<{ text?: string }>>(detail, 'inscriptions');
    const title =
      (Array.isArray(events) ? ownProp<string>(events[0], 'headline') : undefined) ??
      (Array.isArray(inscriptions) ? ownProp<string>(inscriptions[0], 'text') : undefined) ??
      null;
    if (sighted > 0) {
      commit(recordExpeditionLore(state, sighted, title));
    }
  };

  const onArtifactsEvent = (ev: Event): void => {
    if (stopped || !ev) return;
    const detail = (ev as CustomEvent<Partial<PhysicalArtifactsPanelDetail> | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (ownProp(detail, 'active') === false) return;
    const counts = ownProp(detail, 'counts');
    const rawBottle = ownProp(counts, 'bottle');
    const rawChime = ownProp(counts, 'chime');
    const bottleCount =
      typeof rawBottle === 'number' && Number.isFinite(rawBottle)
        ? Math.max(0, Math.floor(rawBottle))
        : 0;
    const chimeCount =
      typeof rawChime === 'number' && Number.isFinite(rawChime)
        ? Math.max(0, Math.floor(rawChime))
        : 0;
    const artifacts = ownProp(detail, 'artifacts');
    const itemsCount = Array.isArray(artifacts) ? artifacts.length : 0;
    const total = Math.max(bottleCount + chimeCount, itemsCount);
    const preview = ownProp(detail, 'arrivalPreview');
    const title =
      ownProp<string>(preview, 'label') ??
      (Array.isArray(artifacts) ? ownProp<string>(artifacts[0], 'label') : undefined) ??
      null;
    if (total > 0) {
      commit(recordExpeditionArtifacts(state, total, title));
    }
  };

  const onThermalsEvent = (ev: Event): void => {
    if (stopped || !ev) return;
    const detail = (ev as CustomEvent<Partial<RingThermalsHudDetail> | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      ownProp(detail, 'active') !== false &&
      ownProp(detail, 'gliding') === true &&
      state.activeTier !== 'glider'
    ) {
      commit(recordExpeditionGliderFlight(state));
    }
  };

  try {
    doc?.addEventListener(SCRIPT_DECODER_EVENT, onLoreEvent);
    doc?.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent);
    doc?.addEventListener(RING_THERMALS_EVENT, onThermalsEvent);
  } catch {
    // Isolate partial document mocks.
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreExpeditionHotkey(e, doc)) return;
    e.preventDefault();
    commit(setExpeditionCollapsed(state, !state.collapsed), false);
  };
  try {
    win?.addEventListener('keydown', onKeyDown);
  } catch {
    // Isolate partial window mocks.
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next: AppRingUpdate) => {
      if (stopped || !next) return;
      activeSpec = next.spec;
      state = loadPersistedState(storage, safeRingKey(activeSpec), {
        initialCollapsed: state.collapsed,
      });
      summary = computeExpeditionSummary(state);
      renderDom();
    });
  } catch {
    offRing = undefined;
  }

  if (app?.sim || !app?.started) {
    attachSimListeners();
  } else {
    void Promise.resolve(app.started).then(
      (ok) => {
        if (!ok || stopped) return;
        attachSimListeners();
      },
      () => {},
    );
  }

  return {
    getState: () => state,
    getSummary: () => summary,
    setSandbox(enabled: boolean) {
      commit(setExpeditionSandbox(state, enabled));
    },
    setCollapsed(collapsed: boolean) {
      commit(setExpeditionCollapsed(state, collapsed), false);
    },
    activateHighlight,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const fn of [
        offView,
        offSurvey,
        offDiscovery,
        offAtlas,
        offCraft,
        offRing,
        () => doc?.removeEventListener(SCRIPT_DECODER_EVENT, onLoreEvent),
        () => doc?.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent),
        () => doc?.removeEventListener(RING_THERMALS_EVENT, onThermalsEvent),
        () => win?.removeEventListener('keydown', onKeyDown),
        () => rootEl?.remove(),
        () => releaseStyle?.(),
      ]) {
        try {
          fn?.();
        } catch {
          // Isolate listener teardown errors.
        }
      }
      releaseStyle = null;
      rootEl = null;
      bodyEl = null;
      tierBtns.clear();
      activeSpec = undefined;
    },
  };
}
