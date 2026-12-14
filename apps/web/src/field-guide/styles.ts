// Stylesheet definitions for `?flags=field-guide` (WCAG AA >= 4.5:1, forced-colors, #5106).
export const FIELD_GUIDE_BASE_CSS = `
.aw-fg-host {
  position: fixed;
  top: 12px;
  left: 388px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
@media (max-width: 1280px) {
  .aw-fg-host {
    top: 60px;
    left: 252px;
  }
}
@media (max-width: 820px) {
  .aw-fg-host {
    top: 422px;
    left: 14px;
  }
}
.aw-fg-pill {
  pointer-events: auto;
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-fg-pill:hover,
.aw-fg-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100vw - 28px));
  max-height: min(82dvh, 680px);
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 14px;
  background: rgba(10, 16, 26, 0.95);
  color: #f0f6ff;
  padding: 16px;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.56);
  font: 500 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-fg-dialog::backdrop {
  background: rgba(4, 8, 16, 0.62);
  backdrop-filter: blur(4px);
}
.aw-fg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.aw-fg-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}
.aw-fg-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #f4f9ff;
  overflow-wrap: anywhere;
}
.aw-fg-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #b8d4f0;
  overflow-wrap: anywhere;
}
.aw-fg-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.38);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.09);
  color: #f0f6ff;
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  cursor: pointer;
}
.aw-fg-btn:hover,
.aw-fg-btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-fg-copy-btn {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 600;
}
.aw-fg-copy-btn:hover,
.aw-fg-copy-btn:focus-visible {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-fg-copy-status {
  margin: 0 0 8px;
  min-height: 16px;
  font-size: 11px;
  color: #bae6fd;
}
.aw-fg-search-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-fg-search {
  box-sizing: border-box;
  flex: 1 1 180px;
  min-width: 0;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid rgba(176, 222, 255, 0.4);
  background: #0b1424;
  color: #f0f6ff;
  font: inherit;
  font-size: 12px;
}
.aw-fg-search::placeholder {
  color: #a8c4e0;
}
.aw-fg-search:focus-visible {
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-search-count {
  font-size: 11px;
  color: #b8d4f0;
  white-space: nowrap;
}
.aw-fg-empty {
  margin: 8px 0;
  font-size: 12px;
  color: #c8def5;
}
.aw-fg-search-clear[hidden],
.aw-fg-empty[hidden],
.aw-fg-sec-title[hidden] {
  display: none;
}
.aw-fg-sec-title {
  margin: 12px 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #93d5ff;
}
.aw-fg-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-fg-card {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-fg-card[data-live="true"] {
  border-color: rgba(110, 231, 183, 0.65);
  background: rgba(16, 62, 52, 0.34);
}
.aw-fg-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-fg-card-name {
  font-weight: 600;
  color: #f4f9ff;
  overflow-wrap: anywhere;
}
.aw-fg-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(176, 222, 255, 0.35);
  color: #c8def5;
  flex-shrink: 0;
}
.aw-fg-formula {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #93d5ff;
  overflow-wrap: anywhere;
}
.aw-fg-note {
  font-size: 11px;
  color: #86efac;
  overflow-wrap: anywhere;
}
.aw-fg-body {
  margin: 0;
  font-size: 12px;
  color: #d9ebff;
  overflow-wrap: anywhere;
}
.aw-fg-check-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
}
.aw-fg-milestones {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 6px;
  margin-top: 6px;
}
.aw-fg-ms {
  border: 1px solid rgba(176, 222, 255, 0.22);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-fg-ms[data-done="true"] {
  border-color: rgba(110, 231, 183, 0.55);
  background: rgba(16, 62, 52, 0.28);
}
.aw-fg-ms-title {
  font-size: 12px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-fg-ms-hint {
  font-size: 11px;
  color: #b8d4f0;
}
.aw-fg-banner {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 10px;
}
.aw-fg-select {
  min-height: 28px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 8px;
  border: 1px solid rgba(176, 222, 255, 0.4);
  background: #132033;
  color: #e2f1ff;
  font: inherit;
  font-size: 12px;
}
.aw-fg-select:focus-visible {
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-translation {
  margin-bottom: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(15, 36, 56, 0.88);
  color: #f4f9ff;
}
.aw-fg-translation[hidden] {
  display: none;
}
.aw-fg-translation-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-fg-translation-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #e2f1ff;
}
.aw-fg-badge {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(176, 222, 255, 0.4);
  background: #132238;
  color: #e2f1ff;
  overflow-wrap: anywhere;
}
.aw-fg-badge--land {
  background: #133126;
  border-color: rgba(74, 222, 128, 0.55);
  color: #dcfce7;
}
.aw-fg-badge--window {
  background: #0f2942;
  border-color: rgba(56, 189, 248, 0.6);
  color: #e0f2fe;
}
.aw-fg-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  border-bottom: 1px solid rgba(176, 222, 255, 0.24);
  padding-bottom: 8px;
}
.aw-fg-tab {
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: #132033;
  color: #e2f1ff;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 12px;
  cursor: pointer;
}
.aw-fg-tab:focus-visible {
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-tab[aria-selected="true"] {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-fg-tabpanel[hidden] {
  display: none;
}
.aw-fg-kv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
.aw-fg-kv {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 8px;
  background: rgba(15, 25, 42, 0.85);
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-fg-kv-k {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #b8d4f0;
}
.aw-fg-kv-v {
  font-size: 13px;
  font-weight: 700;
  color: #f4f9ff;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
@media (max-width: 600px), (max-height: 560px) {
  .aw-fg-dialog {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    max-height: calc(100dvh - 140px);
    padding: 12px;
  }
  .aw-fg-head {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .aw-fg-pill,
  .aw-fg-btn,
  .aw-fg-tab,
  .aw-fg-search,
  .aw-fg-select {
    min-height: 44px;
  }
}
@media (pointer: coarse) {
  .aw-fg-pill,
  .aw-fg-btn,
  .aw-fg-tab,
  .aw-fg-search,
  .aw-fg-select {
    min-height: 44px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-fg-dialog {
  max-height: min(76dvh, calc(100dvh - 168px));
}
@media (prefers-reduced-motion: no-preference) {
  .aw-fg-dialog[open] {
    opacity: 1;
    transition: opacity 0.16s ease;
  }
  @starting-style {
    .aw-fg-dialog[open] {
      opacity: 0.01;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-fg-card {
    content-visibility: auto;
    contain-intrinsic-size: auto 96px;
  }
  .aw-fg-ms {
    content-visibility: auto;
    contain-intrinsic-size: auto 54px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-fg-dialog,
  .aw-fg-pill,
  .aw-fg-tab,
  .aw-fg-btn {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-fg-dialog,
  .aw-fg-card,
  .aw-fg-kv,
  .aw-fg-ms,
  .aw-fg-translation {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-fg-title,
  .aw-fg-sub,
  .aw-fg-copy-status,
  .aw-fg-search-count,
  .aw-fg-empty,
  .aw-fg-sec-title,
  .aw-fg-card-name,
  .aw-fg-formula,
  .aw-fg-note,
  .aw-fg-body,
  .aw-fg-ms-title,
  .aw-fg-ms-hint,
  .aw-fg-kv-k,
  .aw-fg-kv-v {
    color: inherit;
  }
  .aw-fg-badge,
  .aw-fg-chip {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
  }
  .aw-fg-pill,
  .aw-fg-pill:hover:not(:disabled),
  .aw-fg-btn,
  .aw-fg-btn:hover:not(:disabled),
  .aw-fg-copy-btn,
  .aw-fg-copy-btn:hover:not(:disabled),
  .aw-fg-tab,
  .aw-fg-tab:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fg-pill:hover:not(:disabled),
  .aw-fg-btn:hover:not(:disabled),
  .aw-fg-copy-btn:hover:not(:disabled),
  .aw-fg-tab:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-fg-pill:disabled,
  .aw-fg-pill:disabled:hover,
  .aw-fg-btn:disabled,
  .aw-fg-btn:disabled:hover,
  .aw-fg-copy-btn:disabled,
  .aw-fg-copy-btn:disabled:hover,
  .aw-fg-tab:disabled,
  .aw-fg-tab:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-fg-search,
  .aw-fg-select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-fg-search::placeholder {
    color: GrayText;
  }
  .aw-fg-tab[aria-selected="true"],
  .aw-fg-tab[aria-selected="true"]:hover:not(:disabled),
  .aw-fg-tab[aria-selected="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-fg-pill:focus-visible,
  .aw-fg-btn:focus-visible,
  .aw-fg-copy-btn:focus-visible,
  .aw-fg-tab:focus-visible,
  .aw-fg-search:focus-visible,
  .aw-fg-select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
html.aw-clean .aw-fg-host,
body.aw-clean .aw-fg-host,
body:has(.aw-ui.aw-clean) .aw-fg-host,
.aw-clean .aw-fg-host,
html.aw-clean .aw-fg-dialog,
body.aw-clean .aw-fg-dialog,
body:has(.aw-ui.aw-clean) .aw-fg-dialog,
.aw-clean .aw-fg-dialog {
  display: none;
}
`;
