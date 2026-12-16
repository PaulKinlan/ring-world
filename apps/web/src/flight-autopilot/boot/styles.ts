const STYLE_ID = 'aw-flight-autopilot-styles';
const styleRefCounts = new WeakMap<Document, number>();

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

export function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = FLIGHT_AUTOPILOT_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

export function releaseStyles(doc: Document): void {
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
