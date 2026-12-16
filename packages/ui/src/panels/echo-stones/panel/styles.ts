// Procedural Resonance Echo-Stones CSS (`?flags=echo-stones`, task `audio-echo-stones`, #193):
// Co-locates Clean View rules, `#3053`/`#3088` HUD-yield clearance, reduced-motion overrides,
// and `forced-colors: active` styling without `!important`.
import { progressiveDialogCss } from '../../../dialog-motion.ts';

export const ECHO_STONES_CSS = `
.aw-panel.aw-p-echo-stones {
  width: auto;
  max-width: min(26em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.48em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-panel.aw-p-echo-stones[hidden],
.aw-ui.aw-clean .aw-p-echo-stones,
html.aw-clean .aw-p-echo-stones,
body.aw-clean .aw-p-echo-stones,
body:has(.aw-ui.aw-clean) .aw-p-echo-stones,
.aw-clean .aw-p-echo-stones,
.aw-ui.aw-clean .aw-echo-markers-layer,
html.aw-clean .aw-echo-markers-layer,
body.aw-clean .aw-echo-markers-layer,
body:has(.aw-ui.aw-clean) .aw-echo-markers-layer,
.aw-clean .aw-echo-markers-layer {
  display: none;
}
.aw-echo-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-echo-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-echo-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-echo-proximity {
  display: flex;
  flex-direction: column;
  gap: 0.42em;
  padding: 0.56em 0.68em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
}
.aw-echo-proximity[hidden] { display: none; }
.aw-echo-proximity[data-playing="true"] {
  border-color: var(--aw-accent);
}
.aw-echo-prox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  flex-wrap: wrap;
}
.aw-echo-dir {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-echo-meta {
  font-size: 0.82em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-echo-transcript {
  margin: 0;
  font-size: 0.92em;
  font-weight: 600;
  line-height: 1.35;
  color: var(--aw-text);
}
.aw-echo-progress-track {
  height: 3px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.14);
  overflow: hidden;
}
.aw-echo-progress-track[hidden] { display: none; }
.aw-echo-progress-fill {
  height: 100%;
  width: 0%;
  background: var(--aw-accent);
  transition: width 120ms linear;
}
.aw-echo-prox-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.38em;
}
.aw-ui button.aw-echo-play-btn {
  min-height: 30px;
  padding: 0.24em 0.68em;
  font-size: 0.84em;
  font-weight: 650;
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
}
.aw-ui button.aw-echo-policy-btn {
  min-height: 30px;
  padding: 0.24em 0.58em;
  font-size: 0.8em;
}
.aw-ui button.aw-echo-policy-btn[aria-pressed="true"] {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 650;
}
.aw-echo-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-echo-markers-layer[hidden] { display: none; }
.aw-ui button.aw-echo-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.34em;
  max-width: 17em;
  min-height: 28px;
  padding: 0.22em 0.56em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(162 214 255 / 0.7);
  color: var(--aw-text);
  font-size: 0.82em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-echo-marker[hidden] { display: none; }
.aw-ui button.aw-echo-marker[data-playing="true"] {
  border-color: var(--aw-accent);
  box-shadow: 0 0 12px rgb(255 200 114 / 0.4), 0 2px 10px rgb(0 0 0 / 0.52);
}
.aw-ui button.aw-echo-marker:focus-visible,
.aw-ui button.aw-echo-open-btn:focus-visible,
.aw-ui button.aw-echo-play-btn:focus-visible,
.aw-ui button.aw-echo-policy-btn:focus-visible,
.aw-ui button.aw-echo-chip:focus-visible,
.aw-ui button.aw-echo-submit:focus-visible,
.aw-ui button.aw-echo-secondary:focus-visible,
.aw-echo-field select:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-echo-marker-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #9dd4ff;
}
.aw-ui button.aw-echo-marker[data-playing="true"] .aw-echo-marker-dot {
  background: var(--aw-accent);
}
.aw-echo-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-echo-marker-dist {
  flex: 0 0 auto;
  font-size: 0.9em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-echo-dialog {
  width: min(29em, calc(100dvw - 24px));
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
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-echo-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-echo-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-echo-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-echo-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-echo-section {
  display: flex;
  flex-direction: column;
  gap: 0.35em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-echo-section legend {
  font-size: 0.76em;
  font-weight: 650;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
  margin-bottom: 0.14em;
}
.aw-echo-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-ui button.aw-echo-chip {
  min-height: 32px;
  padding: 0.28em 0.64em;
  font-size: 0.84em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-control-bg);
  color: var(--aw-text);
  cursor: pointer;
}
.aw-ui button.aw-echo-chip[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
  font-weight: 650;
}
.aw-echo-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  flex-wrap: wrap;
}
.aw-echo-wheel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-echo-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-echo-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-echo-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-echo-preview-out {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-echo-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-echo-status[data-kind="error"] {
  color: var(--aw-bad);
}
.aw-echo-status[data-kind="info"] {
  color: var(--aw-good);
}
.aw-echo-dialog-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-echo-dialog-actions-right {
  display: flex;
  gap: 0.5em;
}
.aw-ui button.aw-echo-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-echo-secondary {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
${progressiveDialogCss('dialog.aw-echo-dialog', [
  { selector: '.aw-ui button.aw-echo-chip, button.aw-echo-chip', intrinsicHeightPx: 36 },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-echo-marker,
  dialog.aw-echo-dialog,
  .aw-echo-dialog,
  .aw-echo-dialog::backdrop,
  .aw-echo-progress-fill {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-echo-proximity,
  .aw-echo-dialog,
  .aw-echo-preview-out {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-echo-marker,
  button.aw-echo-marker,
  .aw-ui button.aw-echo-open-btn,
  button.aw-echo-open-btn,
  .aw-ui button.aw-echo-play-btn,
  button.aw-echo-play-btn,
  .aw-ui button.aw-echo-policy-btn,
  button.aw-echo-policy-btn,
  .aw-ui button.aw-echo-chip,
  button.aw-echo-chip,
  .aw-ui button.aw-echo-submit,
  button.aw-echo-submit,
  .aw-ui button.aw-echo-secondary,
  button.aw-echo-secondary {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-echo-marker-label,
  .aw-echo-marker-dist {
    color: inherit;
  }
  .aw-ui button.aw-echo-policy-btn[aria-pressed="true"],
  button.aw-echo-policy-btn[aria-pressed="true"],
  .aw-ui button.aw-echo-chip[aria-pressed="true"],
  button.aw-echo-chip[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-echo-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-echo-dir,
  .aw-echo-badge {
    color: Highlight;
  }
  .aw-echo-marker-dot,
  .aw-echo-progress-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-echo-progress-track {
    forced-color-adjust: none;
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-ui button.aw-echo-marker[data-playing="true"],
  .aw-echo-proximity[data-playing="true"] {
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-echo-marker:focus-visible,
  .aw-ui button.aw-echo-open-btn:focus-visible,
  .aw-ui button.aw-echo-play-btn:focus-visible,
  .aw-ui button.aw-echo-policy-btn:focus-visible,
  .aw-ui button.aw-echo-chip:focus-visible,
  .aw-ui button.aw-echo-submit:focus-visible,
  .aw-ui button.aw-echo-secondary:focus-visible,
  button.aw-echo-marker:focus-visible,
  button.aw-echo-open-btn:focus-visible,
  button.aw-echo-play-btn:focus-visible,
  button.aw-echo-policy-btn:focus-visible,
  button.aw-echo-chip:focus-visible,
  button.aw-echo-submit:focus-visible,
  button.aw-echo-secondary:focus-visible,
  .aw-echo-field select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
