// Extracted CSS for the Check-yourself & Camp UI (#5967, #6085) to keep check-panel.ts <= 600 LOC.
export const CHECK_STYLE_ID = 'aw-survival-check-style';

export const CHECK_CSS = `
.aw-surv-pill {
  position: fixed;
  bottom: max(12px, env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-popover, 50);
  padding: 0.34em 0.72em;
  border-radius: 999px;
  border: 1px solid rgba(160, 175, 195, 0.4);
  background: rgba(12, 18, 28, 0.88);
  color: #f4f7fb;
  font: 600 0.8em/1.25 system-ui, sans-serif;
  cursor: pointer;
  white-space: nowrap;
}
@media (max-width: 760px), (max-height: 560px) {
  body:has(.aw-ui.aw-phone) .aw-surv-pill {
    top: max(10px, env(safe-area-inset-top, 0px));
    bottom: auto;
    left: 50%;
    transform: translateX(-50%);
  }
  body:has(.aw-ui:not(.aw-phone) :is(.aw-bottom-left, .aw-bottom-right) > :not([hidden]):not(:empty))
    .aw-surv-pill {
    bottom: max(168px, calc(env(safe-area-inset-bottom, 0px) + 160px));
  }
}
.aw-surv-pill[data-alert='warning'],
.aw-surv-pill[data-alert='critical'] {
  border-color: #fbbf24;
  color: #fde68a;
}
.aw-surv-pill:focus-visible {
  outline: 2px solid #fbbf24;
  outline-offset: 2px;
}
html.aw-clean .aw-surv-pill,
body.aw-clean .aw-surv-pill,
body:has(.aw-ui.aw-clean) .aw-surv-pill,
.aw-ui.aw-clean .aw-surv-pill {
  display: none;
}
.aw-surv-pill[hidden] {
  display: none;
}
dialog.aw-surv-dialog {
  max-width: min(560px, calc(100vw - 24px));
  width: 100%;
  max-height: min(86dvh, 680px);
  overflow-y: auto;
  padding: 1em 1.15em;
  border-radius: 12px;
  border: 1px solid rgba(160, 175, 195, 0.35);
  background: rgba(12, 18, 28, 0.96);
  color: #f4f7fb;
  font-family: system-ui, sans-serif;
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.6);
}
dialog.aw-surv-dialog::backdrop {
  background: rgba(5, 8, 14, 0.6);
}
.aw-surv-head,
.aw-surv-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
}
.aw-surv-title {
  margin: 0;
  font-size: 1.05em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-surv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 0.45em;
  margin: 0.65em 0;
}
.aw-surv-stat {
  padding: 0.42em 0.55em;
  border-radius: 8px;
  background: rgba(25, 35, 52, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.25);
  font-size: 0.82em;
}
.aw-surv-stat strong {
  display: block;
  font-size: 0.96em;
  color: #fde68a;
}
.aw-surv-stop {
  margin: 0.5em 0;
  padding: 0.5em 0.65em;
  border-radius: 8px;
  background: rgba(30, 41, 59, 0.9);
  border: 1px solid rgba(251, 191, 36, 0.3);
  font-size: 0.84em;
  color: #f8fafc;
}
.aw-surv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4em;
  margin: 0.55em 0;
}
.aw-surv-act-btn {
  padding: 0.32em 0.68em;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(25, 35, 52, 0.9);
  color: #f8fafc;
  font: inherit;
  font-size: 0.82em;
  cursor: pointer;
}
.aw-surv-act-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-surv-act-btn:focus-visible {
  outline: 2px solid #fbbf24;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-surv-pill,
  .aw-surv-act-btn {
    min-height: 44px;
    padding: 0.55em 0.9em;
  }
}
.aw-surv-list {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  margin: 0.35em 0 0.7em;
  font-size: 0.82em;
}
.aw-surv-item-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  padding: 0.28em 0.5em;
  border-radius: 6px;
  background: rgba(20, 29, 43, 0.8);
}
.aw-surv-notice {
  margin-top: 0.55em;
  font-size: 0.82em;
  color: #fde68a;
  min-height: 1.2em;
}
@media (prefers-reduced-motion: reduce) {
  .aw-surv-pill,
  .aw-surv-act-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-surv-dialog,
  .aw-surv-stat,
  .aw-surv-stop,
  .aw-surv-item-row {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-surv-pill,
  .aw-surv-act-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-surv-act-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-surv-pill:focus-visible,
  .aw-surv-act-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
