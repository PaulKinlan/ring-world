// Full CSS stylesheet for `?` Help modal dialog (#5323 Item #8 & #5333, lazy-upgraded on open).
export const HELP_CSS = `
.aw-panel.aw-p-help {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-help[hidden],
html.aw-clean .aw-panel.aw-p-help,
body.aw-clean .aw-panel.aw-p-help,
.aw-clean .aw-panel.aw-p-help,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-help,
html.aw-clean dialog.aw-help-dialog,
body.aw-clean dialog.aw-help-dialog,
.aw-clean dialog.aw-help-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-help-dialog {
  display: none;
}
.aw-ui button.aw-help-trigger,
button.aw-help-trigger {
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
.aw-ui button.aw-help-trigger:hover:not(:disabled),
button.aw-help-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-help-trigger:focus-visible,
button.aw-help-trigger:focus-visible,
.aw-ui button.aw-help-close:focus-visible,
button.aw-help-close:focus-visible,
.aw-help-footer a:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-help-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35em;
  height: 1.35em;
  border-radius: 50%;
  background: #25334d;
  color: #f8fafc;
  font-weight: 700;
  font-size: 0.92em;
}
dialog.aw-help-dialog {
  box-sizing: border-box;
  pointer-events: auto;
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
dialog.aw-help-dialog::backdrop {
  background: rgb(4 7 14 / 0.66);
}
/* dialog.aw-help-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills
   (which would crush the Help modal to ~62px tall on 844x390 landscape phones). */
.aw-help-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75em;
  margin-bottom: 0.75em;
}
.aw-help-head > div {
  min-width: 0;
}
.aw-help-title {
  margin: 0;
  font-size: 1.12em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-help-sub {
  margin: 0.18em 0 0;
  font-size: 0.84em;
  color: #cbd5e1;
}
.aw-ui button.aw-help-close,
button.aw-help-close {
  flex-shrink: 0;
  white-space: nowrap;
  min-width: 32px;
  min-height: 32px;
  padding: 0.28em 0.72em;
  border-radius: var(--aw-control-radius, 7px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #182235;
  color: #f8fafc;
  font: 600 0.84em/1.2 inherit;
  cursor: pointer;
}
.aw-ui button.aw-help-close:hover:not(:disabled),
button.aw-help-close:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-help-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(17.5em, 100%), 1fr));
  gap: 0.7em;
}
.aw-help-section {
  padding: 0.68em 0.78em;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #121a2a;
}
.aw-help-section-title {
  margin: 0 0 0.45em;
  font-size: 0.8em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #93c5fd;
}
.aw-help-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.42em;
}
.aw-help-row {
  display: flex;
  flex-direction: column;
  gap: 0.14em;
}
.aw-help-row-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.35em;
}
.aw-help-kbd {
  display: inline-block;
  padding: 0.08em 0.42em;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #1e293b;
  color: #f8fafc;
  font: 600 0.78em/1.25 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.aw-help-label {
  font-size: 0.86em;
  font-weight: 600;
  color: #f8fafc;
}
.aw-help-detail {
  font-size: 0.78em;
  color: #cbd5e1;
  line-height: 1.35;
}
.aw-help-footer {
  margin-top: 0.85em;
  padding-top: 0.65em;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em 1em;
  font-size: 0.82em;
  color: #cbd5e1;
}
.aw-help-build-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4em;
}
.aw-help-commit-link,
.aw-help-health-link {
  color: #7dd3fc;
  text-decoration: underline;
  text-underline-offset: 2px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.aw-help-commit-link:hover,
.aw-help-health-link:hover {
  color: #bae6fd;
}
@media (pointer: coarse) {
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-help-dialog {
    width: min(44em, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-help-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-help-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-help-section {
    content-visibility: auto;
    contain-intrinsic-size: auto 140px;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-help-grid {
    reading-flow: grid-rows;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-help-kbd,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    text-box: trim-both cap alphabetic;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-help-trigger,
  .aw-help-close,
  dialog.aw-help-dialog {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-help-dialog,
  .aw-help-section,
  .aw-help-kbd {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-help-title,
  .aw-help-sub,
  .aw-help-section-title,
  .aw-help-label,
  .aw-help-detail,
  .aw-help-footer,
  .aw-help-glyph {
    color: CanvasText;
  }
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-help-trigger:hover:not(:disabled),
  button.aw-help-trigger:hover:not(:disabled),
  .aw-ui button.aw-help-close:hover:not(:disabled),
  button.aw-help-close:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-help-trigger:disabled,
  button.aw-help-trigger:disabled,
  .aw-ui button.aw-help-close:disabled,
  button.aw-help-close:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-help-trigger:focus-visible,
  button.aw-help-trigger:focus-visible,
  .aw-ui button.aw-help-close:focus-visible,
  button.aw-help-close:focus-visible,
  .aw-help-footer a:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-help-commit-link,
  .aw-help-commit-link:hover,
  .aw-help-health-link,
  .aw-help-health-link:hover {
    color: LinkText;
  }
}
`;
