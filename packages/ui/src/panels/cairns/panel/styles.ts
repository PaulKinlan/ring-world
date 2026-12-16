// `CAIRNS_CSS` for the Signal Cairns panel: markers, inspector, composer `<dialog>`, Clean View,
// progressive dialog motion, reduced-motion, and `forced-colors: active` rules (no priority overrides).
import { progressiveDialogCss } from '../../../dialog-motion.ts';

export const CAIRNS_CSS = `
.aw-panel.aw-p-cairns {
  width: auto;
  max-width: min(24em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-cairn-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-cairn-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-cairn-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-cairn-arrival {
  font-size: 0.84em;
  color: var(--aw-text);
  padding: 0.34em 0.56em;
  border-radius: var(--aw-control-radius);
  background: rgb(10 13 20 / 0.92);
  border: 1px solid var(--aw-accent);
}
.aw-cairn-arrival[hidden] { display: none; }
.aw-cairn-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-cairn-markers-layer[hidden],
.aw-panel.aw-p-cairns[hidden],
.aw-ui.aw-clean .aw-cairn-markers-layer,
html.aw-clean .aw-cairn-markers-layer,
body.aw-clean .aw-cairn-markers-layer,
body:has(.aw-ui.aw-clean) .aw-cairn-markers-layer,
.aw-clean .aw-cairn-markers-layer,
html.aw-clean .aw-panel.aw-p-cairns,
body.aw-clean .aw-panel.aw-p-cairns,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-cairns,
.aw-ui.aw-clean .aw-panel.aw-p-cairns,
.aw-clean .aw-panel.aw-p-cairns { display: none; }
.aw-ui button.aw-cairn-marker,
.aw-cairn-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.36em;
  max-width: 19em;
  min-height: 28px;
  padding: 0.24em 0.58em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(162 214 255 / 0.68);
  color: var(--aw-text);
  font-size: 0.84em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-cairn-marker:hover:not(:disabled),
.aw-cairn-marker:hover:not(:disabled) {
  background: rgb(16 22 34 / 0.96);
  border-color: var(--aw-accent);
}
.aw-ui button.aw-cairn-marker[hidden],
.aw-cairn-marker[hidden] { display: none; }
.aw-ui button.aw-cairn-marker[data-kind="beacon"],
.aw-cairn-marker[data-kind="beacon"] {
  border-color: var(--aw-accent);
  box-shadow: 0 0 12px rgb(255 200 114 / 0.32), 0 2px 10px rgb(0 0 0 / 0.52);
}
.aw-ui button.aw-cairn-marker:focus-visible,
.aw-cairn-marker:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-cairn-icon,
.aw-cairn-arrow {
  flex: 0 0 auto;
  width: 0.92em;
  height: 0.92em;
  color: var(--aw-accent);
}
.aw-cairn-marker[data-kind="trail"] .aw-cairn-icon {
  color: #9dd4ff;
}
.aw-cairn-icon[hidden],
.aw-cairn-arrow[hidden] { display: none; }
.aw-cairn-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-cairn-marker-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-cairn-inspector {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
  padding: 0.62em 0.74em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
  max-width: min(23em, calc(100dvw - 24px));
}
.aw-cairn-inspector[hidden] { display: none; }
.aw-cairn-inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-cairn-inspector-kind {
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-cairn-inspector-phrase {
  margin: 0;
  font-size: 0.96em;
  font-weight: 650;
  color: var(--aw-text);
}
.aw-cairn-inspector-meta {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-cairn-inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-cairn-inspector-actions button {
  min-height: 30px;
  font-size: 0.84em;
}
.aw-cairn-dialog {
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
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-cairn-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-cairn-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-cairn-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-cairn-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-cairn-kind-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-ui button.aw-cairn-kind-btn,
.aw-cairn-kind-btn {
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
.aw-ui button.aw-cairn-kind-btn[aria-pressed="true"],
.aw-cairn-kind-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
}
.aw-cairn-kind-sub {
  font-size: 0.8em;
  color: var(--aw-dim);
}
.aw-cairn-wheel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-cairn-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-cairn-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-cairn-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-cairn-preview {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-cairn-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-cairn-status[data-kind="error"] {
  color: var(--aw-bad);
}
.aw-cairn-status[data-kind="info"] {
  color: var(--aw-good);
}
.aw-cairn-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-ui button.aw-cairn-submit,
.aw-cairn-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-cairn-cancel,
.aw-cairn-cancel {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
.aw-ui button.aw-cairn-open-btn:focus-visible,
.aw-ui button.aw-cairn-kind-btn:focus-visible,
.aw-ui button.aw-cairn-submit:focus-visible,
.aw-ui button.aw-cairn-cancel:focus-visible,
.aw-cairn-inspector button:focus-visible,
.aw-cairn-field select:focus-visible,
.aw-cairn-open-btn:focus-visible,
.aw-cairn-kind-btn:focus-visible,
.aw-cairn-submit:focus-visible,
.aw-cairn-cancel:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-cairn-dialog')}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-cairn-marker,
  .aw-cairn-marker,
  .aw-cairn-arrow,
  dialog.aw-cairn-dialog,
  .aw-cairn-dialog,
  .aw-cairn-dialog::backdrop {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-cairn-inspector,
  .aw-cairn-dialog,
  .aw-cairn-arrival,
  .aw-cairn-preview {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-cairn-marker,
  .aw-cairn-marker,
  .aw-ui button.aw-cairn-marker:hover:not(:disabled),
  .aw-cairn-marker:hover:not(:disabled),
  .aw-ui button.aw-cairn-marker[data-kind="beacon"],
  .aw-cairn-marker[data-kind="beacon"],
  .aw-ui button.aw-cairn-open-btn,
  .aw-cairn-open-btn,
  .aw-ui button.aw-cairn-kind-btn,
  .aw-ui button.aw-cairn-submit,
  .aw-ui button.aw-cairn-cancel,
  .aw-cairn-inspector button,
  .aw-cairn-kind-btn,
  .aw-cairn-submit,
  .aw-cairn-cancel {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-cairn-marker-label,
  .aw-cairn-marker-dist,
  .aw-cairn-kind-sub {
    color: inherit;
  }
  .aw-ui button.aw-cairn-kind-btn[aria-pressed="true"],
  .aw-cairn-kind-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-cairn-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-cairn-icon,
  .aw-cairn-arrow,
  .aw-cairn-badge,
  .aw-cairn-inspector-kind {
    color: Highlight;
  }
  .aw-cairn-status[data-kind="error"],
  .aw-cairn-status[data-kind="info"] {
    color: CanvasText;
  }
  .aw-ui button.aw-cairn-marker:focus-visible,
  .aw-ui button.aw-cairn-open-btn:focus-visible,
  .aw-ui button.aw-cairn-kind-btn:focus-visible,
  .aw-ui button.aw-cairn-submit:focus-visible,
  .aw-ui button.aw-cairn-cancel:focus-visible,
  .aw-cairn-inspector button:focus-visible,
  .aw-cairn-field select:focus-visible,
  .aw-cairn-open-btn:focus-visible,
  .aw-cairn-marker:focus-visible,
  .aw-cairn-kind-btn:focus-visible,
  .aw-cairn-submit:focus-visible,
  .aw-cairn-cancel:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
