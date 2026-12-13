// Full CSS stylesheet for Options & Settings modal (`panels/options`, lazy-upgraded on open).
export const OPTIONS_CSS = `
.aw-panel.aw-p-options {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-options[hidden],
html.aw-clean .aw-panel.aw-p-options,
body.aw-clean .aw-panel.aw-p-options,
.aw-clean .aw-panel.aw-p-options,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-options,
html.aw-clean dialog.aw-opt-dialog,
body.aw-clean dialog.aw-opt-dialog,
.aw-clean dialog.aw-opt-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-opt-dialog {
  display: none;
}
.aw-ui button.aw-opt-trigger,
button.aw-opt-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4em;
  min-width: 32px;
  min-height: 32px;
  padding: 0.34em 0.78em;
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  border-radius: 999px;
  background: #141b2a;
  color: #f4f7fc;
  font: 600 0.88em/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-opt-trigger:hover:not(:disabled),
button.aw-opt-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-opt-trigger:focus-visible,
button.aw-opt-trigger:focus-visible,
.aw-ui button.aw-opt-btn:focus-visible,
button.aw-opt-btn:focus-visible,
.aw-ui button.aw-opt-chip:focus-visible,
button.aw-opt-chip:focus-visible,
.aw-ui button.aw-opt-launcher:focus-visible,
button.aw-opt-launcher:focus-visible,
.aw-opt-range:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-opt-glyph {
  font-size: 1em;
  line-height: 1;
}
dialog.aw-opt-dialog {
  pointer-events: auto;
  box-sizing: border-box;
  width: min(44em, calc(100dvw - 24px));
  max-height: calc(100dvh - 36px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1.05em 1.2em;
  border-radius: var(--aw-radius, 12px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #0c121e;
  color: #f3f6fb;
  box-shadow: 0 20px 52px rgb(0 0 0 / 0.72);
}
dialog.aw-opt-dialog::backdrop {
  background: rgb(4 7 14 / 0.66);
}
/* dialog.aw-opt-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills
   (which would crush the Options modal to ~62px tall on 844x390 landscape phones). */
.aw-opt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75em;
  margin-bottom: 0.8em;
}
.aw-opt-head > div {
  min-width: 0;
}
.aw-opt-title {
  margin: 0;
  font-size: 1.12em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-opt-sub {
  margin: 0.18em 0 0;
  font-size: 0.84em;
  color: #cbd5e1;
}
.aw-opt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(18em, 100%), 1fr));
  gap: 0.72em;
}
.aw-opt-section {
  padding: 0.72em 0.82em;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #121a2a;
  display: flex;
  flex-direction: column;
  gap: 0.56em;
}
.aw-opt-section-wide {
  grid-column: 1 / -1;
}
.aw-opt-section-title {
  margin: 0;
  font-size: 0.82em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #f8d288;
}
.aw-opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65em;
  flex-wrap: wrap;
}
.aw-opt-row[data-opt-highlight] {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 5px;
  border-radius: 6px;
}
.aw-opt-label {
  font-size: 0.88em;
  font-weight: 600;
  color: #f1f5f9;
}
.aw-opt-value {
  font-size: 0.82em;
  color: #cbd5e1;
  font-variant-numeric: tabular-nums;
}
.aw-opt-group {
  display: inline-flex;
  align-items: center;
  gap: 0.32em;
  flex-wrap: wrap;
}
.aw-opt-hint {
  margin: 0;
  width: 100%;
  font-size: 0.78em;
  line-height: 1.3;
  color: #cbd5e1;
}
.aw-opt-slider-row {
  display: flex;
  flex-direction: column;
  gap: 0.28em;
}
.aw-opt-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-opt-range {
  width: 100%;
  accent-color: #f8d288;
  cursor: pointer;
}
.aw-ui button.aw-opt-btn,
button.aw-opt-btn,
.aw-ui button.aw-opt-chip,
button.aw-opt-chip {
  flex-shrink: 0;
  white-space: nowrap;
  min-width: 32px;
  min-height: 30px;
  padding: 0.26em 0.66em;
  border-radius: var(--aw-control-radius, 7px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #182235;
  color: #f8fafc;
  font: 600 0.82em/1.2 inherit;
  cursor: pointer;
}
.aw-ui button.aw-opt-btn:hover:not(:disabled),
button.aw-opt-btn:hover:not(:disabled),
.aw-ui button.aw-opt-chip:hover:not(:disabled),
button.aw-opt-chip:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-opt-chip[aria-pressed="true"],
button.aw-opt-chip[aria-pressed="true"],
.aw-ui button.aw-opt-chip[aria-checked="true"],
button.aw-opt-chip[aria-checked="true"] {
  background: #f8d288;
  color: #0b1220;
  border-color: #f8d288;
}
.aw-ui button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
.aw-ui button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled),
button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled) {
  background: #fde0a2;
  color: #0b1220;
  border-color: #fde0a2;
}
.aw-opt-launchers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(11em, 100%), 1fr));
  gap: 0.45em;
}
@media (max-width: 520px) {
  dialog.aw-opt-dialog {
    width: calc(100dvw - 16px);
    padding: 0.85em 0.9em;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher,
  .aw-opt-range {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-opt-dialog {
    width: min(44em, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
.aw-ui button.aw-opt-launcher,
button.aw-opt-launcher {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 0.14em;
  min-height: 40px;
  padding: 0.45em 0.65em;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #182235;
  color: #f8fafc;
  font: 600 0.83em/1.25 inherit;
  cursor: pointer;
}
.aw-ui button.aw-opt-launcher:hover:not(:disabled),
button.aw-opt-launcher:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-opt-launcher-hint {
  font-size: 0.85em;
  font-weight: 400;
  color: #cbd5e1;
}
.aw-opt-footer {
  margin-top: 0.85em;
  padding-top: 0.65em;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  flex-wrap: wrap;
}
.aw-opt-status {
  font-size: 0.8em;
  color: #cbd5e1;
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-opt-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-opt-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-opt-section {
    content-visibility: auto;
    contain-intrinsic-size: auto 180px;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-opt-grid,
  .aw-opt-launchers {
    reading-flow: grid-rows;
  }
}
@supports (reading-flow: flex-visual) {
  .aw-opt-group {
    reading-flow: flex-visual;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-ui button.aw-opt-chip[aria-pressed="true"],
  button.aw-opt-chip[aria-pressed="true"],
  .aw-ui button.aw-opt-chip[aria-checked="true"],
  button.aw-opt-chip[aria-checked="true"] {
    color: contrast-color(#f8d288);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher,
  dialog.aw-opt-dialog {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-opt-dialog,
  .aw-opt-section {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-opt-title,
  .aw-opt-sub,
  .aw-opt-section-title,
  .aw-opt-label,
  .aw-opt-value,
  .aw-opt-hint,
  .aw-opt-launcher-hint,
  .aw-opt-status,
  .aw-opt-glyph {
    color: CanvasText;
  }
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-opt-trigger:hover:not(:disabled),
  button.aw-opt-trigger:hover:not(:disabled),
  .aw-ui button.aw-opt-btn:hover:not(:disabled),
  button.aw-opt-btn:hover:not(:disabled),
  .aw-ui button.aw-opt-chip:hover:not(:disabled),
  button.aw-opt-chip:hover:not(:disabled),
  .aw-ui button.aw-opt-launcher:hover:not(:disabled),
  button.aw-opt-launcher:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-opt-chip[aria-pressed="true"],
  button.aw-opt-chip[aria-pressed="true"],
  .aw-ui button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
  button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-opt-chip[aria-checked="true"],
  button.aw-opt-chip[aria-checked="true"],
  .aw-ui button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled),
  button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-opt-trigger:disabled,
  button.aw-opt-trigger:disabled,
  .aw-ui button.aw-opt-btn:disabled,
  button.aw-opt-btn:disabled,
  .aw-ui button.aw-opt-chip:disabled,
  button.aw-opt-chip:disabled,
  .aw-ui button.aw-opt-launcher:disabled,
  button.aw-opt-launcher:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-opt-trigger:focus-visible,
  button.aw-opt-trigger:focus-visible,
  .aw-ui button.aw-opt-btn:focus-visible,
  button.aw-opt-btn:focus-visible,
  .aw-ui button.aw-opt-chip:focus-visible,
  button.aw-opt-chip:focus-visible,
  .aw-ui button.aw-opt-launcher:focus-visible,
  button.aw-opt-launcher:focus-visible,
  .aw-opt-range:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
