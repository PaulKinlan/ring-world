// Lazy-loaded `?flags=flight-autopilot` Terrain-Following Cruise & O'Neill Corridor Autopilot UI (#331, #2219).
// Guaranteed 0-overlap left-rail dock (`left: 14px; top: 374px;`), native `<dialog>` control panel,
// powered by `@arcward/sim`'s `stepFlightAutopilot`, instant manual yield on WASD/arrows/pointer-drag/
// Escape/onRingChange/stop, collision-free `Alt+Shift+=`, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-clean CSS, ref-counted `<style>`, and idempotent `stop()`.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import {
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotTelemetry,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_PRESETS,
  type FlightAutopilotAltitudePresetId,
  type FlightAutopilotHeadingSnapId,
  type FlightAutopilotPose,
  type FlightAutopilotPresetId,
  type FlightAutopilotTelemetry,
  type FlightAutopilotYieldReason,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotPreset,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
} from './model.ts';

const STYLE_ID = 'aw-flight-autopilot-styles';
const styleRefCounts = new WeakMap<Document, number>();

export interface FlightAutopilotController {
  readonly open: boolean;
  readonly active: boolean;
  readonly preset: FlightAutopilotPresetId;
  readonly altitudePreset: FlightAutopilotAltitudePresetId | null;
  readonly headingSnap: FlightAutopilotHeadingSnapId | null;
  readonly stayOnLandStrip: boolean;
  setOpen(next: boolean): void;
  setPreset(preset: FlightAutopilotPresetId): void;
  setAltitudePreset(id: FlightAutopilotAltitudePresetId): number;
  snapHeading(id: FlightAutopilotHeadingSnapId): void;
  setStayOnLandStrip(next: boolean): void;
  disengage(reason?: FlightAutopilotYieldReason): void;
  step(dtS?: number): FlightAutopilotPose | null;
  telemetry(): FlightAutopilotTelemetry;
  stop(): void;
}

export interface AttachFlightAutopilotOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly sampleHeightM?: FlightAutopilotHeightSampler;
  readonly autoStartLoop?: boolean;
}

export const FLIGHT_AUTOPILOT_CSS = `
.aw-fa-host {
  position: fixed;
  left: 14px;
  top: 374px;
  z-index: 26;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
html.aw-clean .aw-fa-host,
body:has(.aw-ui.aw-clean) .aw-fa-host {
  display: none;
}
.aw-fa-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font: 600 13px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-pill[data-active="true"] {
  border-color: rgba(56, 189, 248, 0.92);
  background: rgba(12, 54, 84, 0.94);
}
.aw-fa-pill:hover,
.aw-fa-btn:hover,
.aw-fa-chip:hover,
.aw-fa-quick-off:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(125, 211, 252, 0.85);
}
.aw-fa-pill:focus-visible,
.aw-fa-btn:focus-visible,
.aw-fa-chip:focus-visible,
.aw-fa-quick-off:focus-visible,
.aw-fa-switch:focus-visible,
.aw-fa-close:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-fa-kbd {
  font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 5px;
  padding: 2px 5px;
}
.aw-fa-quick-off {
  appearance: none;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(248, 113, 113, 0.65);
  background: rgba(69, 18, 24, 0.92);
  color: #fee2e2;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-quick-off[hidden],
.aw-fa-strip-row[hidden],
.aw-fa-corridor[hidden],
.aw-fa-chip[hidden] {
  display: none;
}
.aw-fa-dialog {
  width: min(500px, calc(100vw - 28px));
  max-height: min(640px, calc(100vh - 48px));
  margin: auto;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  overflow-y: auto;
}
.aw-fa-dialog::backdrop {
  background: rgba(4, 8, 16, 0.64);
  backdrop-filter: blur(4px);
}
.aw-fa-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-fa-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-fa-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-fa-modes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.aw-fa-btn {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  text-align: left;
  border: 1px solid rgba(125, 211, 252, 0.34);
  background: rgba(18, 30, 52, 0.92);
  color: #f0f6fc;
  border-radius: 10px;
  min-height: 44px;
  padding: 9px 11px;
  font: 600 13px/1.25 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-btn[aria-pressed="true"] {
  background: rgba(14, 116, 144, 0.8);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-fa-btn-desc {
  font-size: 11px;
  font-weight: 400;
  color: #dbeafe;
}
.aw-fa-section {
  margin-top: 12px;
}
.aw-fa-section-label {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #bae6fd;
}
.aw-fa-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-fa-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(18, 30, 52, 0.94);
  color: #f0f6fc;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-chip[aria-pressed="true"] {
  background: #0e6f8c;
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-fa-corridor {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.32);
  background: rgba(14, 24, 42, 0.92);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-fa-corridor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-fa-strip-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font: 700 12px/1.2 system-ui, -apple-system, sans-serif;
  background: #064e3b;
  color: #d1fae5;
  border: 1px solid rgba(52, 211, 153, 0.55);
}
.aw-fa-strip-badge[data-strip-kind="window"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.65);
}
.aw-fa-corridor-layout {
  font: 600 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
}
.aw-fa-guard-text {
  font-size: 12px;
  color: #e2e8f0;
}
.aw-fa-guard-text[data-guard-state="steering"] {
  color: #fde68a;
  font-weight: 600;
}
.aw-fa-close {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 8px;
  min-height: 32px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
.aw-fa-strip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.28);
  background: rgba(16, 28, 48, 0.88);
}
.aw-fa-switch {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(20, 34, 58, 0.94);
  color: #f0f6fc;
  border-radius: 999px;
  min-width: 58px;
  min-height: 30px;
  padding: 4px 12px;
  font: 700 12px/1 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
.aw-fa-switch[aria-checked="true"] {
  background: rgba(14, 116, 144, 0.86);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-fa-telemetry {
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: rgba(12, 20, 36, 0.9);
  font: 500 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #e2e8f0;
  font-variant-numeric: tabular-nums;
}
.aw-fa-hint {
  margin: 10px 0 0;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-fa-status {
  margin: 10px 0 0;
  min-height: 18px;
  font-size: 12px;
  color: #bae6fd;
}
@media (prefers-reduced-motion: reduce) {
  .aw-fa-pill,
  .aw-fa-btn,
  .aw-fa-chip,
  .aw-fa-quick-off {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-fa-host,
  .aw-fa-dialog {
    forced-color-adjust: auto;
  }
  .aw-fa-pill,
  .aw-fa-pill[data-active="true"],
  .aw-fa-pill:hover,
  .aw-fa-quick-off,
  .aw-fa-quick-off:hover,
  .aw-fa-btn,
  .aw-fa-btn:hover,
  .aw-fa-chip,
  .aw-fa-chip:hover,
  .aw-fa-close,
  .aw-fa-switch {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-fa-dialog,
  .aw-fa-corridor,
  .aw-fa-strip-badge,
  .aw-fa-strip-badge[data-strip-kind],
  .aw-fa-strip-row,
  .aw-fa-telemetry,
  .aw-fa-kbd {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-fa-title,
  .aw-fa-sub,
  .aw-fa-section-label,
  .aw-fa-btn-desc,
  .aw-fa-corridor-layout,
  .aw-fa-guard-text,
  .aw-fa-guard-text[data-guard-state="steering"],
  .aw-fa-hint,
  .aw-fa-status {
    color: CanvasText;
  }
  .aw-fa-btn[aria-pressed="true"],
  .aw-fa-btn[aria-pressed="true"]:hover,
  .aw-fa-chip[aria-pressed="true"],
  .aw-fa-chip[aria-pressed="true"]:hover,
  .aw-fa-switch[aria-checked="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-fa-btn[aria-pressed="true"] .aw-fa-btn-desc {
    color: HighlightText;
  }
  .aw-fa-pill:focus-visible,
  .aw-fa-quick-off:focus-visible,
  .aw-fa-btn:focus-visible,
  .aw-fa-chip:focus-visible,
  .aw-fa-close:focus-visible,
  .aw-fa-switch:focus-visible {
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
  style.textContent = FLIGHT_AUTOPILOT_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  if (count <= 1) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, count - 1);
  }
}

function hasOtherOpenDialog(doc: Document | undefined, self: HTMLDialogElement | null): boolean {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const dialogs = doc.querySelectorAll('dialog[open]');
      for (let i = 0; i < dialogs.length; i++) {
        if (dialogs[i] !== self) return true;
      }
    } catch {
      // Ignore non-standard fake DOM querySelectorAll implementations.
    }
    try {
      const ariaModals = doc.querySelectorAll('[aria-modal="true"]:not([hidden])');
      for (let i = 0; i < ariaModals.length; i++) {
        if (ariaModals[i] !== self) return true;
      }
    } catch {
      // Ignore non-standard fake DOM querySelectorAll implementations.
    }
  } else if (typeof doc.querySelector === 'function') {
    try {
      const d = doc.querySelector('dialog[open]');
      if (d != null && d !== self) return true;
      const m = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (m != null && m !== self) return true;
    } catch {
      // Ignore synthetic selector failures.
    }
  }
  return false;
}

function isTargetInsideElement(target: EventTarget | null, el: Element | null): boolean {
  if (!target || !el || typeof el.contains !== 'function') return false;
  try {
    return el.contains(target as Node);
  } catch {
    return false;
  }
}

function ringSamplerKey(spec: RingSpec | undefined): string {
  if (!spec) return 'none';
  return `${spec.name}:${String(spec.seed)}:${spec.circumferenceM}:${spec.widthM}:${spec.ends ?? 'rim'}:${spec.bands ?? 1}:${spec.generator ?? 'ring-v1'}`;
}

function yieldMessage(reason: FlightAutopilotYieldReason): string {
  switch (reason) {
    case 'manual-key':
      return 'Autopilot disengaged — manual flight keys active.';
    case 'pointer-drag':
      return 'Autopilot disengaged — manual camera drag active.';
    case 'escape':
      return 'Autopilot disengaged via Escape.';
    case 'ring-change':
      return 'Autopilot disengaged for new world.';
    case 'stop':
      return 'Autopilot stopped.';
    default:
      return 'Autopilot off — manual control.';
  }
}

/** Attaches the `?flags=flight-autopilot` terrain-following cruise & O'Neill corridor UI controller. */
export function attachFlightAutopilot(
  app: App,
  opts: AttachFlightAutopilotOptions = {},
): FlightAutopilotController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => performance.now());
  const autoStartLoop = opts.autoStartLoop ?? true;

  let stopped = false;
  let open = false;
  let rafId: number | null = null;
  let lastTickMs: number | null = null;
  let activeSpec: RingSpec | undefined = app?.spec;

  let cachedSamplerKey = '';
  let cachedSampler: FlightAutopilotHeightSampler | null = opts.sampleHeightM ?? null;
  let samplerLoadingKey = '';

  let pointerDown = false;
  let pointerStartX = 0;
  let pointerStartY = 0;

  const isReducedMotion = (): boolean => {
    if (opts.reducedMotion !== undefined) return opts.reducedMotion;
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const readCurrentPose = (): FlightAutopilotPose => {
    try {
      const live = app.readLiveView?.();
      if (live?.pos) {
        return {
          pos: { ...live.pos },
          look: [live.look[0], live.look[1]],
        };
      }
      const cur = app.readCurrentView?.();
      if (cur?.pos) {
        return {
          pos: { ...cur.pos },
          look: [cur.look[0], cur.look[1]],
        };
      }
    } catch {
      // Fall back to session pose if app view snapshot is unavailable.
    }
    return {
      pos: { ...session.pos },
      look: [session.yawRad, session.pitchRad],
    };
  };

  const session = createFlightAutopilotSession(undefined, true);

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let pillLabelEl: HTMLSpanElement | null = null;
  let quickOffBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let corridorEl: HTMLDivElement | null = null;
  let stripBadgeEl: HTMLSpanElement | null = null;
  let corridorLayoutEl: HTMLSpanElement | null = null;
  let guardStatusEl: HTMLDivElement | null = null;
  let stripRowEl: HTMLDivElement | null = null;
  let stripSwitchBtn: HTMLButtonElement | null = null;
  let telemetryEl: HTMLDivElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  const modeButtons = new Map<FlightAutopilotPresetId, HTMLButtonElement>();
  const altitudeButtons = new Map<FlightAutopilotAltitudePresetId, HTMLButtonElement>();
  const headingButtons = new Map<FlightAutopilotHeadingSnapId, HTMLButtonElement>();
  let lastAnnouncedStripKey = '';

  const setStatus = (msg: string): void => {
    if (statusEl) statusEl.textContent = msg;
  };

  const ensureHeightSamplerLoaded = (spec: RingSpec | undefined): void => {
    if (!spec || opts.sampleHeightM) return;
    const key = ringSamplerKey(spec);
    if (cachedSampler && cachedSamplerKey === key) return;
    if (samplerLoadingKey === key) return;
    samplerLoadingKey = key;
    void import('@arcward/worldgen')
      .then((wg) => {
        if (stopped || ringSamplerKey(activeSpec) !== key) return;
        const ctx = wg.ringContext(spec);
        cachedSampler = (ts0, s, u) => wg.heightAt(ctx, ts0, s, u);
        cachedSamplerKey = key;
      })
      .catch(() => {
        if (samplerLoadingKey === key) samplerLoadingKey = '';
      });
  };

  const cancelLoop = (): void => {
    if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastTickMs = null;
  };

  const syncUi = (): void => {
    if (session.preset === 'off') {
      const livePose = readCurrentPose();
      session.pos = livePose.pos;
    }
    const t = buildAutopilotTelemetry(session, activeSpec);
    const meta = getFlightAutopilotPreset(t.preset);
    const isCylinder = activeSpec?.ends === 'caps';

    if (pillBtn) {
      pillBtn.dataset.active = t.active ? 'true' : 'false';
      pillBtn.setAttribute(
        'aria-label',
        `Flight Autopilot: ${meta.shortLabel} (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`,
      );
    }
    if (pillLabelEl) {
      pillLabelEl.textContent = t.active ? `Autopilot · ${meta.shortLabel}` : 'Autopilot · Off';
    }
    if (quickOffBtn) {
      quickOffBtn.hidden = !t.active;
    }
    for (const [id, btn] of modeButtons) {
      btn.setAttribute('aria-pressed', id === t.preset ? 'true' : 'false');
    }
    for (const [id, btn] of altitudeButtons) {
      const altMeta = getFlightAutopilotAltitudePreset(id);
      if (altMeta.cylinderOnly) {
        btn.hidden = !isCylinder;
        if (isCylinder) {
          const resolvedM = resolveAutopilotAltitudePresetM(id, activeSpec);
          btn.textContent = `${altMeta.label} (${resolvedM.toLocaleString('en-US')} m)`;
        }
      }
      btn.setAttribute('aria-pressed', id === t.altitudePresetId ? 'true' : 'false');
    }
    for (const [id, btn] of headingButtons) {
      btn.setAttribute('aria-pressed', id === t.headingSnapId ? 'true' : 'false');
    }
    if (corridorEl) {
      corridorEl.hidden = !t.corridor.supported;
    }
    if (stripBadgeEl && t.corridor.supported) {
      stripBadgeEl.dataset.stripKind = t.corridor.stripKind;
      stripBadgeEl.textContent = t.corridor.stripLabel;
    }
    if (corridorLayoutEl && t.corridor.supported) {
      corridorLayoutEl.textContent = `Option B · ${t.corridor.layoutLabel}`;
    }
    if (guardStatusEl && t.corridor.supported) {
      guardStatusEl.dataset.guardState = t.corridor.guardStatus;
      guardStatusEl.textContent = t.corridor.guardLabel;
    }
    if (t.corridor.supported) {
      const stripKey = `${t.corridor.stripKind}:${t.corridor.stripIndex}:${t.corridor.guardStatus}`;
      if (t.active && lastAnnouncedStripKey && lastAnnouncedStripKey !== stripKey) {
        setStatus(`O’Neill Corridor: ${t.corridor.stripLabel} — ${t.corridor.guardLabel}.`);
      }
      lastAnnouncedStripKey = stripKey;
    } else {
      lastAnnouncedStripKey = '';
    }
    if (stripRowEl) {
      stripRowEl.hidden = !t.supportsLandStrip;
    }
    if (stripSwitchBtn) {
      stripSwitchBtn.setAttribute('aria-checked', t.stayOnLandStrip ? 'true' : 'false');
      stripSwitchBtn.textContent = t.stayOnLandStrip ? 'On' : 'Off';
    }
    if (telemetryEl) {
      const guardsText = t.activeGuards.length > 0 ? ` · Guards: ${t.activeGuards.join(', ')}` : '';
      const targetText = t.active && t.altitudePresetId ? ` (Target ${t.targetAglM} m)` : '';
      const stripText = t.corridor.supported ? ` · ${t.corridor.stripLabel}` : '';
      telemetryEl.textContent = t.active
        ? `Mode: ${meta.shortLabel} · AGL ${t.aglM} m${targetText} · Alt ${t.altitudeM} m · ${t.speedMps} m/s · HDG ${String(t.headingDeg).padStart(3, '0')}°${stripText}${guardsText}`
        : `Standby · Alt ${t.altitudeM} m · Ready for terrain-following cruise${t.corridor.supported ? ` (${t.corridor.stripLabel} · ${t.corridor.layoutLabel})` : ''}`;
    }
  };

  const step = (dtS?: number): FlightAutopilotPose | null => {
    if (stopped || session.preset === 'off' || !activeSpec) return null;
    const pose = stepAutopilotSession(
      session,
      activeSpec,
      dtS ?? 1 / 60,
      cachedSampler,
      isReducedMotion(),
    );
    if (!pose) return null;
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: pose.pos,
      look: [pose.look[0], pose.look[1]],
    });
    syncUi();
    return pose;
  };

  const startLoop = (): void => {
    if (!autoStartLoop || stopped || session.preset === 'off') return;
    if (rafId !== null || !win || typeof win.requestAnimationFrame !== 'function') return;
    lastTickMs = nowMs();
    const tick = (): void => {
      rafId = null;
      if (stopped || session.preset === 'off') return;
      const now = nowMs();
      const dtS =
        lastTickMs !== null ? Math.max(0.004, Math.min(0.1, (now - lastTickMs) / 1000)) : 1 / 60;
      lastTickMs = now;
      step(dtS);
      if (!stopped && (session.preset as FlightAutopilotPresetId) !== 'off') {
        rafId = win.requestAnimationFrame(tick);
      }
    };
    rafId = win.requestAnimationFrame(tick);
  };

  const disengage = (reason: FlightAutopilotYieldReason = 'manual-mode'): void => {
    cancelLoop();
    const wasActive = session.preset !== 'off';
    if (activeSpec) {
      engageAutopilotPreset(session, 'off', activeSpec, readCurrentPose());
    } else {
      session.preset = 'off';
      session.speedMps = 0;
      session.orbitTarget = null;
    }
    if (wasActive || reason === 'manual-mode') {
      setStatus(yieldMessage(reason));
    }
    syncUi();
  };

  const setPreset = (preset: FlightAutopilotPresetId): void => {
    if (stopped) return;
    if (preset === 'off') {
      disengage('manual-mode');
      return;
    }
    activeSpec = app?.spec ?? activeSpec;
    if (!activeSpec) return;

    ensureHeightSamplerLoaded(activeSpec);
    const origin = readCurrentPose();
    engageAutopilotPreset(session, preset, activeSpec, origin);
    // Auto-switch to fly mode so terrain-following & orbit guidance runs unhindered.
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    const meta = getFlightAutopilotPreset(preset);
    setStatus(`Autopilot engaged: ${meta.label}. Move WASD, arrows, or drag to take over.`);
    syncUi();
    startLoop();
  };

  const setStayOnLandStrip = (next: boolean): void => {
    if (stopped) return;
    session.stayOnLandStrip = Boolean(next);
    setStatus(
      session.stayOnLandStrip
        ? 'O’Neill corridor guard: staying inside habitable land strips.'
        : 'O’Neill corridor guard: free flight across window strips enabled.',
    );
    syncUi();
  };

  const setAltitudePreset = (id: FlightAutopilotAltitudePresetId): number => {
    if (stopped) return 0;
    activeSpec = app?.spec ?? activeSpec;
    if (!activeSpec) return 0;
    if (session.preset === 'off') {
      ensureHeightSamplerLoaded(activeSpec);
      engageAutopilotPreset(session, 'scenic', activeSpec, readCurrentPose());
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    const targetM = applyAutopilotAltitudePreset(session, id, activeSpec);
    const meta = getFlightAutopilotAltitudePreset(id);
    setStatus(`Altitude preset set: ${meta.label} (target ${targetM.toLocaleString('en-US')} m).`);
    syncUi();
    startLoop();
    return targetM;
  };

  const snapHeading = (id: FlightAutopilotHeadingSnapId): void => {
    if (stopped) return;
    activeSpec = app?.spec ?? activeSpec;
    if (!activeSpec) return;
    const prevAltId = session.altitudePresetId;
    const prevAltOverride = session.targetAglOverrideM;
    if (session.preset === 'off' || session.preset === 'orbit') {
      ensureHeightSamplerLoaded(activeSpec);
      engageAutopilotPreset(session, 'scenic', activeSpec, readCurrentPose());
      session.altitudePresetId = prevAltId;
      session.targetAglOverrideM = prevAltOverride;
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    const snap = applyAutopilotHeadingSnap(session, id);
    setStatus(`Heading snapped: ${snap.label} (${String(snap.headingDeg).padStart(3, '0')}°).`);
    syncUi();
    startLoop();
  };

  const focusPillIfVisible = (): void => {
    if (!isCleanViewActive(doc)) {
      pillBtn?.focus?.();
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    if (open === next) return;
    open = next;
    pillBtn?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (dialogEl) {
      if (next) {
        syncUi();
        if (typeof dialogEl.showModal === 'function') {
          try {
            if (!dialogEl.open) dialogEl.showModal();
          } catch {
            dialogEl.setAttribute('open', '');
          }
        } else {
          dialogEl.setAttribute('open', '');
        }
      } else {
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
        focusPillIfVisible();
      }
    }
  };

  // Event handlers
  const onDialogClick = (e: MouseEvent): void => {
    if (!dialogEl || e.target !== dialogEl) return;
    if (typeof dialogEl.getBoundingClientRect === 'function') {
      const r = dialogEl.getBoundingClientRect();
      if (
        r.width > 0 &&
        r.height > 0 &&
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom
      ) {
        return;
      }
    }
    setOpen(false);
  };
  const onDialogCancel = (e: Event): void => {
    e.preventDefault();
    setOpen(false);
  };
  const onDialogClose = (): void => {
    if (stopped) return;
    open = false;
    pillBtn?.setAttribute('aria-expanded', 'false');
    focusPillIfVisible();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.key === 'Escape' || e.code === 'Escape') {
      if (open) {
        if (
          e.defaultPrevented ||
          e.repeat ||
          e.isComposing ||
          e.keyCode === 229 ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          isCleanViewActive(doc) ||
          hasOtherOpenDialog(doc, dialogEl) ||
          isEditableKeyTarget(e, doc)
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (session.preset !== 'off') {
        if (!shouldHandlePanelEscape(e, doc)) return;
        e.preventDefault();
        e.stopPropagation();
        disengage('escape');
        return;
      }
    }

    if (isEditableKeyTarget(e, doc)) return;

    if (shouldToggleFlightAutopilotKey(e)) {
      if (isCleanViewActive(doc)) return;
      if (!open && hasOpenModalDialog(doc)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(!open);
      return;
    }

    if (session.preset !== 'off' && isAutopilotManualOverrideKey(e)) {
      disengage('manual-key');
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (stopped || session.preset === 'off') return;
    if (isTargetInsideElement(e.target, hostEl) || isTargetInsideElement(e.target, dialogEl)) {
      return;
    }
    pointerDown = true;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (stopped || !pointerDown || session.preset === 'off') return;
    if (isPointerDragOverThreshold(e.clientX - pointerStartX, e.clientY - pointerStartY)) {
      pointerDown = false;
      disengage('pointer-drag');
    }
  };

  const clearPointerDrag = (): void => {
    pointerDown = false;
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    ensureStyles(doc);
    const host = doc.createElement('div');
    host.className = 'aw-fa-host';
    host.dataset.flag = 'flight-autopilot';

    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'aw-fa-pill';
    pill.dataset.active = 'false';
    pill.setAttribute('aria-haspopup', 'dialog');
    pill.setAttribute('aria-expanded', 'false');
    pill.setAttribute('aria-label', `Flight Autopilot: Off (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`);

    const pLbl = doc.createElement('span');
    pLbl.textContent = 'Autopilot · Off';
    const kbd = doc.createElement('span');
    kbd.className = 'aw-fa-kbd';
    kbd.textContent = FLIGHT_AUTOPILOT_HOTKEY_LABEL;
    pill.append(pLbl, kbd);
    pill.addEventListener('click', () => setOpen(!open));

    const quickOff = doc.createElement('button');
    quickOff.type = 'button';
    quickOff.className = 'aw-fa-quick-off';
    quickOff.textContent = 'Stop';
    quickOff.setAttribute('aria-label', 'Disengage Flight Autopilot');
    quickOff.hidden = true;
    quickOff.addEventListener('click', () => disengage('manual-mode'));

    host.append(pill, quickOff);

    const dialog = doc.createElement('dialog');
    dialog.className = 'aw-fa-dialog';
    dialog.setAttribute('aria-label', 'Flight Autopilot & O’Neill Corridor Guidance');

    const head = doc.createElement('div');
    head.className = 'aw-fa-head';
    const headLeft = doc.createElement('div');
    const title = doc.createElement('h2');
    title.className = 'aw-fa-title';
    title.textContent = 'Flight Autopilot';
    const sub = doc.createElement('p');
    sub.className = 'aw-fa-sub';
    sub.textContent = `Terrain-following cruise, orbit loiter & corridor safety (${FLIGHT_AUTOPILOT_HOTKEY_LABEL})`;
    headLeft.append(title, sub);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fa-close';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
    head.append(headLeft, closeBtn);

    const modesGrid = doc.createElement('div');
    modesGrid.className = 'aw-fa-modes';
    modesGrid.setAttribute('role', 'group');
    modesGrid.setAttribute('aria-label', 'Autopilot flight modes');

    for (const preset of FLIGHT_AUTOPILOT_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fa-btn';
      btn.dataset.preset = preset.id;
      btn.setAttribute('aria-pressed', preset.id === 'off' ? 'true' : 'false');

      const nameSpan = doc.createElement('span');
      nameSpan.textContent = preset.label;
      const descSpan = doc.createElement('span');
      descSpan.className = 'aw-fa-btn-desc';
      descSpan.textContent = preset.description;
      btn.append(nameSpan, descSpan);

      btn.addEventListener('click', () => setPreset(preset.id));
      modeButtons.set(preset.id, btn);
      modesGrid.appendChild(btn);
    }

    const altSection = doc.createElement('div');
    altSection.className = 'aw-fa-section';
    altSection.dataset.section = 'altitude-presets';
    const altLabel = doc.createElement('h3');
    altLabel.className = 'aw-fa-section-label';
    altLabel.textContent = '1-Click Altitude Presets';
    const altRow = doc.createElement('div');
    altRow.className = 'aw-fa-chip-row';
    altRow.setAttribute('role', 'group');
    altRow.setAttribute('aria-label', '1-Click Altitude Presets');
    for (const altPreset of FLIGHT_AUTOPILOT_ALTITUDE_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fa-chip';
      btn.dataset.altitudePreset = altPreset.id;
      btn.title = altPreset.description;
      btn.textContent = altPreset.label;
      btn.setAttribute('aria-pressed', 'false');
      if (altPreset.cylinderOnly) btn.hidden = true;
      btn.addEventListener('click', () => setAltitudePreset(altPreset.id));
      altitudeButtons.set(altPreset.id, btn);
      altRow.appendChild(btn);
    }
    altSection.append(altLabel, altRow);

    const headingSection = doc.createElement('div');
    headingSection.className = 'aw-fa-section';
    headingSection.dataset.section = 'heading-snaps';
    const headingLabel = doc.createElement('h3');
    headingLabel.className = 'aw-fa-section-label';
    headingLabel.textContent = 'Cardinal Heading Snaps';
    const headingRow = doc.createElement('div');
    headingRow.className = 'aw-fa-chip-row';
    headingRow.setAttribute('role', 'group');
    headingRow.setAttribute('aria-label', 'Cardinal Heading Snaps');
    for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fa-chip';
      btn.dataset.headingSnap = snap.id;
      btn.title = snap.description;
      btn.textContent = snap.label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => snapHeading(snap.id));
      headingButtons.set(snap.id, btn);
      headingRow.appendChild(btn);
    }
    headingSection.append(headingLabel, headingRow);

    const corridorBox = doc.createElement('div');
    corridorBox.className = 'aw-fa-corridor';
    corridorBox.dataset.faCorridor = 'readout';
    corridorBox.hidden = true;
    const corridorHead = doc.createElement('div');
    corridorHead.className = 'aw-fa-corridor-head';
    const stripBadge = doc.createElement('span');
    stripBadge.className = 'aw-fa-strip-badge';
    stripBadge.dataset.faStripBadge = 'true';
    stripBadge.dataset.stripKind = 'land';
    stripBadge.textContent = 'Land Strip 1/3';
    const corridorLayout = doc.createElement('span');
    corridorLayout.className = 'aw-fa-corridor-layout';
    corridorLayout.dataset.faCorridorLayout = 'true';
    corridorLayout.textContent = 'Option B · 3L+3W';
    corridorHead.append(stripBadge, corridorLayout);
    const guardStatus = doc.createElement('div');
    guardStatus.className = 'aw-fa-guard-text';
    guardStatus.dataset.faGuardStatus = 'true';
    guardStatus.dataset.guardState = 'armed';
    guardStatus.textContent = 'Corridor guard armed';
    corridorBox.append(corridorHead, guardStatus);

    const stripRow = doc.createElement('div');
    stripRow.className = 'aw-fa-strip-row';
    const stripMeta = doc.createElement('div');
    const stripTitle = doc.createElement('div');
    stripTitle.textContent = 'Stay on Land Strip';
    stripTitle.style.fontWeight = '600';
    stripTitle.style.fontSize = '13px';
    const stripDesc = doc.createElement('div');
    stripDesc.className = 'aw-fa-btn-desc';
    stripDesc.textContent =
      'Keeps O’Neill Option B flights inside habitable land strips away from glass window bands';
    stripMeta.append(stripTitle, stripDesc);

    const stripSwitch = doc.createElement('button');
    stripSwitch.type = 'button';
    stripSwitch.className = 'aw-fa-switch';
    stripSwitch.setAttribute('role', 'switch');
    stripSwitch.setAttribute('aria-label', 'Stay on Land Strip');
    stripSwitch.setAttribute('aria-checked', 'true');
    stripSwitch.textContent = 'On';
    stripSwitch.addEventListener('click', () => setStayOnLandStrip(!session.stayOnLandStrip));
    stripRow.append(stripMeta, stripSwitch);

    const telemetryBox = doc.createElement('div');
    telemetryBox.className = 'aw-fa-telemetry';
    telemetryBox.textContent = 'Standby';

    const hint = doc.createElement('p');
    hint.className = 'aw-fa-hint';
    hint.textContent =
      'Engaging switches to Fly mode automatically. Press WASD, arrows, Escape, or drag the view at any moment for instant manual control.';

    const status = doc.createElement('p');
    status.className = 'aw-fa-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Autopilot ready.';

    dialog.append(
      head,
      modesGrid,
      altSection,
      headingSection,
      corridorBox,
      stripRow,
      telemetryBox,
      hint,
      status,
    );
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);

    doc.body.append(host, dialog);
    hostEl = host;
    pillBtn = pill;
    pillLabelEl = pLbl;
    quickOffBtn = quickOff;
    dialogEl = dialog;
    corridorEl = corridorBox;
    stripBadgeEl = stripBadge;
    corridorLayoutEl = corridorLayout;
    guardStatusEl = guardStatus;
    stripRowEl = stripRow;
    stripSwitchBtn = stripSwitch;
    telemetryEl = telemetryBox;
    statusEl = status;
  }

  win?.addEventListener?.('keydown', onKeyDown, true);
  win?.addEventListener?.('pointerdown', onPointerDown, true);
  win?.addEventListener?.('pointermove', onPointerMove, true);
  win?.addEventListener?.('pointerup', clearPointerDrag, true);
  win?.addEventListener?.('pointercancel', clearPointerDrag, true);

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = update.spec;
    if (!opts.sampleHeightM) {
      cachedSampler = null;
      cachedSamplerKey = '';
      samplerLoadingKey = '';
    }
    if (session.preset !== 'off') {
      disengage('ring-change');
    } else {
      syncUi();
    }
  });

  syncUi();

  return {
    get open() {
      return open;
    },
    get active() {
      return session.preset !== 'off';
    },
    get preset() {
      return session.preset;
    },
    get altitudePreset() {
      return session.altitudePresetId;
    },
    get headingSnap() {
      return session.headingSnapId;
    },
    get stayOnLandStrip() {
      return session.stayOnLandStrip;
    },
    setOpen,
    setPreset,
    setAltitudePreset,
    snapHeading,
    setStayOnLandStrip,
    disengage,
    step,
    telemetry: () => buildAutopilotTelemetry(session, activeSpec),
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      cancelLoop();
      clearPointerDrag();
      session.preset = 'off';
      session.speedMps = 0;
      session.orbitTarget = null;
      win?.removeEventListener?.('keydown', onKeyDown, true);
      win?.removeEventListener?.('pointerdown', onPointerDown, true);
      win?.removeEventListener?.('pointermove', onPointerMove, true);
      win?.removeEventListener?.('pointerup', clearPointerDrag, true);
      win?.removeEventListener?.('pointercancel', clearPointerDrag, true);
      unsubRing?.();
      if (dialogEl) {
        dialogEl.removeEventListener('click', onDialogClick);
        dialogEl.removeEventListener('cancel', onDialogCancel);
        dialogEl.removeEventListener('close', onDialogClose);
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        }
        dialogEl.remove();
        dialogEl = null;
      }
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      modeButtons.clear();
      altitudeButtons.clear();
      headingButtons.clear();
      if (doc) releaseStyles(doc);
    },
  };
}
