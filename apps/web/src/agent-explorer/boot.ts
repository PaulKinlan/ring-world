// Lazy-loaded `?flags=agent-explorer` controller & WCAG 2.2 AA Perception HUD:
// Spawns 1-3 autonomous in-world AI Explorer companions (`Scout`, `Surveyor`, `Glider`)
// powered by `@arcward/sim` `agent-api`, streams their poses to `ExplorerAvatarsPass`
// (`arcward:explorer-avatars`), renders a live pure-CPU 17×17 Perception Lens `<canvas>`,
// displays the last 3 deterministic reasoning ticks, and offers solo-only Jump-to-Agent &
// Ride-Along Camera (strictly disabled on `/w/` shared worlds per AG3).
import { deltaPosS, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type AgentExplorerEngine,
  clampAirborneCylinderAltitude,
  createAgentExplorerEngine,
} from './engine.ts';
import { type PerceptionCanvas2DLike, renderPerceptionGridCanvas } from './lens.ts';
import {
  AGENT_EXPLORER_PERSONAS,
  buildAgentExplorerLogText,
  buildMcpMissionPrompt,
  DEFAULT_AGENT_PERSONA_ID,
  formatStripTelemetry,
  getAgentPersona,
  resolveGeneratorCommentary,
} from './personas.ts';
import {
  AGENT_WORLD_SIGNAL_EVENTS,
  type AgentWorldSignalsState,
  createEmptyWorldSignalsState,
  formatWorldSignalsSummary,
  parseAgentWorldSignalEvent,
} from './signals.ts';
import {
  AGENT_EXPLORER_HOTKEY_CODE,
  AGENT_EXPLORER_PRESETS,
  AGENT_GOAL_LABELS,
  type AgentExplorerGoal,
  type AgentExplorerPersonaId,
  type AgentExplorerPresetId,
  type AgentExplorerSnapshot,
  type ExplorerAvatarsBridgeDetail,
  MAX_AGENT_COMPANIONS,
} from './types.ts';

export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
export const AGENT_EXPLORER_STATUS_EVENT = 'arcward:agent-explorer-status';
export const AGENT_EXPLORER_TICK_MS = 100;

const STYLE_ID = 'aw-agent-explorer-styles';
const GOALS: readonly AgentExplorerGoal[] = [
  'landmark',
  'follow',
  'high_peak',
  'orbit_horizon',
  'scenic_circuit',
];
const MANUAL_MOVE_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

function prefersReducedMotion(win: Window | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

const styleRefCounts = new WeakMap<Document, number>();

export interface AgentExplorerController {
  readonly open: boolean;
  readonly rideAlongId: string | null;
  readonly count: number;
  readonly isSharedWorld: boolean;
  readonly activePersonaId: AgentExplorerPersonaId;
  setOpen(next: boolean): void;
  spawn(presetId: AgentExplorerPresetId): AgentExplorerSnapshot | null;
  dismiss(id: string): boolean;
  select(id: string | null): void;
  setGoal(id: string, goal: AgentExplorerGoal): boolean;
  startScenicCircuit(): AgentExplorerSnapshot | null;
  setPersona(id: string | null, personaId: AgentExplorerPersonaId): boolean;
  setPaused(id: string, paused: boolean): boolean;
  jumpToAgent(id: string): boolean;
  setRideAlong(id: string | null): boolean;
  getMcpMissionPrompt(): string;
  copyMcpMissionPrompt(): Promise<boolean>;
  getAgentLogText(): string;
  copyAgentLog(): Promise<boolean>;
  worldSignals(): AgentWorldSignalsState;
  step(dtS?: number): void;
  snapshots(): AgentExplorerSnapshot[];
  stop(): void;
}

export interface AttachAgentExplorerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly tickMs?: number;
  readonly autoStartLoop?: boolean;
  readonly initialOpen?: boolean;
  readonly engine?: AgentExplorerEngine;
  readonly copyText?: (text: string) => Promise<void> | void;
}

export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate hook, DOM, and teardown failures.
  }
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Fake DOMs in unit tests or locked frames may throw on classList access.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    return doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

function hasOpenModalOrAriaDialog(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore errors from incomplete test Document mocks.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

function isEditableRoleElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof (target as Element).getAttribute !== 'function') return false;
  try {
    const role = (target as Element).getAttribute('role')?.toLowerCase();
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

function isAnyEditableTarget(e: KeyboardEvent, doc: Document | undefined): boolean {
  if (isEditableKeyTarget(e.target) || isEditableRoleElement(e.target)) return true;
  try {
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          const item = path[i];
          if (item && (isEditableKeyTarget(item) || isEditableRoleElement(item))) {
            return true;
          }
        }
      }
    }
  } catch {
    // Ignore errors from synthetic events without full composedPath support.
  }
  try {
    const activeEl = doc?.activeElement;
    if (activeEl && (isEditableKeyTarget(activeEl) || isEditableRoleElement(activeEl))) {
      return true;
    }
  } catch {
    // Ignore errors from restricted or mock Document.activeElement.
  }
  return false;
}

export function shouldToggleAgentExplorerKey(
  e: KeyboardEvent | null | undefined,
  doc?: Document,
): boolean {
  if (!e) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== AGENT_EXPLORER_HOTKEY_CODE) return false;
  if (isAnyEditableTarget(e, doc)) return false;
  if (doc && (hasOpenModalOrAriaDialog(doc) || isCleanViewActive(doc))) return false;
  return true;
}

function safeRingKey(spec: RingSpec): string {
  try {
    return computeRingKey(spec);
  } catch {
    return 'ring-unknown';
  }
}

function readPlayerPos(app: App): RingPos {
  try {
    const live = app?.readLiveView?.();
    if (live?.pos && typeof live.pos === 'object' && !Array.isArray(live.pos)) return live.pos;
  } catch {
    // Fall back to cached snapshot if readLiveView throws.
  }
  try {
    const cur = app?.readCurrentView?.();
    if (cur?.pos && typeof cur.pos === 'object' && !Array.isArray(cur.pos)) return cur.pos;
  } catch {
    // Fall back to default spawn pose if readCurrentView throws.
  }
  return { ts0: 0, s: 0, u: 0, h: 1.65 };
}

export const AGENT_EXPLORER_CSS = `
.aw-ae-root {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
  pointer-events: none;
}
.aw-ae-root[data-open="true"],
.aw-ae-root:has([data-open="true"]),
.aw-ae-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ae-root {
  bottom: 64px;
}
:where(body:has(.aw-toast.aw-show)) .aw-ae-root {
  bottom: 108px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ae-root {
  bottom: 112px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 152px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 160px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 196px;
}
html.aw-clean .aw-ae-root,
body.aw-clean .aw-ae-root,
body:has(.aw-ui.aw-clean) .aw-ae-root,
.aw-ui.aw-clean .aw-ae-root,
.aw-clean .aw-ae-root {
  display: none;
}
.aw-ae-pill,
.aw-ae-drawer {
  pointer-events: auto;
  background: rgba(11, 18, 32, 0.92);
  border: 1px solid rgba(110, 178, 255, 0.38);
  border-radius: 10px;
  color: #f0f6fc;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
}
.aw-ae-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-pill:hover,
.aw-ae-btn:hover {
  background: rgba(24, 38, 66, 0.96);
  border-color: rgba(126, 200, 255, 0.72);
}
.aw-ae-pill:focus-visible,
.aw-ae-btn:focus-visible,
.aw-ae-chip:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ae-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #5ef2ff;
  flex: none;
}
.aw-ae-drawer {
  box-sizing: border-box;
  width: min(328px, calc(100vw - 28px));
  width: min(328px, calc(100dvw - 28px));
  max-height: min(560px, calc(100vh - 82px));
  max-height: min(560px, calc(100dvh - 82px));
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
  line-height: 1.4;
}
.aw-ae-drawer[hidden] {
  display: none;
}
.aw-ae-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ae-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #f4f8ff;
}
.aw-ae-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ae-btn,
.aw-ae-chip {
  min-height: 30px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid rgba(140, 185, 240, 0.35);
  background: rgba(18, 30, 52, 0.92);
  color: #eef5ff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-chip[aria-pressed="true"],
.aw-ae-btn[aria-pressed="true"] {
  background: rgba(34, 88, 134, 0.95);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-ae-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-ae-lens-wrap {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: rgba(7, 12, 22, 0.78);
  border: 1px solid rgba(120, 165, 220, 0.24);
  border-radius: 8px;
  padding: 8px;
}
.aw-ae-canvas {
  width: 119px;
  height: 119px;
  flex: none;
  border-radius: 6px;
  border: 1px solid rgba(126, 200, 255, 0.35);
  image-rendering: pixelated;
  background: #0b1220;
}
.aw-ae-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.aw-ae-stat {
  color: #d0e2f8;
  font-variant-numeric: tabular-nums;
}
.aw-ae-intent {
  color: #a7e4ff;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.aw-ae-badge {
  display: inline-block;
  align-self: flex-start;
  padding: 2px 6px;
  border-radius: 5px;
  background: rgba(42, 74, 112, 0.85);
  color: #e6f4ff;
  font-size: 11px;
  font-weight: 600;
}
.aw-ae-log {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-ae-log li {
  background: rgba(15, 24, 42, 0.85);
  border-left: 2px solid #5ef2ff;
  padding: 4px 7px;
  border-radius: 0 5px 5px 0;
  color: #ddeaf8;
  font-size: 11px;
}
.aw-ae-note {
  margin: 0;
  color: #bfd3ec;
  font-size: 11px;
}
.aw-ae-section-label {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d3f5;
}
.aw-ae-persona-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ae-perception {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  background: rgba(7, 12, 22, 0.88);
  border: 1px solid rgba(120, 165, 220, 0.28);
  border-radius: 8px;
  padding: 8px;
}
.aw-ae-perception-head {
  grid-column: 1 / -1;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d3f5;
}
.aw-ae-metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.aw-ae-metric-full {
  grid-column: 1 / -1;
}
.aw-ae-metric-k {
  font-size: 10px;
  font-weight: 600;
  color: #a9c6e8;
}
.aw-ae-metric-v {
  font-size: 11px;
  font-weight: 600;
  color: #f0f6fc;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-ae-mcp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-ae-copy-btn {
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-copy-btn:hover {
  background: #035388;
  border-color: #7dd3fc;
}
.aw-ae-copy-btn:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ae-circuit-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(126, 200, 255, 0.32);
  background: rgba(11, 24, 42, 0.88);
}
.aw-ae-circuit-bar[hidden] {
  display: none;
}
.aw-ae-circuit-status {
  font-size: 11px;
  font-weight: 600;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
}
.aw-ae-copy-status {
  font-size: 11px;
  color: #bae6fd;
  min-height: 15px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ae-pill,
  .aw-ae-btn,
  .aw-ae-chip,
  .aw-ae-copy-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ae-drawer,
  .aw-ae-perception,
  .aw-ae-lens-wrap,
  .aw-ae-badge,
  .aw-ae-log li,
  .aw-ae-circuit-bar {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ae-pill,
  .aw-ae-pill:hover,
  .aw-ae-btn,
  .aw-ae-btn:hover,
  .aw-ae-chip,
  .aw-ae-chip:hover,
  .aw-ae-copy-btn,
  .aw-ae-copy-btn:hover {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ae-btn:disabled,
  .aw-ae-btn:disabled:hover,
  .aw-ae-chip:disabled,
  .aw-ae-chip:disabled:hover,
  .aw-ae-copy-btn:disabled,
  .aw-ae-copy-btn:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ae-chip[aria-pressed="true"],
  .aw-ae-chip[aria-pressed="true"]:hover,
  .aw-ae-chip[aria-pressed="true"]:focus-visible,
  .aw-ae-btn[aria-pressed="true"],
  .aw-ae-btn[aria-pressed="true"]:hover,
  .aw-ae-btn[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ae-metric-k,
  .aw-ae-metric-v,
  .aw-ae-stat,
  .aw-ae-intent,
  .aw-ae-note,
  .aw-ae-circuit-status,
  .aw-ae-copy-status {
    color: inherit;
  }
  .aw-ae-pill:focus-visible,
  .aw-ae-btn:focus-visible,
  .aw-ae-chip:focus-visible,
  .aw-ae-copy-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = AGENT_EXPLORER_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 0) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, next);
  }
}

function createButton(doc: Document, label: string, className: string): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}

const MAX_AGENT_TICK_MS = 3_600_000;

export function attachAgentExplorer(
  app: App,
  opts: AttachAgentExplorerOptions = {},
): AgentExplorerController {
  const safeOpts: AttachAgentExplorerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const rawTickMs = safeOpts.tickMs;
  const tickMs =
    typeof rawTickMs === 'number' && Number.isFinite(rawTickMs)
      ? Math.max(40, Math.min(MAX_AGENT_TICK_MS, Math.floor(rawTickMs)))
      : AGENT_EXPLORER_TICK_MS;
  const autoStartLoop = safeOpts.autoStartLoop ?? true;

  const initialPathname =
    typeof safeOpts.pathname === 'string'
      ? safeOpts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';
  let sharedWorld = isSharedWorldPath(initialPathname);
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = activeSpec ? safeRingKey(activeSpec) : 'ring-unknown';
  let open = Boolean(safeOpts.initialOpen);
  let activePersonaId: AgentExplorerPersonaId = DEFAULT_AGENT_PERSONA_ID;
  let rideAlongId: string | null = null;
  let lastRideCamPos: RingPos | null = null;
  let pointerDragStart: { x: number; y: number } | null = null;
  let copyResetTimer: ReturnType<Window['setTimeout']> | null = null;
  let fallbackSignals: AgentWorldSignalsState = createEmptyWorldSignalsState();
  const seenSignalEvents = new WeakSet<Event>();
  let stopped = false;

  const engine: AgentExplorerEngine | null =
    safeOpts.engine ??
    (activeSpec
      ? createAgentExplorerEngine({
          spec: activeSpec,
          originPos: readPlayerPos(app),
        })
      : null);

  function dispatchAvatars(clear = false): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    const detail: ExplorerAvatarsBridgeDetail = engine
      ? engine.toAvatarsBridgeDetail(activeRingKey, { hideAgents: false, clear })
      : { ringKey: activeRingKey, hideAgents: false, clear: true, avatars: [] };
    safeCall(() =>
      doc.dispatchEvent(
        new CustomEvent<ExplorerAvatarsBridgeDetail>(EXPLORER_AVATARS_EVENT, { detail }),
      ),
    );
  }

  function dispatchStatus(): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    doc.dispatchEvent(
      new CustomEvent(AGENT_EXPLORER_STATUS_EVENT, {
        detail: {
          open,
          count: engine?.count ?? 0,
          selectedId: engine?.selectedId ?? null,
          activePersonaId,
          rideAlongId,
          sharedWorld,
        },
      }),
    );
  }

  function sendTeleportTo(snap: AgentExplorerSnapshot, smooth = false): boolean {
    if (sharedWorld || !app.sim) return false;
    const behindM = snap.form === 'ship' ? 28 : snap.form === 'flycycle' ? 14 : 6;
    const elevOffsetM = snap.form === 'explorer' ? 2.2 : 5.0;
    const rawH = activeSpec
      ? clampAirborneCylinderAltitude(snap.pos.h + elevOffsetM, activeSpec)
      : snap.pos.h + elevOffsetM;
    const rawPos: RingPos = {
      ts0: snap.pos.ts0,
      s: snap.pos.s - Math.cos(snap.yawRad) * behindM,
      u: snap.pos.u - Math.sin(snap.yawRad) * behindM,
      h: rawH,
    };
    const targetCamPos: RingPos = activeSpec
      ? normalisePos(rawPos, activeSpec.circumferenceM)
      : rawPos;
    let camPos = targetCamPos;
    if (smooth && lastRideCamPos && activeSpec && !prefersReducedMotion(win)) {
      const ds = deltaPosS(lastRideCamPos, targetCamPos, activeSpec.circumferenceM);
      const du = targetCamPos.u - lastRideCamPos.u;
      const dh = targetCamPos.h - lastRideCamPos.h;
      if (Math.hypot(ds, du, dh) <= 400) {
        const alpha = 0.45;
        camPos = normalisePos(
          {
            ts0: lastRideCamPos.ts0,
            s: lastRideCamPos.s + ds * alpha,
            u: lastRideCamPos.u + du * alpha,
            h: lastRideCamPos.h + dh * alpha,
          },
          activeSpec.circumferenceM,
        );
      }
    }
    lastRideCamPos = camPos;
    const lookPitch = snap.form === 'explorer' ? -0.14 : -0.18;
    app.sim.send({ v: 1, type: 'teleport', pos: camPos, look: [snap.yawRad, lookPitch] });
    return true;
  }

  // Build accessible zero-innerHTML HUD DOM when a Document is available.
  let root: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let pillLabel: HTMLSpanElement | null = null;
  let drawer: HTMLElement | null = null;
  let rosterRow: HTMLDivElement | null = null;
  let goalRow: HTMLDivElement | null = null;
  let lensCanvas: HTMLCanvasElement | null = null;
  let statName: HTMLDivElement | null = null;
  let statBearing: HTMLDivElement | null = null;
  let statIntent: HTMLDivElement | null = null;
  let statBadge: HTMLSpanElement | null = null;
  let metricBiome: HTMLSpanElement | null = null;
  let metricAltitude: HTMLSpanElement | null = null;
  let metricStrip: HTMLSpanElement | null = null;
  let metricWaypoint: HTMLSpanElement | null = null;
  let metricIntent: HTMLSpanElement | null = null;
  let metricSignals: HTMLSpanElement | null = null;
  let circuitBtn: HTMLButtonElement | null = null;
  let circuitBar: HTMLDivElement | null = null;
  let circuitStatusEl: HTMLSpanElement | null = null;
  let copyMcpBtn: HTMLButtonElement | null = null;
  let copyLogBtn: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLSpanElement | null = null;
  let logList: HTMLUListElement | null = null;
  let pauseBtn: HTMLButtonElement | null = null;
  let dismissBtn: HTMLButtonElement | null = null;
  let jumpBtn: HTMLButtonElement | null = null;
  let rideBtn: HTMLButtonElement | null = null;
  let sharedNote: HTMLParagraphElement | null = null;
  const spawnBtns = new Map<AgentExplorerPresetId, HTMLButtonElement>();
  const personaBtns = new Map<AgentExplorerPersonaId, HTMLButtonElement>();
  const goalBtns = new Map<AgentExplorerGoal, HTMLButtonElement>();

  function renderHud(): void {
    if (!doc || !root || !pillBtn || !pillLabel || !drawer) return;
    const snaps = engine?.snapshots() ?? [];
    const sel = engine?.selectedSnapshot() ?? null;

    pillLabel.textContent =
      snaps.length > 0
        ? `AI Companions (${snaps.length}/${MAX_AGENT_COMPANIONS}) · Alt+Shift+G`
        : 'AI Companions · Alt+Shift+G';
    pillBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    drawer.hidden = !open;

    const atCap = snaps.length >= MAX_AGENT_COMPANIONS || !engine;
    for (const btn of spawnBtns.values()) {
      btn.disabled = atCap;
    }

    if (rosterRow) {
      while (rosterRow.firstChild) rosterRow.firstChild.remove();
      if (snaps.length === 0) {
        const empty = doc.createElement('span');
        empty.className = 'aw-ae-note';
        empty.textContent = 'No active companions. Deploy Scout, Surveyor, or Glider above.';
        rosterRow.appendChild(empty);
      } else {
        for (const s of snaps) {
          const chip = createButton(doc, `${s.name}${s.paused ? ' (Paused)' : ''}`, 'aw-ae-chip');
          chip.setAttribute('aria-pressed', sel?.id === s.id ? 'true' : 'false');
          chip.addEventListener('click', () => {
            controller.select(s.id);
          });
          rosterRow.appendChild(chip);
        }
      }
    }

    const displayedPersonaId = sel?.personaId ?? activePersonaId;
    for (const [personaId, btn] of personaBtns) {
      btn.setAttribute('aria-pressed', displayedPersonaId === personaId ? 'true' : 'false');
    }

    for (const [goal, btn] of goalBtns) {
      btn.disabled = !sel;
      btn.setAttribute('aria-pressed', sel?.goal === goal ? 'true' : 'false');
    }

    if (circuitBtn) {
      circuitBtn.disabled = !engine;
      circuitBtn.setAttribute('aria-pressed', sel?.goal === 'scenic_circuit' ? 'true' : 'false');
    }
    if (circuitBar && circuitStatusEl) {
      const c = sel?.circuit ?? null;
      circuitBar.hidden = !c;
      if (c) {
        circuitStatusEl.textContent = `Stop ${c.stopIndex + 1}/${c.totalStops} · ${c.stopLabel} · Brg ${Math.round(c.bearingDeg)}° · ${Math.round(c.distanceM)} m`;
      } else {
        circuitStatusEl.textContent = '';
      }
    }

    if (pauseBtn) {
      pauseBtn.disabled = !sel;
      pauseBtn.textContent = sel?.paused ? 'Resume' : 'Pause';
    }
    if (dismissBtn) {
      dismissBtn.disabled = !sel;
    }
    if (jumpBtn) {
      jumpBtn.disabled = !sel || sharedWorld || !app.sim;
      jumpBtn.title = sharedWorld ? 'Solo /r/ worlds only (AG3)' : 'Jump camera near companion';
    }
    if (rideBtn) {
      const riding = Boolean(sel && rideAlongId === sel.id);
      rideBtn.disabled = !sel || sharedWorld || !app.sim;
      rideBtn.setAttribute('aria-pressed', riding ? 'true' : 'false');
      rideBtn.textContent = riding ? 'Stop Follow' : 'Follow Agent';
      rideBtn.title = sharedWorld
        ? 'Solo /r/ worlds only (AG3)'
        : 'Spectate companion live (press movement keys or Esc to release)';
    }
    if (sharedNote) {
      sharedNote.hidden = !sharedWorld;
    }

    if (statName && statBearing && statBadge) {
      if (!sel) {
        statName.textContent = 'Perception Lens (17×17)';
        statBearing.textContent = 'Deploy an AI companion to inspect its live spatial grid.';
        if (statIntent) statIntent.textContent = 'Intent: Standby';
        statBadge.textContent = 'Idle';
      } else {
        const stripLabel = sel.isCylinder
          ? sel.stripStatus === 'window'
            ? 'Cavity Window'
            : sel.stripStatus === 'land'
              ? 'Land Strip'
              : "O'Neill Rim"
          : 'Open Ring';
        statName.textContent = `${sel.name} · ${sel.targetLabel}`;
        statBearing.textContent = `Brg ${Math.round(sel.bearingDeg)}° · ${Math.round(sel.distanceToGoalM)} m · h ${Math.round(sel.pos.h)} m`;
        if (statIntent) {
          statIntent.textContent = `${sel.intent} · ${sel.effectiveGravityG.toFixed(2)} g (${stripLabel})`;
        }
        statBadge.textContent = sel.paused
          ? 'Paused'
          : sel.recoveryPhase !== 'none'
            ? `Recovery: ${sel.recoveryPhase}`
            : `Status: ${sel.status}`;
      }
    }

    if (metricBiome && metricAltitude && metricStrip && metricWaypoint && metricIntent) {
      if (!sel) {
        const gen = resolveGeneratorCommentary(activeSpec?.generator);
        const persona = getAgentPersona(activePersonaId);
        metricBiome.textContent = `${gen.label} · Standby`;
        metricAltitude.textContent = persona.preferredAltitudeBand;
        metricStrip.textContent =
          activeSpec?.ends === 'caps' ? "O'Neill Cylinder · 0 avoids" : 'Open Ring · continuous';
        metricWaypoint.textContent = 'No active waypoint';
        metricIntent.textContent = `Standby (${persona.label})`;
      } else {
        metricBiome.textContent = `${sel.generatorLabel} · ${sel.biomeLabel}`;
        metricAltitude.textContent = sel.isCylinder
          ? `${Math.round(sel.pos.h)} m · ${sel.effectiveGravityG.toFixed(2)} g`
          : `${Math.round(sel.pos.h)} m AGL`;
        metricStrip.textContent = formatStripTelemetry(
          sel.isCylinder,
          sel.stripStatus,
          sel.stripIndex,
          sel.stripCount,
          sel.avoidedWindowStrips,
        );
        metricWaypoint.textContent = `${Math.round(sel.distanceToGoalM)} m · Brg ${Math.round(sel.bearingDeg)}°`;
        metricIntent.textContent = `${sel.intent} (${sel.personaLabel})`;
      }
    }

    if (metricSignals) {
      const currentSignals = engine?.worldSignals() ?? fallbackSignals;
      metricSignals.textContent = formatWorldSignalsSummary(currentSignals);
    }

    if (lensCanvas) {
      try {
        const ctx2d = lensCanvas.getContext('2d') as PerceptionCanvas2DLike | null;
        if (ctx2d) {
          renderPerceptionGridCanvas(ctx2d, lensCanvas.width, lensCanvas.height, sel?.grid ?? null);
        }
      } catch {
        // Headless DOM shims without Canvas2D remain non-fatal.
      }
    }

    if (logList) {
      while (logList.firstChild) logList.firstChild.remove();
      const entries = sel?.reasoning ?? [];
      if (entries.length === 0) {
        const li = doc.createElement('li');
        li.textContent = 'Awaiting companion perception tick…';
        logList.appendChild(li);
      } else {
        for (const entry of entries) {
          const li = doc.createElement('li');
          li.textContent = `t+${entry.simTimeS.toFixed(1)}s · ${entry.text}`;
          logList.appendChild(li);
        }
      }
    }
  }

  if (doc?.body) {
    ensureStyles(doc);
    root = doc.createElement('div');
    root.className = 'aw-ae-root';
    root.dataset.panel = 'agent-explorer';

    drawer = doc.createElement('section');
    drawer.className = 'aw-ae-drawer';
    drawer.setAttribute('role', 'region');
    drawer.setAttribute('aria-label', 'AI Explorer Companions & Perception Lens');
    drawer.hidden = !open;

    const header = doc.createElement('div');
    header.className = 'aw-ae-header';
    const heading = doc.createElement('h2');
    heading.className = 'aw-ae-title';
    heading.textContent = 'AI Explorer Companions';
    const closeBtn = createButton(doc, 'Close', 'aw-ae-btn');
    closeBtn.setAttribute('aria-label', 'Close AI Explorer Companions');
    closeBtn.addEventListener('click', () => {
      controller.setOpen(false);
    });
    header.append(heading, closeBtn);

    const spawnRow = doc.createElement('div');
    spawnRow.className = 'aw-ae-row';
    for (const preset of AGENT_EXPLORER_PRESETS) {
      const btn = createButton(doc, `+ ${preset.name}`, 'aw-ae-btn');
      btn.title = preset.role;
      btn.addEventListener('click', () => {
        controller.spawn(preset.id);
      });
      spawnBtns.set(preset.id, btn);
      spawnRow.appendChild(btn);
    }
    circuitBtn = createButton(doc, 'Scenic Circuit (4 Stops)', 'aw-ae-chip');
    circuitBtn.dataset.action = 'scenic-circuit';
    circuitBtn.title =
      "Launch a deterministic 4-stop wrap-safe scenic tour (stays on solid Land Strips on O'Neill Option B)";
    circuitBtn.setAttribute('aria-pressed', 'false');
    circuitBtn.addEventListener('click', () => {
      controller.startScenicCircuit();
    });
    spawnRow.appendChild(circuitBtn);

    circuitBar = doc.createElement('div');
    circuitBar.className = 'aw-ae-circuit-bar';
    circuitBar.dataset.aeCircuit = 'bar';
    circuitBar.hidden = true;
    circuitStatusEl = doc.createElement('span');
    circuitStatusEl.className = 'aw-ae-circuit-status';
    circuitStatusEl.dataset.aeCircuitStatus = '';
    circuitStatusEl.setAttribute('role', 'status');
    circuitStatusEl.setAttribute('aria-live', 'polite');
    circuitBar.appendChild(circuitStatusEl);

    rosterRow = doc.createElement('div');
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
      personaBtns.set(persona.id, btn);
      personaRow.appendChild(btn);
    }
    personaBlock.append(personaLabel, personaRow);

    goalRow = doc.createElement('div');
    goalRow.className = 'aw-ae-row';
    for (const goal of GOALS) {
      const btn = createButton(doc, AGENT_GOAL_LABELS[goal], 'aw-ae-chip');
      btn.addEventListener('click', () => {
        const sel = engine?.selectedSnapshot();
        if (sel) controller.setGoal(sel.id, goal);
      });
      goalBtns.set(goal, btn);
      goalRow.appendChild(btn);
    }

    const lensWrap = doc.createElement('div');
    lensWrap.className = 'aw-ae-lens-wrap';
    lensCanvas = doc.createElement('canvas');
    lensCanvas.className = 'aw-ae-canvas';
    lensCanvas.width = 119;
    lensCanvas.height = 119;
    lensCanvas.setAttribute('role', 'img');
    lensCanvas.setAttribute('aria-label', '17 by 17 ego-oriented AI perception grid');

    const meta = doc.createElement('div');
    meta.className = 'aw-ae-meta';
    statName = doc.createElement('div');
    statName.className = 'aw-ae-stat';
    statBearing = doc.createElement('div');
    statBearing.className = 'aw-ae-stat';
    statIntent = doc.createElement('div');
    statIntent.className = 'aw-ae-intent';
    statIntent.setAttribute('role', 'status');
    statIntent.setAttribute('aria-live', 'polite');
    statBadge = doc.createElement('span');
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
    metricBiome = biomeCell.value;
    metricAltitude = altCell.value;
    metricStrip = stripCell.value;
    metricWaypoint = waypointCell.value;
    metricIntent = intentCell.value;
    metricSignals = signalsCell.value;
    perceptionCard.append(
      perceptionHead,
      biomeCell.wrap,
      altCell.wrap,
      stripCell.wrap,
      waypointCell.wrap,
      intentCell.wrap,
      signalsCell.wrap,
    );

    logList = doc.createElement('ul');
    logList.className = 'aw-ae-log';
    logList.setAttribute('aria-live', 'polite');

    const actionRow = doc.createElement('div');
    actionRow.className = 'aw-ae-row';
    pauseBtn = createButton(doc, 'Pause', 'aw-ae-btn');
    pauseBtn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      if (sel) controller.setPaused(sel.id, !sel.paused);
    });
    dismissBtn = createButton(doc, 'Dismiss', 'aw-ae-btn');
    dismissBtn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      if (sel) controller.dismiss(sel.id);
    });
    jumpBtn = createButton(doc, 'Jump to Agent', 'aw-ae-btn');
    jumpBtn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      if (sel) controller.jumpToAgent(sel.id);
    });
    rideBtn = createButton(doc, 'Follow Agent', 'aw-ae-btn');
    rideBtn.addEventListener('click', () => {
      const sel = engine?.selectedSnapshot();
      if (!sel) return;
      controller.setRideAlong(rideAlongId === sel.id ? null : sel.id);
    });
    actionRow.append(pauseBtn, dismissBtn, jumpBtn, rideBtn);

    const mcpRow = doc.createElement('div');
    mcpRow.className = 'aw-ae-mcp-row';
    copyMcpBtn = createButton(doc, 'Copy MCP Mission Prompt', 'aw-ae-copy-btn');
    copyMcpBtn.dataset.action = 'copy-mcp-prompt';
    copyMcpBtn.title = 'Copy a ready-to-use MCP exploration prompt for this world & companion';
    copyMcpBtn.addEventListener('click', () => {
      void controller.copyMcpMissionPrompt();
    });
    copyLogBtn = createButton(doc, 'Copy Agent Log', 'aw-ae-copy-btn');
    copyLogBtn.dataset.action = 'copy-agent-log';
    copyLogBtn.title =
      'Copy current companion telemetry, Scenic Circuit leg & recent reasoning log';
    copyLogBtn.addEventListener('click', () => {
      void controller.copyAgentLog();
    });
    copyStatusEl = doc.createElement('span');
    copyStatusEl.className = 'aw-ae-copy-status';
    copyStatusEl.dataset.aeCopyStatus = '';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    mcpRow.append(copyMcpBtn, copyLogBtn, copyStatusEl);

    sharedNote = doc.createElement('p');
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

    pillBtn = createButton(doc, '', 'aw-ae-pill');
    pillBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const dot = doc.createElement('span');
    dot.className = 'aw-ae-dot';
    dot.setAttribute('aria-hidden', 'true');
    pillLabel = doc.createElement('span');
    pillBtn.append(dot, pillLabel);
    pillBtn.addEventListener('click', () => {
      controller.setOpen(!open);
    });

    root.append(drawer, pillBtn);
    doc.body.appendChild(root);
  }

  // Capture-phase keyboard handler so Escape closes cleanly before input capture calls preventDefault(),
  // and manual movement keys yield spectator ride-along cleanly back to the human explorer.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (rideAlongId !== null && !isAnyEditableTarget(e, doc)) {
      if (
        (e.key === 'Escape' || e.code === 'Escape') &&
        !e.altKey &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        if (!isCleanViewActive(doc) && !hasOpenModalOrAriaDialog(doc)) {
          controller.setRideAlong(null);
          if (open) {
            e.preventDefault();
            e.stopPropagation();
            controller.setOpen(false);
            pillBtn?.focus?.();
          }
          return;
        }
      } else if (!e.altKey && !e.ctrlKey && !e.metaKey && MANUAL_MOVE_CODES.has(e.code ?? '')) {
        controller.setRideAlong(null);
        return;
      }
    }
    if (
      (e.key === 'Escape' || e.code === 'Escape') &&
      !e.altKey &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      open
    ) {
      if (isAnyEditableTarget(e, doc) || isCleanViewActive(doc) || hasOpenModalOrAriaDialog(doc)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(false);
      pillBtn?.focus?.();
      return;
    }
    if (shouldToggleAgentExplorerKey(e, doc)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(!open);
    }
  };
  win?.addEventListener('keydown', onKeyDown, true);

  const isInsideHud = (target: EventTarget | null): boolean => {
    if (!root || !target) return false;
    try {
      return typeof root.contains === 'function' && root.contains(target as Node);
    } catch {
      return false;
    }
  };

  const onPointerDown = (e: Event): void => {
    if (stopped || rideAlongId === null) return;
    if (isInsideHud(e.target)) return;
    const pe = e as PointerEvent;
    pointerDragStart = { x: pe.clientX ?? 0, y: pe.clientY ?? 0 };
  };
  const onPointerMove = (e: Event): void => {
    if (stopped || rideAlongId === null || !pointerDragStart) return;
    const pe = e as PointerEvent;
    const dx = (pe.clientX ?? 0) - pointerDragStart.x;
    const dy = (pe.clientY ?? 0) - pointerDragStart.y;
    if (dx * dx + dy * dy >= 16) {
      pointerDragStart = null;
      controller.setRideAlong(null);
    }
  };
  const onPointerUp = (): void => {
    pointerDragStart = null;
  };
  win?.addEventListener('pointerdown', onPointerDown);
  win?.addEventListener('pointermove', onPointerMove);
  win?.addEventListener('pointerup', onPointerUp);

  // Passive M3/M4/M5 cross-feature signal listeners with strict doc -> win event deduplication.
  const onWorldSignal = (e: Event): void => {
    if (stopped || !e) return;
    if (seenSignalEvents.has(e)) return;
    seenSignalEvents.add(e);
    const detail = (e as CustomEvent<unknown>).detail;
    const anchorPos = engine?.selectedSnapshot()?.pos ?? readPlayerPos(app);
    const parsed = parseAgentWorldSignalEvent(e.type, detail, anchorPos, activeSpec);
    if (!parsed) return;
    if (engine) {
      engine.observeWorldSignal(parsed);
    } else {
      fallbackSignals = {
        shelter: parsed.kind === 'shelter' ? parsed : fallbackSignals.shelter,
        fauna: parsed.kind === 'fauna' ? parsed : fallbackSignals.fauna,
        transit: parsed.kind === 'transit' ? parsed : fallbackSignals.transit,
        lastEventKind: parsed.kind,
        receivedCount: fallbackSignals.receivedCount + 1,
      };
    }
    if (open) renderHud();
    dispatchStatus();
  };
  for (const eventName of AGENT_WORLD_SIGNAL_EVENTS) {
    safeCall(() => doc?.addEventListener?.(eventName, onWorldSignal as EventListener));
    safeCall(() => win?.addEventListener?.(eventName, onWorldSignal as EventListener));
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next: AppRingUpdate) => {
      if (stopped) return;
      activeSpec = next?.spec;
      activeRingKey = activeSpec ? safeRingKey(activeSpec) : 'ring-unknown';
      sharedWorld = isSharedWorldPath(
        typeof win?.location?.pathname === 'string' ? win.location.pathname : initialPathname,
      );
      rideAlongId = null;
      lastRideCamPos = null;
      pointerDragStart = null;
      fallbackSignals = createEmptyWorldSignalsState();
      dispatchAvatars(true);
      if (activeSpec) {
        engine?.setRing(activeSpec, next.spawn);
      }
      renderHud();
      dispatchStatus();
    });
  } catch {
    unsubRing = undefined;
  }

  const timerId =
    autoStartLoop && win && typeof win.setInterval === 'function'
      ? win.setInterval(() => {
          if (stopped || doc?.visibilityState === 'hidden') return;
          controller.step(tickMs / 1000);
        }, tickMs)
      : null;

  async function writeClipboardText(text: string): Promise<boolean> {
    if (safeOpts.copyText) {
      try {
        await safeOpts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    try {
      const clip = win?.navigator?.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        await clip.writeText(text);
        return true;
      }
    } catch {
      // Fall through to execCommand('copy') fallback below.
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      try {
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        if (ta.style) {
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
        }
        doc.body.appendChild(ta);
        ta.select?.();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  }

  function setCopyStatus(message: string): void {
    if (!copyStatusEl) return;
    copyStatusEl.textContent = message;
    if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
      win.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (message && typeof win?.setTimeout === 'function') {
      copyResetTimer = win.setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && copyStatusEl) copyStatusEl.textContent = '';
      }, 2500);
    }
  }

  const controller: AgentExplorerController = {
    get open(): boolean {
      return open;
    },
    get rideAlongId(): string | null {
      return rideAlongId;
    },
    get count(): number {
      return engine?.count ?? 0;
    },
    get isSharedWorld(): boolean {
      return sharedWorld;
    },
    get activePersonaId(): AgentExplorerPersonaId {
      return engine?.selectedSnapshot()?.personaId ?? activePersonaId;
    },

    setOpen(next: boolean): void {
      if (stopped) return;
      open = Boolean(next);
      if (open) {
        app.exitPointerLock?.();
      }
      renderHud();
      dispatchStatus();
    },

    spawn(presetId: AgentExplorerPresetId): AgentExplorerSnapshot | null {
      if (stopped || !engine) return null;
      const snap = engine.spawn(presetId, readPlayerPos(app), activePersonaId);
      if (!snap) return null;
      dispatchAvatars(false);
      renderHud();
      dispatchStatus();
      return snap;
    },

    dismiss(id: string): boolean {
      if (stopped || !engine) return false;
      const ok = engine.dismiss(id);
      if (!ok) return false;
      if (rideAlongId === id) {
        rideAlongId = null;
        lastRideCamPos = null;
      }
      dispatchAvatars(engine.count === 0);
      renderHud();
      dispatchStatus();
      return true;
    },

    select(id: string | null): void {
      if (stopped || !engine) return;
      engine.select(id);
      const sel = engine.selectedSnapshot();
      if (sel) activePersonaId = sel.personaId;
      renderHud();
      dispatchStatus();
    },

    setGoal(id: string, goal: AgentExplorerGoal): boolean {
      if (stopped || !engine) return false;
      const ok = engine.setGoal(id, goal, readPlayerPos(app));
      if (!ok) return false;
      renderHud();
      dispatchStatus();
      return true;
    },

    startScenicCircuit(): AgentExplorerSnapshot | null {
      if (stopped || !engine) return null;
      const snap = engine.startScenicCircuit(engine.selectedId, readPlayerPos(app));
      if (!snap) return null;
      dispatchAvatars(false);
      renderHud();
      dispatchStatus();
      return snap;
    },

    setPersona(id: string | null, personaId: AgentExplorerPersonaId): boolean {
      if (stopped) return false;
      const persona = getAgentPersona(personaId);
      activePersonaId = persona.id;
      if (id !== null) {
        if (!engine) return false;
        const ok = engine.setPersona(id, persona.id, readPlayerPos(app));
        if (!ok) return false;
      } else if (engine) {
        const sel = engine.selectedSnapshot();
        if (sel) {
          engine.setPersona(sel.id, persona.id, readPlayerPos(app));
        }
      }
      renderHud();
      dispatchStatus();
      return true;
    },

    setPaused(id: string, paused: boolean): boolean {
      if (stopped || !engine) return false;
      const ok = engine.setPaused(id, paused);
      if (!ok) return false;
      renderHud();
      dispatchStatus();
      return true;
    },

    jumpToAgent(id: string): boolean {
      if (stopped || !engine || sharedWorld) return false;
      const snap = engine.snapshots().find((s) => s.id === id);
      if (!snap) return false;
      return sendTeleportTo(snap, false);
    },

    setRideAlong(id: string | null): boolean {
      if (stopped) return false;
      if (id === null) {
        rideAlongId = null;
        lastRideCamPos = null;
        pointerDragStart = null;
        renderHud();
        dispatchStatus();
        return true;
      }
      if (sharedWorld || !engine || !app.sim) return false;
      const snap = engine.snapshots().find((s) => s.id === id);
      if (!snap) return false;
      rideAlongId = id;
      lastRideCamPos = null;
      sendTeleportTo(snap, false);
      renderHud();
      dispatchStatus();
      return true;
    },

    getMcpMissionPrompt(): string {
      const sel = engine?.selectedSnapshot() ?? null;
      return buildMcpMissionPrompt({
        ringKey: activeRingKey,
        spec: activeSpec,
        personaId: sel?.personaId ?? activePersonaId,
        snapshot: sel,
        fallbackPos: readPlayerPos(app),
      });
    },

    async copyMcpMissionPrompt(): Promise<boolean> {
      if (stopped) return false;
      const prompt = controller.getMcpMissionPrompt();
      const copied = await writeClipboardText(prompt);
      if (stopped) return false;
      setCopyStatus(copied ? 'Copied MCP mission prompt' : 'Copy unavailable in this browser');
      return copied;
    },

    getAgentLogText(): string {
      const sel = engine?.selectedSnapshot() ?? null;
      return buildAgentExplorerLogText({
        ringKey: activeRingKey,
        spec: activeSpec,
        personaId: sel?.personaId ?? activePersonaId,
        snapshot: sel,
      });
    },

    async copyAgentLog(): Promise<boolean> {
      if (stopped) return false;
      const logText = controller.getAgentLogText();
      const copied = await writeClipboardText(logText);
      if (stopped) return false;
      setCopyStatus(copied ? 'Copied agent log' : 'Copy unavailable in this browser');
      return copied;
    },

    worldSignals(): AgentWorldSignalsState {
      return engine?.worldSignals() ?? { ...fallbackSignals };
    },

    step(dtS = tickMs / 1000): void {
      if (stopped || !engine || engine.count === 0) return;
      engine.step(dtS, readPlayerPos(app));
      dispatchAvatars(false);
      if (rideAlongId && !sharedWorld) {
        const riding = engine.snapshots().find((s) => s.id === rideAlongId);
        if (riding) sendTeleportTo(riding, true);
        else {
          rideAlongId = null;
          lastRideCamPos = null;
        }
      }
      if (open) renderHud();
    },

    snapshots(): AgentExplorerSnapshot[] {
      return engine?.snapshots() ?? [];
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      rideAlongId = null;
      lastRideCamPos = null;
      pointerDragStart = null;
      if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
        safeCall(() => win.clearTimeout(copyResetTimer as ReturnType<Window['setTimeout']>));
        copyResetTimer = null;
      }
      if (timerId !== null && win && typeof win.clearInterval === 'function') {
        safeCall(() => win.clearInterval(timerId));
      }
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      safeCall(() => win?.removeEventListener('pointerdown', onPointerDown));
      safeCall(() => win?.removeEventListener('pointermove', onPointerMove));
      safeCall(() => win?.removeEventListener('pointerup', onPointerUp));
      for (const eventName of AGENT_WORLD_SIGNAL_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onWorldSignal as EventListener));
        safeCall(() => win?.removeEventListener?.(eventName, onWorldSignal as EventListener));
      }
      fallbackSignals = createEmptyWorldSignalsState();
      safeCall(unsubRing);
      safeCall(() => engine?.dismissAll());
      dispatchAvatars(true);
      safeCall(() => root?.remove());
      root = null;
      circuitBtn = null;
      circuitBar = null;
      circuitStatusEl = null;
      copyMcpBtn = null;
      copyLogBtn = null;
      copyStatusEl = null;
      if (doc) safeCall(() => releaseStyles(doc));
    },
  };

  renderHud();
  dispatchStatus();
  return controller;
}
