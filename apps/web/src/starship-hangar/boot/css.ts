// Starship Hangar panel, dialog, responsive, and forced-colors styles (non-fixed).
export const STARSHIP_HANGAR_PANEL_CSS = `
.aw-hangar-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-hangar-card-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: #edf6ff;
}
.aw-hangar-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.aw-hangar-card-body {
  margin-top: 7px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-hangar-card-body[hidden] {
  display: none;
}
.aw-hangar-card-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}
.aw-hangar-metric {
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: #121c2a;
  padding: 4px 7px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aw-hangar-metric-k {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #9fd0ff;
}
.aw-hangar-metric-v {
  font-size: 12px;
  font-weight: 700;
  color: #edf6ff;
  font-variant-numeric: tabular-nums;
}
.aw-hangar-badge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.aw-hangar-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.aw-hangar-badge--active {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
}
.aw-hangar-badge--warn {
  border-color: #f5c96b;
  background: #f5c96b;
  color: #071620;
}
.aw-hangar-btn {
  appearance: none;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  padding: 4px 8px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.aw-hangar-btn:hover {
  background: #253852;
  border-color: rgba(186, 230, 253, 0.65);
}
.aw-hangar-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-hangar-btn-primary {
  appearance: none;
  border-radius: 8px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  padding: 4px 10px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.aw-hangar-btn-primary:hover {
  background: #0369a1;
  border-color: #7dd3fc;
}
.aw-hangar-btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
dialog.aw-hangar-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100dvh - 36px);
  padding: 0;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.38);
  background: #0a1018;
  color: #edf6ff;
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.68);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
}
dialog.aw-hangar-dialog::backdrop {
  background: rgba(4, 8, 14, 0.68);
}
.aw-hangar-dialog-inner {
  box-sizing: border-box;
  padding: 14px 16px;
  max-height: calc(100dvh - 38px);
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.aw-hangar-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.aw-hangar-dialog-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-hangar-dialog-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.aw-hangar-section-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #9fd0ff;
}
.aw-hangar-craft-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn {
  appearance: none;
  text-align: left;
  border-radius: 10px;
  border: 1px solid rgba(180, 224, 255, 0.3);
  background: #121c2a;
  color: #edf6ff;
  padding: 8px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font: inherit;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn:hover {
  background: #1b2b40;
  border-color: rgba(186, 230, 253, 0.65);
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:hover {
  background: #0369a1;
}
.aw-hangar-craft-name {
  font-size: 12px;
  font-weight: 700;
}
.aw-hangar-craft-meta {
  font-size: 11px;
  color: #c4dcf2;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] .aw-hangar-craft-meta {
  color: #f0f9ff;
}
.aw-hangar-telemetry-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.aw-hangar-cap-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.aw-hangar-cap-track {
  flex: 1 1 auto;
  height: 8px;
  border-radius: 999px;
  background: #182436;
  border: 1px solid rgba(180, 224, 255, 0.28);
  overflow: hidden;
}
.aw-hangar-cap-fill {
  height: 100%;
  background: #7be0c3;
  transition: width 120ms linear;
}
.aw-hangar-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn {
  appearance: none;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  padding: 4px 10px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn:hover {
  background: #253852;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:hover {
  background: #0369a1;
}
dialog.aw-hangar-dialog input.aw-hangar-search {
  flex: 1 1 140px;
  min-width: 120px;
  min-height: 28px;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.38);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
  font-size: 12px;
}
dialog.aw-hangar-dialog input.aw-hangar-search::placeholder {
  color: #9fb8d4;
}
.aw-hangar-bm-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.aw-hangar-bm-item {
  border-radius: 10px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: #121c2a;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-hangar-bm-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.aw-hangar-bm-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-hangar-bm-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-bm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-hangar-empty {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  border: 1px dashed rgba(180, 224, 255, 0.28);
  background: #121c2a;
  color: #c4dcf2;
  text-align: center;
  font-size: 11px;
}
.aw-hangar-status {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-btn:focus-visible,
.aw-hangar-btn-primary:focus-visible,
dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible,
dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
@media (max-width: 600px), (max-height: 560px) {
  dialog.aw-hangar-dialog {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    max-height: calc(100dvh - 140px);
  }
  .aw-hangar-dialog-inner {
    padding: 12px;
    max-height: calc(100dvh - 142px);
  }
  .aw-hangar-dialog-head {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .aw-hangar-craft-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .aw-hangar-telemetry-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .aw-hangar-btn,
  .aw-hangar-btn-primary,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn,
  dialog.aw-hangar-dialog input.aw-hangar-search {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) dialog.aw-hangar-dialog {
  max-height: min(76dvh, calc(100dvh - 168px));
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-hangar-dialog-inner {
  max-height: min(76dvh, calc(100dvh - 170px));
}
@media (forced-colors: active) {
  .aw-hangar-host,
  dialog.aw-hangar-dialog,
  .aw-hangar-metric,
  .aw-hangar-bm-item,
  .aw-hangar-empty,
  .aw-hangar-cap-track,
  .aw-hangar-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-hangar-card-title,
  .aw-hangar-dialog-title,
  .aw-hangar-dialog-sub,
  .aw-hangar-section-title,
  .aw-hangar-metric-k,
  .aw-hangar-metric-v,
  .aw-hangar-craft-meta,
  .aw-hangar-bm-title,
  .aw-hangar-bm-sub,
  .aw-hangar-status {
    color: CanvasText;
  }
  .aw-hangar-cap-fill {
    background: Highlight;
  }
  dialog.aw-hangar-dialog input.aw-hangar-search,
  dialog.aw-hangar-dialog input.aw-hangar-search:hover,
  dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid ButtonText;
  }
  dialog.aw-hangar-dialog input.aw-hangar-search::placeholder {
    color: GrayText;
  }
  .aw-hangar-btn,
  .aw-hangar-btn:hover,
  .aw-hangar-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:hover,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:hover,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-hangar-btn-primary,
  .aw-hangar-btn-primary:hover,
  .aw-hangar-btn-primary:focus-visible,
  .aw-hangar-badge--active,
  .aw-hangar-badge--warn,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"],
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:hover,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"],
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:hover,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] .aw-hangar-craft-meta {
    color: HighlightText;
  }
  .aw-hangar-btn:disabled,
  .aw-hangar-btn[disabled],
  .aw-hangar-btn-primary:disabled,
  .aw-hangar-btn-primary[disabled] {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-hangar-btn:focus-visible,
  .aw-hangar-btn-primary:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible,
  dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-hangar-cap-fill {
    transition: none;
  }
}
`;
