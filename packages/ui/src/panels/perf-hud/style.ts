export const PERF_HUD_CSS = `
.aw-hud { width: min(26.5em, calc(100dvw - 24px)); font-size: 0.92em; }
.aw-hud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.45em;
}
/* Panel styles live in <head>, before the host's generic .aw-panel h2 rule. */
.aw-panel .aw-hud-head h2 { margin: 0; }
.aw-ui .aw-hud-copy {
  font-size: 0.82em;
  padding: 0.16em 0.58em;
  min-height: max(24px, 1.8em);
  white-space: nowrap;
}
.aw-hud-quality {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.4em;
}
.aw-hud-res {
  font-variant-numeric: tabular-nums;
  font-size: 0.86em;
  color: var(--aw-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-hud-tier {
  display: inline-flex;
  gap: 0.25em;
  flex-shrink: 0;
}
.aw-ui .aw-hud-tier button {
  font-size: 0.8em;
  padding: 0.14em 0.52em;
  min-height: max(24px, 1.75em);
}
.aw-hud canvas { display: block; width: 100%; height: 54px; }
.aw-hud-summary { margin-top: 0.28em; color: var(--aw-text); }
.aw-hud-inspect { margin-top: 0.2em; color: var(--aw-dim); font-size: 0.86em; }
.aw-hud-inspect[hidden] { display: none; }
.aw-bars { display: flex; flex-direction: column; gap: 0.28em; margin-top: 0.35em; }
.aw-bar-row {
  display: grid;
  grid-template-columns: 6.2em 1fr 4.4em 4.6em;
  gap: 0.45em;
  align-items: center;
  cursor: pointer;
  border-radius: var(--aw-control-radius);
}
.aw-bar-row.aw-selected { background: rgb(255 255 255 / 0.06); }
.aw-ui .aw-bar-row .aw-name {
  background: transparent;
  border-color: transparent;
  padding: 0.14em 0.35em;
  min-height: max(24px, 1.75em);
  min-width: 24px;
  font-weight: 400;
  text-align: start;
  color: var(--aw-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-ui .aw-bar-row .aw-name:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.10);
  border-color: var(--aw-line);
  color: var(--aw-text);
}
.aw-ui .aw-bar-row .aw-name[aria-pressed="true"] {
  color: var(--aw-text);
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 600;
}
.aw-bar-val { text-align: end; white-space: nowrap; }
.aw-bar {
  position: relative;
  height: 9px;
  background: rgb(255 255 255 / 0.10);
  border: 1px solid rgb(255 255 255 / 0.16);
  border-radius: 3px;
  overflow: hidden;
}
.aw-bar > i { position: absolute; inset: 0 auto 0 0; background: var(--aw-good); }
.aw-bar > b { position: absolute; top: 0; bottom: 0; width: 2px; background: #ffffff; opacity: 0.9; }
.aw-bar.aw-over > i { background: var(--aw-bad); }
.aw-bar.aw-near > i { background: var(--aw-warn); }
.aw-panel.aw-p-perf-hud[hidden],
html.aw-clean .aw-panel.aw-p-perf-hud,
body.aw-clean .aw-panel.aw-p-perf-hud,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-perf-hud,
.aw-ui.aw-clean .aw-panel.aw-p-perf-hud,
.aw-clean .aw-panel.aw-p-perf-hud {
  display: none;
}
.aw-p-perf-hud button:focus-visible,
.aw-p-perf-hud input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-perf-hud,
  .aw-p-perf-hud * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-perf-hud,
  .aw-p-perf-hud .aw-hud,
  .aw-p-perf-hud .aw-hud-inspect,
  .aw-p-perf-hud .aw-bar,
  .aw-p-perf-hud .aw-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-perf-hud .aw-bar > i {
    background: Highlight;
  }
  .aw-p-perf-hud .aw-bar > b {
    background: CanvasText;
    opacity: 1;
  }
  .aw-panel.aw-p-perf-hud .aw-bar-row.aw-selected .aw-name {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-perf-hud button,
  .aw-p-perf-hud button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-perf-hud button[aria-pressed="true"],
  .aw-p-perf-hud button[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-perf-hud button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-perf-hud input.aw-link {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-perf-hud input.aw-link::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-p-perf-hud button:focus-visible,
  .aw-p-perf-hud input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
