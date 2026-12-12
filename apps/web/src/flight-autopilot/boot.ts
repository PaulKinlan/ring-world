// Lazy-loaded `?flags=flight-autopilot` Terrain-Following Cruise & O'Neill Corridor Autopilot UI (#331, #2219).
// Guaranteed 0-overlap left-rail dock (`left: 14px; top: 374px;`), native `<dialog>` control panel,
// powered by `@arcward/sim`'s `stepFlightAutopilot`, instant manual yield on WASD/arrows/pointer-drag/
// Escape/onRingChange/stop, collision-free `Alt+Shift+=`, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-clean CSS, ref-counted `<style>`, and idempotent `stop()`.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';
import {
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotCircuitShareUrl,
  buildAutopilotTelemetry,
  clampContourAglM,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS,
  FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_PRESETS,
  type FlightAutopilotAltitudePresetId,
  type FlightAutopilotCraftEnvelopeSnapshot,
  type FlightAutopilotHeadingSnapId,
  type FlightAutopilotPose,
  type FlightAutopilotPresetId,
  type FlightAutopilotTelemetry,
  type FlightAutopilotYieldReason,
  formatCraftRegimeLabel,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotPreset,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  sanitizeCraftEnvelopeSnapshot,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
} from './model.ts';

const STYLE_ID = 'aw-flight-autopilot-styles';
const styleRefCounts = new WeakMap<Document, number>();
const NO_ACTIVE_DOC = {} as Document;

/** Returns true when any Clean View class (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`) is active. */
export function isFlightAutopilotCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore minimal test Document mocks.
  }
  return isCleanViewActive(doc);
}

export interface FlightAutopilotController {
  readonly open: boolean;
  readonly active: boolean;
  readonly preset: FlightAutopilotPresetId;
  readonly altitudePreset: FlightAutopilotAltitudePresetId | null;
  readonly headingSnap: FlightAutopilotHeadingSnapId | null;
  readonly stayOnLandStrip: boolean;
  readonly contourFollow: boolean;
  readonly contourTargetAglM: number;
  readonly circuitLoop: boolean;
  readonly craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
  setOpen(next: boolean): void;
  setPreset(preset: FlightAutopilotPresetId): void;
  setAltitudePreset(id: FlightAutopilotAltitudePresetId): number;
  snapHeading(id: FlightAutopilotHeadingSnapId): void;
  setStayOnLandStrip(next: boolean): void;
  setContourFollow(next: boolean): void;
  setContourTargetAgl(aglM: number): number;
  startScenicCircuit(): void;
  startOrbitalClimb(): void;
  setCircuitLoop(next: boolean): void;
  getCircuitShareUrl(): string | null;
  copyCircuitLink(): Promise<boolean>;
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
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly baseHref?: string;
  readonly pathname?: string;
  readonly mountTrigger?: boolean;
}

export const FLIGHT_AUTOPILOT_CSS = `
.aw-fa-host {
  position: fixed;
  left: 14px;
  top: 374px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
@media (max-height: 560px), (max-width: 600px) {
  .aw-fa-host {
    top: clamp(110px, 38dvh, 374px);
    max-width: calc(100vw - 28px);
    flex-wrap: wrap;
  }
}
html.aw-clean .aw-fa-host,
body.aw-clean .aw-fa-host,
.aw-clean .aw-fa-host,
body:has(.aw-ui.aw-clean) .aw-fa-host,
.aw-ui.aw-clean .aw-fa-host,
html.aw-clean dialog.aw-fa-dialog,
body.aw-clean dialog.aw-fa-dialog,
.aw-clean dialog.aw-fa-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-fa-dialog,
.aw-ui.aw-clean dialog.aw-fa-dialog {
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
.aw-fa-envelope[hidden],
.aw-fa-chip[hidden] {
  display: none;
}
.aw-fa-dialog {
  box-sizing: border-box;
  width: min(500px, calc(100vw - 24px));
  max-width: calc(100vw - 20px);
  max-height: min(640px, calc(100dvh - 48px));
  margin: auto;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  overflow-y: auto;
  overscroll-behavior: contain;
}
@media (max-width: 600px) {
  .aw-fa-dialog {
    width: min(500px, calc(100vw - 20px));
    padding: 12px;
    max-height: calc(100dvh - 80px);
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-fa-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-fa-dialog {
  max-height: min(640px, calc(100dvh - 196px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-fa-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-fa-dialog {
  max-height: min(640px, calc(100dvh - 248px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-fa-dialog {
  max-height: min(640px, calc(100dvh - 300px));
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
.aw-fa-copy-btn {
  background: #075985;
  border-color: rgba(126, 231, 255, 0.65);
  color: #f8fafc;
}
.aw-fa-copy-btn:hover {
  background: #0369a1;
  border-color: #7ee7ff;
}
.aw-fa-card {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.3);
  background: rgba(14, 24, 42, 0.92);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-fa-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-fa-contour-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font: 700 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: #064e3b;
  color: #d1fae5;
  border: 1px solid rgba(52, 211, 153, 0.55);
  font-variant-numeric: tabular-nums;
}
.aw-fa-contour-badge[data-enabled="false"] {
  background: rgba(30, 41, 59, 0.95);
  color: #cbd5e1;
  border-color: rgba(148, 163, 184, 0.45);
}
.aw-fa-circuit-readout {
  font: 600 12px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #e2e8f0;
  font-variant-numeric: tabular-nums;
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
.aw-fa-envelope {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.34);
  background: rgba(14, 24, 44, 0.94);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-fa-envelope-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-fa-envelope-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font: 700 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: #0c4a6e;
  color: #e0f2fe;
  border: 1px solid rgba(125, 211, 252, 0.55);
  font-variant-numeric: tabular-nums;
}
.aw-fa-envelope-badge[data-state="handoff"] {
  background: #065f46;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.72);
}
.aw-fa-envelope-badge[data-state="warn"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.72);
}
.aw-fa-envelope-meta {
  font: 600 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
}
.aw-fa-envelope-detail {
  font-size: 12px;
  color: #e2e8f0;
  font-variant-numeric: tabular-nums;
}
.aw-fa-envelope-detail[data-warn="true"] {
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
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .aw-fa-chip,
  .aw-fa-close,
  .aw-fa-switch {
    min-height: 36px;
  }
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
  .aw-fa-dialog,
  .aw-fa-card,
  .aw-fa-contour-badge,
  .aw-fa-contour-badge[data-enabled="true"],
  .aw-fa-contour-badge[data-enabled="false"],
  .aw-fa-corridor,
  .aw-fa-strip-badge,
  .aw-fa-strip-badge[data-strip-kind="window"],
  .aw-fa-envelope,
  .aw-fa-envelope-badge,
  .aw-fa-envelope-badge[data-state="handoff"],
  .aw-fa-envelope-badge[data-state="warn"],
  .aw-fa-strip-row,
  .aw-fa-telemetry {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-fa-title,
  .aw-fa-sub,
  .aw-fa-section-label,
  .aw-fa-circuit-readout,
  .aw-fa-corridor-layout,
  .aw-fa-guard-text,
  .aw-fa-guard-text[data-guard-state="steering"],
  .aw-fa-envelope-meta,
  .aw-fa-envelope-detail,
  .aw-fa-envelope-detail[data-warn="true"],
  .aw-fa-hint,
  .aw-fa-status {
    color: CanvasText;
  }
  .aw-fa-kbd {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fa-pill,
  .aw-fa-pill:hover:not(:disabled),
  .aw-fa-pill[data-active="true"],
  .aw-fa-quick-off,
  .aw-fa-quick-off:hover:not(:disabled),
  .aw-fa-btn,
  .aw-fa-btn:hover:not(:disabled),
  .aw-fa-chip,
  .aw-fa-chip:hover:not(:disabled),
  .aw-fa-copy-btn,
  .aw-fa-copy-btn:hover:not(:disabled),
  .aw-fa-close,
  .aw-fa-close:hover:not(:disabled),
  .aw-fa-switch,
  .aw-fa-switch:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-fa-btn-desc {
    color: ButtonText;
  }
  .aw-fa-btn[aria-pressed="true"],
  .aw-fa-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-fa-chip[aria-pressed="true"],
  .aw-fa-chip[aria-pressed="true"]:hover:not(:disabled),
  .aw-fa-switch[aria-checked="true"],
  .aw-fa-switch[aria-checked="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-fa-btn-desc,
  .aw-fa-kbd {
    color: inherit;
  }
  .aw-fa-btn[aria-pressed="true"] .aw-fa-btn-desc {
    color: HighlightText;
  }
  .aw-fa-chip:disabled,
  .aw-fa-btn:disabled,
  .aw-fa-copy-btn:disabled,
  .aw-fa-switch:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-fa-pill:focus-visible,
  .aw-fa-btn:focus-visible,
  .aw-fa-chip:focus-visible,
  .aw-fa-copy-btn:focus-visible,
  .aw-fa-quick-off:focus-visible,
  .aw-fa-switch:focus-visible,
  .aw-fa-close:focus-visible {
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
  if (count <= 0) return;
  if (count === 1) {
    styleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(STYLE_ID)?.remove();
    }
  } else {
    styleRefCounts.set(doc, count - 1);
  }
}

function hasOtherOpenDialog(doc: Document | undefined, self: HTMLDialogElement | null): boolean {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        const el = modals[i];
        if (
          el !== self &&
          !(self && el && typeof self.contains === 'function' && self.contains(el))
        ) {
          return true;
        }
      }
      return false;
    } catch {
      // Fall through to querySelector for minimal fake DOM implementations.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const dlg = doc.querySelector('dialog[open]');
      if (dlg != null && dlg !== self) return true;
    } catch {
      // Ignore non-standard fake DOM querySelector errors.
    }
    try {
      const aria = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (
        aria != null &&
        aria !== self &&
        !(self && typeof self.contains === 'function' && self.contains(aria))
      ) {
        return true;
      }
    } catch {
      // Ignore non-standard fake DOM querySelector errors.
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
  const mountTrigger = opts.mountTrigger !== false;

  let stopped = false;
  let open = false;
  let rafId: number | null = null;
  let lastTickMs: number | null = null;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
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
  let envelopeEl: HTMLDivElement | null = null;
  let envelopeBadgeEl: HTMLSpanElement | null = null;
  let envelopeMetaEl: HTMLSpanElement | null = null;
  let envelopeDetailEl: HTMLDivElement | null = null;
  let stripRowEl: HTMLDivElement | null = null;
  let stripSwitchBtn: HTMLButtonElement | null = null;
  let contourSwitchBtn: HTMLButtonElement | null = null;
  let contourBadgeEl: HTMLSpanElement | null = null;
  let circuitStartBtn: HTMLButtonElement | null = null;
  let circuitLoopSwitchBtn: HTMLButtonElement | null = null;
  let circuitReadoutEl: HTMLDivElement | null = null;
  let circuitCopyBtn: HTMLButtonElement | null = null;
  let telemetryEl: HTMLDivElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  const modeButtons = new Map<FlightAutopilotPresetId, HTMLButtonElement>();
  const altitudeButtons = new Map<FlightAutopilotAltitudePresetId, HTMLButtonElement>();
  const contourAglButtons = new Map<number, HTMLButtonElement>();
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
    void import('../shared/worldgen-height-shim.ts')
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
      const shortcutLabel = localizeShortcutLabel(
        FLIGHT_AUTOPILOT_HOTKEY_LABEL,
        doc?.defaultView?.navigator,
      );
      pillBtn.dataset.active = t.active ? 'true' : 'false';
      pillBtn.setAttribute('aria-label', `Flight Autopilot: ${meta.shortLabel} (${shortcutLabel})`);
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
    if (contourSwitchBtn) {
      contourSwitchBtn.setAttribute('aria-checked', t.contourFollow ? 'true' : 'false');
      contourSwitchBtn.textContent = t.contourFollow ? 'On' : 'Off';
    }
    if (contourBadgeEl) {
      contourBadgeEl.dataset.enabled = t.contourFollow ? 'true' : 'false';
      contourBadgeEl.textContent = t.contourBadgeLabel;
    }
    for (const [aglOption, btn] of contourAglButtons) {
      const clampedOpt = clampContourAglM(aglOption, activeSpec);
      btn.setAttribute(
        'aria-pressed',
        t.contourFollow && t.contourTargetAglM === clampedOpt ? 'true' : 'false',
      );
    }
    if (circuitStartBtn) {
      circuitStartBtn.setAttribute('aria-pressed', t.circuit.active ? 'true' : 'false');
      circuitStartBtn.textContent = t.circuit.active
        ? 'Restart 4-Stop Circuit'
        : '4-Stop Scenic Circuit';
    }
    if (circuitLoopSwitchBtn) {
      circuitLoopSwitchBtn.setAttribute('aria-checked', t.circuit.loop ? 'true' : 'false');
      circuitLoopSwitchBtn.textContent = t.circuit.loop ? 'Loop On' : 'Loop Off';
    }
    if (circuitReadoutEl) {
      circuitReadoutEl.textContent = t.circuit.active
        ? `${t.circuit.readoutLabel} · ${t.circuit.stopLabel} (${t.circuit.distanceToStopM} m)`
        : t.circuit.readoutLabel;
    }
    if (circuitCopyBtn) {
      circuitCopyBtn.disabled = !activeSpec;
    }
    const env = t.craftEnvelope;
    const showEnvelope = t.orbital.active || env !== null;
    if (envelopeEl) {
      envelopeEl.hidden = !showEnvelope;
    }
    if (showEnvelope) {
      const warnActive = Boolean(
        env?.overOptionBWindow || env?.ceilingExceeded || t.orbital.phase === 'cylinder-ceiling',
      );
      const handoffActive = Boolean(t.orbital.handoffReady || env?.orbitalHandoffReady);
      if (envelopeBadgeEl) {
        envelopeBadgeEl.dataset.state = warnActive ? 'warn' : handoffActive ? 'handoff' : 'active';
        envelopeBadgeEl.textContent = env
          ? formatCraftRegimeLabel(env.regime)
          : t.orbital.handoffReady
            ? 'Orbital Handoff'
            : t.orbital.phase === 'cylinder-ceiling'
              ? 'Ceiling 0.85 R'
              : t.orbital.phase === 'rcs-transition'
                ? 'RCS Transition'
                : 'Aero Ascent';
      }
      if (envelopeMetaEl) {
        if (env) {
          const aeroPct = Math.round(env.aeroAuthority * 100);
          const rcsPct = Math.round(env.rcsAuthority * 100);
          envelopeMetaEl.textContent = `Aero ${aeroPct}% · RCS ${rcsPct}% · ${env.localGravityG.toFixed(2)} g`;
        } else {
          envelopeMetaEl.textContent = `${Math.round(t.orbital.progress01 * 100)}% of target`;
        }
      }
      if (envelopeDetailEl) {
        envelopeDetailEl.dataset.warn = warnActive ? 'true' : 'false';
        if (env?.landingWarning) {
          envelopeDetailEl.textContent = env.landingWarning;
        } else if (t.orbital.active) {
          envelopeDetailEl.textContent = t.orbital.statusLabel;
        } else if (env?.orbitalHandoffReady) {
          envelopeDetailEl.textContent =
            'M6 Orbital Handoff ready — clear atmospheric rim for System Space.';
        } else if (env) {
          envelopeDetailEl.textContent = `Craft envelope active · Alt ${Math.round(env.altitudeM).toLocaleString('en-US')} m`;
        }
      }
    }
    if (telemetryEl) {
      const guardsText = t.activeGuards.length > 0 ? ` · Guards: ${t.activeGuards.join(', ')}` : '';
      const targetText = t.active && t.altitudePresetId ? ` (Target ${t.targetAglM} m)` : '';
      const stripText = t.corridor.supported ? ` · ${t.corridor.stripLabel}` : '';
      const circuitText = t.circuit.active ? ` · ${t.circuit.readoutLabel}` : '';
      const orbitalText = t.orbital.active ? ` · ${t.orbital.statusLabel}` : '';
      telemetryEl.textContent = t.active
        ? `Mode: ${meta.shortLabel} · AGL ${t.aglM} m${targetText} · Alt ${t.altitudeM} m · ${t.speedMps} m/s · HDG ${String(t.headingDeg).padStart(3, '0')}°${circuitText}${orbitalText}${stripText}${guardsText}`
        : `Standby · Alt ${t.altitudeM} m · ${t.contourBadgeLabel}${t.corridor.supported ? ` (${t.corridor.stripLabel} · ${t.corridor.layoutLabel})` : ''}`;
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
    engageAutopilotPreset(session, preset, activeSpec, origin, cachedSampler);
    // Auto-switch to fly mode so terrain-following, circuit & orbit guidance runs unhindered.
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

  const setContourFollow = (next: boolean): void => {
    if (stopped) return;
    session.contourFollow = Boolean(next);
    const clampedAgl = clampContourAglM(session.contourTargetAglM, activeSpec);
    session.contourTargetAglM = clampedAgl;
    setStatus(
      session.contourFollow
        ? `Terrain-contour AGL following enabled (target +${clampedAgl} m AGL).`
        : 'Terrain-contour AGL following disabled (fixed altitude hold).',
    );
    syncUi();
  };

  const setContourTargetAgl = (aglM: number): number => {
    if (stopped) return 0;
    activeSpec = app?.spec ?? activeSpec;
    const clampedAgl = clampContourAglM(aglM, activeSpec);
    session.contourFollow = true;
    session.contourTargetAglM = clampedAgl;
    session.contourAglExplicit = true;
    session.altitudePresetId = null;
    session.targetAglOverrideM = null;
    if (session.preset === 'circuit' && session.circuitPlan && activeSpec) {
      session.circuitPlan = {
        ...session.circuitPlan,
        waypoints: session.circuitPlan.waypoints.map((wp) => ({
          ...wp,
          targetAglM: clampedAgl,
        })),
      };
    }
    setStatus(`Contour AGL target set: +${clampedAgl} m AGL.`);
    syncUi();
    return clampedAgl;
  };

  const startScenicCircuit = (): void => {
    setPreset('circuit');
  };

  const startOrbitalClimb = (): void => {
    setPreset('orbital-climb');
  };

  const setCircuitLoop = (next: boolean): void => {
    if (stopped) return;
    session.circuitLoop = Boolean(next);
    setStatus(
      session.circuitLoop
        ? 'Scenic circuit looping enabled (continuous 4-stop laps).'
        : 'Scenic circuit single-pass mode (orbits Stop 4 on completion).',
    );
    syncUi();
  };

  const getCircuitShareUrl = (): string | null => {
    if (!activeSpec) return null;
    const t = buildAutopilotTelemetry(session, activeSpec);
    const stopPos =
      session.circuitPlan?.waypoints[t.circuit.stopIndex]?.pos ?? readCurrentPose().pos;
    return buildAutopilotCircuitShareUrl(activeSpec, stopPos, {
      baseHref:
        opts.baseHref ??
        (typeof win?.location?.href === 'string' && /^https?:\/\//i.test(win.location.href)
          ? win.location.href
          : undefined),
      pathname:
        opts.pathname ??
        (typeof win?.location?.pathname === 'string' &&
        win.location.pathname.startsWith('/') &&
        !win.location.pathname.startsWith('//')
          ? win.location.pathname
          : undefined),
      loop: session.circuitLoop,
      contourFollow: session.contourFollow,
      contourTargetAglM: clampContourAglM(session.contourTargetAglM, activeSpec),
      stopNumber: t.circuit.stopNumber,
    });
  };

  const writeClipboardText = async (text: string): Promise<boolean> => {
    if (typeof opts.copyText === 'function') {
      try {
        await opts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback below.
      }
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      try {
        ta.select();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  };

  const copyCircuitLink = async (): Promise<boolean> => {
    if (stopped) return false;
    const url = getCircuitShareUrl();
    if (!url) return false;
    const ok = await writeClipboardText(url);
    if (stopped) return false;
    setStatus(
      ok
        ? 'Copied shareable 4-Stop Scenic Circuit link to clipboard.'
        : 'Could not copy Scenic Circuit link.',
    );
    if (circuitCopyBtn) {
      circuitCopyBtn.textContent = ok ? 'Copied' : 'Copy Failed';
      if (copyResetTimer !== null) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && circuitCopyBtn) circuitCopyBtn.textContent = 'Copy Circuit Link';
      }, 1800);
    }
    return ok;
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
        open = false;
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
        if (!isFlightAutopilotCleanViewActive(doc)) pillBtn?.focus?.();
      }
    }
  };

  // Event handlers
  const onDialogClick = (e: MouseEvent): void => {
    if (e.target !== dialogEl || !dialogEl) return;
    if (
      typeof dialogEl.getBoundingClientRect === 'function' &&
      typeof e.clientX === 'number' &&
      typeof e.clientY === 'number' &&
      (e.clientX !== 0 || e.clientY !== 0)
    ) {
      const rect = dialogEl.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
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
    if (stopped || !open) return;
    open = false;
    pillBtn?.setAttribute('aria-expanded', 'false');
    if (!isFlightAutopilotCleanViewActive(doc)) pillBtn?.focus?.();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (e.key === 'Escape' || e.code === 'Escape') {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableKeyTarget(e, NO_ACTIVE_DOC)) return;
      if (doc?.activeElement && isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)) return;
      if (isFlightAutopilotCleanViewActive(doc) || hasOtherOpenDialog(doc, dialogEl)) return;
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (session.preset !== 'off') {
        e.preventDefault();
        e.stopPropagation();
        disengage('escape');
        return;
      }
      return;
    }

    if (isEditableKeyTarget(e, NO_ACTIVE_DOC)) return;
    if (doc?.activeElement && isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)) return;
    if (shouldToggleFlightAutopilotKey(e)) {
      if (isFlightAutopilotCleanViewActive(doc)) return;
      if (!open && hasOtherOpenDialog(doc, dialogEl)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(!open);
      return;
    }

    if (session.preset !== 'off' && isAutopilotManualOverrideKey(e)) {
      disengage('manual-key');
    }
  };

  let touchActive = false;
  let touchStartX = 0;
  let touchStartY = 0;

  const onTouchStart = (e: TouchEvent): void => {
    if (stopped || session.preset === 'off') return;
    if (isTargetInsideElement(e.target, hostEl) || isTargetInsideElement(e.target, dialogEl)) {
      return;
    }
    const t = e.touches?.[0];
    if (!t) return;
    touchActive = true;
    touchStartX = t.clientX;
    touchStartY = t.clientY;
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (stopped || !touchActive || session.preset === 'off') return;
    const t = e.touches?.[0];
    if (!t) return;
    if (isPointerDragOverThreshold(t.clientX - touchStartX, t.clientY - touchStartY)) {
      touchActive = false;
      disengage('pointer-drag');
    }
  };

  const clearTouchDrag = (): void => {
    touchActive = false;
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

  const seenEnvelopeEvents = new WeakSet<Event>();
  const onCraftEnvelopeEvent = (ev: Event): void => {
    if (stopped || seenEnvelopeEvents.has(ev)) return;
    seenEnvelopeEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    const snap = sanitizeCraftEnvelopeSnapshot(detail);
    if (!snap) return;
    session.craftEnvelope = snap;
    syncUi();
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
    const shortcutLabel = localizeShortcutLabel(
      FLIGHT_AUTOPILOT_HOTKEY_LABEL,
      doc.defaultView?.navigator,
    );
    pill.setAttribute('aria-keyshortcuts', FLIGHT_AUTOPILOT_HOTKEY_LABEL);
    pill.setAttribute('aria-label', `Flight Autopilot: Off (${shortcutLabel})`);

    const pLbl = doc.createElement('span');
    pLbl.textContent = 'Autopilot · Off';
    const kbd = doc.createElement('span');
    kbd.className = 'aw-fa-kbd';
    kbd.textContent = shortcutLabel;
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
    sub.textContent = `Terrain-following cruise, orbit loiter & corridor safety (${shortcutLabel})`;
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

    const contourCard = doc.createElement('div');
    contourCard.className = 'aw-fa-card';
    contourCard.dataset.section = 'contour-follow';
    const contourHead = doc.createElement('div');
    contourHead.className = 'aw-fa-card-head';
    const contourTitleWrap = doc.createElement('div');
    const contourLabel = doc.createElement('h3');
    contourLabel.className = 'aw-fa-section-label';
    contourLabel.style.marginBottom = '4px';
    contourLabel.textContent = 'Terrain-Contour AGL Following';
    const contourBadge = doc.createElement('span');
    contourBadge.className = 'aw-fa-contour-badge';
    contourBadge.dataset.faContour = 'true';
    contourBadge.dataset.enabled = 'true';
    contourBadge.textContent = 'Contour · +140 m AGL';
    contourTitleWrap.append(contourLabel, contourBadge);

    const contourSwitch = doc.createElement('button');
    contourSwitch.type = 'button';
    contourSwitch.className = 'aw-fa-switch';
    contourSwitch.dataset.faContourToggle = 'true';
    contourSwitch.setAttribute('role', 'switch');
    contourSwitch.setAttribute('aria-label', 'Terrain-Contour AGL Following');
    contourSwitch.setAttribute('aria-checked', 'true');
    contourSwitch.textContent = 'On';
    contourSwitch.addEventListener('click', () => setContourFollow(!session.contourFollow));
    contourHead.append(contourTitleWrap, contourSwitch);

    const contourRow = doc.createElement('div');
    contourRow.className = 'aw-fa-chip-row';
    contourRow.setAttribute('role', 'group');
    contourRow.setAttribute('aria-label', 'Target Contour AGL (80–500 m)');
    for (const aglOption of FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fa-chip';
      btn.dataset.contourAgl = String(aglOption);
      btn.textContent = `+${aglOption} m`;
      btn.setAttribute('aria-pressed', aglOption === session.contourTargetAglM ? 'true' : 'false');
      btn.addEventListener('click', () => setContourTargetAgl(aglOption));
      contourAglButtons.set(aglOption, btn);
      contourRow.appendChild(btn);
    }
    contourCard.append(contourHead, contourRow);

    const circuitCard = doc.createElement('div');
    circuitCard.className = 'aw-fa-card';
    circuitCard.dataset.section = 'scenic-circuit';
    const circuitHead = doc.createElement('div');
    circuitHead.className = 'aw-fa-card-head';
    const circuitLabel = doc.createElement('h3');
    circuitLabel.className = 'aw-fa-section-label';
    circuitLabel.style.marginBottom = '0';
    circuitLabel.textContent = '4-Stop Scenic Circuit';
    const circuitLoopBtn = doc.createElement('button');
    circuitLoopBtn.type = 'button';
    circuitLoopBtn.className = 'aw-fa-switch';
    circuitLoopBtn.dataset.faCircuitLoop = 'true';
    circuitLoopBtn.setAttribute('role', 'switch');
    circuitLoopBtn.setAttribute('aria-label', 'Loop 4-Stop Scenic Circuit');
    circuitLoopBtn.setAttribute('aria-checked', 'true');
    circuitLoopBtn.textContent = 'Loop On';
    circuitLoopBtn.addEventListener('click', () => setCircuitLoop(!session.circuitLoop));
    circuitHead.append(circuitLabel, circuitLoopBtn);

    const circuitReadout = doc.createElement('div');
    circuitReadout.className = 'aw-fa-circuit-readout';
    circuitReadout.dataset.faCircuitReadout = 'true';
    circuitReadout.textContent = 'Standby · 4-Stop Scenic Circuit';

    const circuitActions = doc.createElement('div');
    circuitActions.className = 'aw-fa-chip-row';
    const startCircuitBtn = doc.createElement('button');
    startCircuitBtn.type = 'button';
    startCircuitBtn.className = 'aw-fa-chip';
    startCircuitBtn.dataset.faAction = 'start-circuit';
    startCircuitBtn.setAttribute('aria-pressed', 'false');
    startCircuitBtn.textContent = '4-Stop Scenic Circuit';
    startCircuitBtn.addEventListener('click', () => startScenicCircuit());

    const copyCircuitBtn = doc.createElement('button');
    copyCircuitBtn.type = 'button';
    copyCircuitBtn.className = 'aw-fa-chip aw-fa-copy-btn';
    copyCircuitBtn.dataset.faAction = 'copy-circuit-link';
    copyCircuitBtn.textContent = 'Copy Circuit Link';
    copyCircuitBtn.addEventListener('click', () => {
      void copyCircuitLink();
    });
    circuitActions.append(startCircuitBtn, copyCircuitBtn);
    circuitCard.append(circuitHead, circuitReadout, circuitActions);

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

    const envelopeBox = doc.createElement('div');
    envelopeBox.className = 'aw-fa-envelope';
    envelopeBox.dataset.faEnvelope = 'readout';
    envelopeBox.hidden = true;
    const envelopeHead = doc.createElement('div');
    envelopeHead.className = 'aw-fa-envelope-head';
    const envelopeBadge = doc.createElement('span');
    envelopeBadge.className = 'aw-fa-envelope-badge';
    envelopeBadge.dataset.faEnvelopeBadge = 'true';
    envelopeBadge.dataset.state = 'active';
    envelopeBadge.textContent = 'Aero Ascent';
    const envelopeMeta = doc.createElement('span');
    envelopeMeta.className = 'aw-fa-envelope-meta';
    envelopeMeta.dataset.faEnvelopeMeta = 'true';
    envelopeMeta.textContent = '0% of target';
    envelopeHead.append(envelopeBadge, envelopeMeta);
    const envelopeDetail = doc.createElement('div');
    envelopeDetail.className = 'aw-fa-envelope-detail';
    envelopeDetail.dataset.faEnvelopeDetail = 'true';
    envelopeDetail.dataset.warn = 'false';
    envelopeDetail.textContent = 'Standby';
    envelopeBox.append(envelopeHead, envelopeDetail);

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
      envelopeBox,
      corridorBox,
      stripRow,
      contourCard,
      circuitCard,
      telemetryBox,
      hint,
      status,
    );
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);

    if (mountTrigger) {
      doc.body.append(host, dialog);
      hostEl = host;
    } else {
      doc.body.append(dialog);
      hostEl = null;
    }
    pillBtn = pill;
    pillLabelEl = pLbl;
    quickOffBtn = quickOff;
    dialogEl = dialog;
    corridorEl = corridorBox;
    stripBadgeEl = stripBadge;
    corridorLayoutEl = corridorLayout;
    guardStatusEl = guardStatus;
    envelopeEl = envelopeBox;
    envelopeBadgeEl = envelopeBadge;
    envelopeMetaEl = envelopeMeta;
    envelopeDetailEl = envelopeDetail;
    stripRowEl = stripRow;
    stripSwitchBtn = stripSwitch;
    contourSwitchBtn = contourSwitch;
    contourBadgeEl = contourBadge;
    circuitStartBtn = startCircuitBtn;
    circuitLoopSwitchBtn = circuitLoopBtn;
    circuitReadoutEl = circuitReadout;
    circuitCopyBtn = copyCircuitBtn;
    telemetryEl = telemetryBox;
    statusEl = status;
  }

  const onOpenAutopilot = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    const detail = (ev as CustomEvent<{ mode?: unknown } | undefined>).detail;
    const mode = detail && typeof detail === 'object' ? detail.mode : undefined;
    if (mode === 'cruise') {
      setPreset('scenic');
    } else if (mode === 'tour') {
      startScenicCircuit();
    } else if (mode === 'terrain-follow') {
      setContourFollow(true);
      setPreset('low-skim');
    } else if (mode === 'orbital-climb') {
      startOrbitalClimb();
    } else {
      setOpen(!open);
    }
  };
  doc?.addEventListener?.('arcward:open-flight-autopilot', onOpenAutopilot);

  win?.addEventListener?.('keydown', onKeyDown, true);
  win?.addEventListener?.('pointerdown', onPointerDown, true);
  win?.addEventListener?.('pointermove', onPointerMove, true);
  win?.addEventListener?.('pointerup', clearPointerDrag, true);
  win?.addEventListener?.('pointercancel', clearPointerDrag, true);
  win?.addEventListener?.('touchstart', onTouchStart, { capture: true, passive: true });
  win?.addEventListener?.('touchmove', onTouchMove, { capture: true, passive: true });
  win?.addEventListener?.('touchend', clearTouchDrag, { capture: true, passive: true });
  win?.addEventListener?.('touchcancel', clearTouchDrag, { capture: true, passive: true });
  doc?.addEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, {
    passive: true,
  });
  win?.addEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, {
    passive: true,
  });

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = update.spec;
    session.craftEnvelope = null;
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
    get contourFollow() {
      return session.contourFollow;
    },
    get contourTargetAglM() {
      return clampContourAglM(session.contourTargetAglM, activeSpec);
    },
    get circuitLoop() {
      return session.circuitLoop;
    },
    get craftEnvelope() {
      return session.craftEnvelope;
    },
    setOpen,
    setPreset,
    setAltitudePreset,
    snapHeading,
    setStayOnLandStrip,
    setContourFollow,
    setContourTargetAgl,
    startScenicCircuit,
    startOrbitalClimb,
    setCircuitLoop,
    getCircuitShareUrl,
    copyCircuitLink,
    disengage,
    step,
    telemetry: () => buildAutopilotTelemetry(session, activeSpec),
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      clearPointerDrag();
      clearTouchDrag();
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      session.preset = 'off';
      session.speedMps = 0;
      session.orbitTarget = null;
      session.circuitPlan = null;
      session.craftEnvelope = null;
      win?.removeEventListener?.('keydown', onKeyDown, true);
      win?.removeEventListener?.('pointerdown', onPointerDown, true);
      win?.removeEventListener?.('pointermove', onPointerMove, true);
      win?.removeEventListener?.('pointerup', clearPointerDrag, true);
      win?.removeEventListener?.('pointercancel', clearPointerDrag, true);
      win?.removeEventListener?.('touchstart', onTouchStart, true);
      win?.removeEventListener?.('touchmove', onTouchMove, true);
      win?.removeEventListener?.('touchend', clearTouchDrag, true);
      win?.removeEventListener?.('touchcancel', clearTouchDrag, true);
      doc?.removeEventListener?.('arcward:open-flight-autopilot', onOpenAutopilot);
      doc?.removeEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
      win?.removeEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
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
      contourAglButtons.clear();
      headingButtons.clear();
      if (doc) releaseStyles(doc);
    },
  };
}
