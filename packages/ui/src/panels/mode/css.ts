export const MODE_CSS = `
.aw-panel.aw-p-mode {
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-panel.aw-p-mode[hidden],
html.aw-clean .aw-panel.aw-p-mode,
body.aw-clean .aw-panel.aw-p-mode,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mode,
.aw-ui.aw-clean .aw-panel.aw-p-mode,
.aw-clean .aw-panel.aw-p-mode {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-mode,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-mode {
  max-height: calc(100dvh - 328px);
}
.aw-p-mode .aw-key-peek {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  max-width: min(26em, calc(100dvw - 48px));
  padding-block: .4em;
  font-size: .88em;
  pointer-events: none;
}
.aw-key-peek span { white-space: nowrap }
.aw-key-peek kbd {
  display:inline-block;
  padding: 1px 5px;
  border: 1px solid var(--aw-control-line);
  border-radius: 4px;
  background: var(--aw-control-bg);
  font: inherit;
  font-weight: 650;
}
.aw-p-mode .aw-fly-hint {
  margin: 0.22em 0 0;
  font-size: 0.76em;
  line-height: 1.32;
  color: var(--aw-dim);
}
.aw-p-mode button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-mode,
  .aw-p-mode * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-mode {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-mode .aw-mode-readout,
  .aw-p-mode .aw-fly-label,
  .aw-p-mode .aw-fly-hint {
    color: CanvasText;
  }
  .aw-p-mode button,
  .aw-p-mode button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-mode button[aria-pressed="true"],
  .aw-p-mode button[aria-pressed="true"]:hover:not(:disabled),
  .aw-p-mode button[aria-checked="true"],
  .aw-p-mode button[aria-checked="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-mode button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-mode button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
