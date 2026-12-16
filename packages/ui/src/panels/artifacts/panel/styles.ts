// Physical World Artifacts CSS (`?flags=physical-artifacts`, `#194`): Clean View suppression,
// progressive dialog motion, reduced-motion, and `forced-colors: active` rules (no important overrides).
import { progressiveDialogCss } from '../../../dialog-motion.ts';

export const ARTIFACTS_CSS = `
.aw-panel.aw-p-artifacts {
  width: auto;
  max-width: min(24em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-artifact-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-artifact-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-artifact-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-artifact-kbd {
  font-size: 0.78em;
  padding: 0.08em 0.36em;
  border-radius: 4px;
  background: rgb(255 255 255 / 0.12);
  color: var(--aw-dim);
  font-family: inherit;
}
.aw-artifact-arrival {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  font-size: 0.84em;
  color: var(--aw-text);
  padding: 0.34em 0.56em;
  border-radius: var(--aw-control-radius);
  background: rgb(10 13 20 / 0.92);
  border: 1px solid var(--aw-accent);
}
.aw-artifact-arrival[hidden] { display: none; }
.aw-artifact-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-artifact-markers-layer[hidden],
.aw-panel.aw-p-artifacts[hidden],
.aw-ui.aw-clean .aw-artifact-markers-layer,
html.aw-clean .aw-artifact-markers-layer,
body.aw-clean .aw-artifact-markers-layer,
body:has(.aw-ui.aw-clean) .aw-artifact-markers-layer,
.aw-clean .aw-artifact-markers-layer,
html.aw-clean .aw-panel.aw-p-artifacts,
body.aw-clean .aw-panel.aw-p-artifacts,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-artifacts,
.aw-ui.aw-clean .aw-panel.aw-p-artifacts,
.aw-clean .aw-panel.aw-p-artifacts {
  display: none;
}
.aw-ui button.aw-artifact-marker,
.aw-artifact-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.36em;
  max-width: 21em;
  min-height: 28px;
  padding: 0.24em 0.58em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(134 226 206 / 0.72);
  color: var(--aw-text);
  font-size: 0.84em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-artifact-marker:hover:not(:disabled),
.aw-artifact-marker:hover:not(:disabled) {
  background: rgb(16 22 34 / 0.96);
  border-color: var(--aw-accent);
}
.aw-ui button.aw-artifact-marker[hidden],
.aw-artifact-marker[hidden] { display: none; }
.aw-ui button.aw-artifact-marker[data-kind="chime"],
.aw-artifact-marker[data-kind="chime"] {
  border-color: var(--aw-accent);
}
.aw-ui button.aw-artifact-marker[data-audible="true"],
.aw-artifact-marker[data-audible="true"] {
  box-shadow: 0 0 0 2px rgb(255 200 114 / 0.52), 0 0 14px rgb(255 200 114 / 0.44), 0 2px 10px rgb(0 0 0 / 0.52);
  animation: aw-chime-pulse 1.8s ease-in-out infinite;
}
@keyframes aw-chime-pulse {
  0%, 100% { box-shadow: 0 0 0 2px rgb(255 200 114 / 0.42), 0 0 10px rgb(255 200 114 / 0.3), 0 2px 10px rgb(0 0 0 / 0.52); }
  50% { box-shadow: 0 0 0 4px rgb(255 200 114 / 0.65), 0 0 18px rgb(255 200 114 / 0.55), 0 2px 10px rgb(0 0 0 / 0.52); }
}
.aw-artifact-marker:focus-visible,
.aw-artifact-open-btn:focus-visible,
.aw-artifact-arrival button:focus-visible,
.aw-artifact-inspector button:focus-visible,
.aw-artifact-kind-btn:focus-visible,
.aw-artifact-submit:focus-visible,
.aw-artifact-cancel:focus-visible,
.aw-artifact-field select:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-artifact-icon,
.aw-artifact-arrow {
  flex: 0 0 auto;
  width: 0.92em;
  height: 0.92em;
  color: var(--aw-accent);
}
.aw-artifact-marker[data-kind="bottle"] .aw-artifact-icon {
  color: #8ce4d2;
}
.aw-artifact-icon[hidden],
.aw-artifact-arrow[hidden] { display: none; }
.aw-artifact-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-artifact-marker-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-artifact-inspector {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
  padding: 0.62em 0.74em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
  max-width: min(24em, calc(100dvw - 24px));
}
.aw-artifact-inspector[hidden] { display: none; }
.aw-artifact-inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-artifact-inspector-kind {
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-artifact-inspector-title {
  margin: 0;
  font-size: 0.96em;
  font-weight: 650;
  color: var(--aw-text);
}
.aw-artifact-inspector-meta {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-artifact-inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-artifact-inspector-actions button {
  min-height: 30px;
  font-size: 0.84em;
}
.aw-artifact-dialog {
  width: min(28em, calc(100dvw - 24px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  padding: 1em 1.12em;
  border-radius: var(--aw-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  color: var(--aw-text);
  box-shadow: 0 18px 48px rgb(0 0 0 / 0.68);
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-artifact-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-artifact-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-artifact-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-artifact-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-artifact-kind-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-ui button.aw-artifact-kind-btn,
.aw-artifact-kind-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.14em;
  padding: 0.5em 0.66em;
  min-height: 44px;
  text-align: left;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-control-bg);
  color: var(--aw-text);
  cursor: pointer;
}
.aw-ui button.aw-artifact-kind-btn[aria-pressed="true"],
.aw-artifact-kind-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
}
.aw-artifact-kind-sub {
  font-size: 0.8em;
  color: var(--aw-dim);
}
.aw-artifact-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-artifact-grid[hidden] { display: none; }
.aw-artifact-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-artifact-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-artifact-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-artifact-preview {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-artifact-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-artifact-status[data-kind="error"] { color: var(--aw-bad); }
.aw-artifact-status[data-kind="info"] { color: var(--aw-good); }
.aw-artifact-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-ui button.aw-artifact-submit,
.aw-artifact-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-artifact-cancel,
.aw-artifact-cancel {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
${progressiveDialogCss('dialog.aw-artifact-dialog')}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-artifact-marker,
  .aw-ui button.aw-artifact-marker[data-audible="true"],
  .aw-artifact-marker,
  .aw-artifact-marker[data-audible="true"],
  dialog.aw-artifact-dialog,
  .aw-artifact-dialog,
  .aw-artifact-dialog::backdrop {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-artifact-inspector,
  .aw-artifact-dialog,
  .aw-artifact-arrival,
  .aw-artifact-preview {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-artifact-marker,
  .aw-artifact-marker,
  .aw-ui button.aw-artifact-marker:hover:not(:disabled),
  .aw-artifact-marker:hover:not(:disabled),
  .aw-ui button.aw-artifact-marker[data-kind="chime"],
  .aw-artifact-marker[data-kind="chime"],
  .aw-ui button.aw-artifact-open-btn,
  .aw-artifact-open-btn,
  .aw-artifact-arrival button,
  .aw-artifact-inspector button,
  .aw-ui button.aw-artifact-kind-btn,
  .aw-ui button.aw-artifact-submit,
  .aw-ui button.aw-artifact-cancel,
  .aw-artifact-kind-btn,
  .aw-artifact-submit,
  .aw-artifact-cancel {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-artifact-marker-label,
  .aw-artifact-marker-dist,
  .aw-artifact-kind-sub {
    color: inherit;
  }
  .aw-ui button.aw-artifact-kind-btn[aria-pressed="true"],
  .aw-artifact-kind-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-artifact-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-artifact-icon,
  .aw-artifact-arrow,
  .aw-artifact-badge,
  .aw-artifact-inspector-kind {
    color: Highlight;
  }
  .aw-ui button.aw-artifact-marker[data-audible="true"],
  .aw-artifact-marker[data-audible="true"] {
    border: 2px solid Highlight;
  }
  .aw-artifact-marker:focus-visible,
  .aw-artifact-open-btn:focus-visible,
  .aw-artifact-arrival button:focus-visible,
  .aw-artifact-inspector button:focus-visible,
  .aw-artifact-kind-btn:focus-visible,
  .aw-artifact-submit:focus-visible,
  .aw-artifact-cancel:focus-visible,
  .aw-artifact-field select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
