const STYLE_ID = 'aw-fast-travel-styles';
const styleRefCounts = new WeakMap<Document, number>();

export const FAST_TRAVEL_CSS = `
.aw-ft-host {
  position: fixed;
  left: 14px;
  top: 50%;
  transform: translateY(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
.aw-ft-host[data-open="true"],
.aw-ft-host:has([data-open="true"]),
.aw-ft-host:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
html.aw-clean .aw-ft-host,
body.aw-clean .aw-ft-host,
.aw-clean .aw-ft-host,
body:has(.aw-ui.aw-clean) .aw-ft-host,
html.aw-clean dialog.aw-ft-dialog,
body.aw-clean dialog.aw-ft-dialog,
.aw-clean dialog.aw-ft-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-ft-dialog {
  display: none;
}
.aw-ft-pill {
  box-sizing: border-box;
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
.aw-ft-pill:hover,
.aw-ft-btn:hover,
.aw-ft-chip:hover,
.aw-ft-crumb:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(125, 211, 252, 0.82);
}
.aw-ft-pill:focus-visible,
.aw-ft-btn:focus-visible,
.aw-ft-chip:focus-visible,
.aw-ft-crumb:focus-visible,
.aw-ft-input:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ft-kbd {
  font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 5px;
  padding: 2px 5px;
}
.aw-ft-dialog {
  box-sizing: border-box;
  overscroll-behavior: contain;
  width: min(560px, calc(100vw - 28px));
  max-width: calc(100vw - 20px);
  max-height: min(620px, calc(100dvh - 110px));
  margin: auto;
  padding: 0;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  overflow-y: auto;
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog {
  max-height: min(540px, calc(100dvh - 240px));
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ft-dialog,
:where(body:has(.aw-toast.aw-show)) .aw-ft-dialog {
  max-height: min(500px, calc(100dvh - 340px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ft-dialog {
  max-height: min(470px, calc(100dvh - 380px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ft-dialog {
  max-height: min(430px, calc(100dvh - 430px));
}
.aw-ft-surface {
  box-sizing: border-box;
  padding: 16px;
}
.aw-ft-dialog::backdrop {
  background: rgba(4, 8, 16, 0.64);
  backdrop-filter: blur(4px);
}
.aw-ft-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-ft-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-ft-sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-ft-section-title {
  margin: 12px 0 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #93c5fd;
}
.aw-ft-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 8px;
}
.aw-ft-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 197, 255, 0.24);
  background: rgba(16, 26, 44, 0.88);
}
.aw-ft-card-label {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  overflow-wrap: anywhere;
}
.aw-ft-card-meta {
  font-size: 12px;
  color: #cbd5e1;
  overflow-wrap: anywhere;
}
.aw-ft-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.aw-ft-btn {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 8px;
  min-height: 30px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-btn-primary {
  background: rgba(14, 116, 144, 0.72);
  border-color: rgba(125, 211, 252, 0.72);
  color: #ffffff;
}
.aw-ft-btn-danger {
  border-color: rgba(248, 113, 113, 0.55);
  color: #fecaca;
}
.aw-ft-btn[aria-pressed="true"] {
  background: rgba(14, 116, 144, 0.84);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-ft-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-ft-section[hidden] {
  display: none;
}
.aw-ft-profiles {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ft-form {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-ft-input {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 197, 255, 0.36);
  background: rgba(8, 14, 24, 0.92);
  color: #f8fafc;
  font: 13px/1.2 system-ui, -apple-system, sans-serif;
}
.aw-ft-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-ft-bm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: rgba(15, 24, 40, 0.85);
}
.aw-ft-status {
  margin: 12px 0 0;
  min-height: 18px;
  font-size: 12px;
  color: #bae6fd;
  overflow-wrap: anywhere;
}
.aw-ft-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(125, 211, 252, 0.62);
  background: rgba(8, 22, 38, 0.94);
  color: #f0f9ff;
  font-size: 12px;
}
.aw-ft-progress[hidden] {
  display: none;
}
.aw-ft-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid rgba(125, 211, 252, 0.28);
  background: rgba(15, 24, 42, 0.88);
}
.aw-ft-breadcrumb[hidden] {
  display: none;
}
.aw-ft-crumb-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #93c5fd;
}
.aw-ft-crumb {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.42);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 999px;
  min-height: 26px;
  padding: 3px 10px;
  font: 600 11px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-filter-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 10px 0 6px;
}
.aw-ft-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-ft-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-ft-chip {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.34);
  background: rgba(18, 30, 52, 0.92);
  color: #e2e8f0;
  border-radius: 999px;
  min-height: 28px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-chip[aria-pressed="true"] {
  background: #075985;
  border-color: #7ee7ff;
  color: #f8fafc;
}
.aw-ft-filter-count {
  font-size: 12px;
  color: #cbd5e1;
}
@media (max-width: 600px) {
  .aw-ft-host {
    left: 8px;
    max-width: calc(100vw - 16px);
  }
  .aw-ft-pill {
    min-height: 36px;
    padding: 6px 10px;
    font-size: 12px;
  }
  .aw-ft-dialog {
    width: calc(100vw - 20px);
    max-width: calc(100vw - 20px);
  }
  .aw-ft-surface {
    padding: 12px;
  }
  .aw-ft-grid {
    grid-template-columns: 1fr;
  }
  .aw-ft-form {
    flex-wrap: wrap;
  }
  .aw-ft-btn,
  .aw-ft-chip,
  .aw-ft-crumb {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ft-pill,
  .aw-ft-btn,
  .aw-ft-chip,
  .aw-ft-crumb {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ft-dialog,
  .aw-ft-card,
  .aw-ft-bm,
  .aw-ft-progress,
  .aw-ft-breadcrumb,
  .aw-ft-kbd {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ft-input,
  .aw-ft-input:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-ft-pill,
  .aw-ft-pill:hover,
  .aw-ft-pill:focus-visible,
  .aw-ft-btn,
  .aw-ft-btn:hover,
  .aw-ft-btn:focus-visible,
  .aw-ft-btn-danger,
  .aw-ft-btn-danger:hover,
  .aw-ft-btn-danger:focus-visible,
  .aw-ft-chip,
  .aw-ft-chip:hover,
  .aw-ft-chip:focus-visible,
  .aw-ft-crumb,
  .aw-ft-crumb:hover,
  .aw-ft-crumb:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ft-btn:disabled,
  .aw-ft-chip:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ft-title,
  .aw-ft-sub,
  .aw-ft-section-title,
  .aw-ft-crumb-label,
  .aw-ft-filter-count,
  .aw-ft-card-label,
  .aw-ft-card-meta,
  .aw-ft-status {
    color: CanvasText;
  }
  .aw-ft-btn-primary,
  .aw-ft-btn-primary:hover,
  .aw-ft-btn-primary:focus-visible,
  .aw-ft-btn[aria-pressed="true"],
  .aw-ft-btn[aria-pressed="true"]:hover,
  .aw-ft-btn[aria-pressed="true"]:focus-visible,
  .aw-ft-chip[aria-pressed="true"],
  .aw-ft-chip[aria-pressed="true"]:hover,
  .aw-ft-chip[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ft-pill:focus-visible,
  .aw-ft-btn:focus-visible,
  .aw-ft-chip:focus-visible,
  .aw-ft-crumb:focus-visible,
  .aw-ft-input:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

/** Injects `FAST_TRAVEL_CSS` once per document with reference counting for multi-mount safety. */
export function ensureFastTravelStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = FAST_TRAVEL_CSS;
  doc.head?.appendChild(style);
}

/** Releases one style mount reference on `doc` and removes `<style>` when count reaches zero. */
export function releaseFastTravelStyles(doc: Document): void {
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
