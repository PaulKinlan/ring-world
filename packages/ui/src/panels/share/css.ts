// Full CSS stylesheet for `panels/share` including Saved Vistas drawer (#301, #5374, #5796).
export const SHARE_STYLE_ID = 'aw-share-style';

export const SHARE_CSS = `
.aw-panel.aw-p-share[hidden],
html.aw-clean .aw-panel.aw-p-share,
body.aw-clean .aw-panel.aw-p-share,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-share,
.aw-ui.aw-clean .aw-panel.aw-p-share,
.aw-clean .aw-panel.aw-p-share {
  display: none;
}
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) {
  padding: 0.65em 0.8em;
  border-radius: var(--aw-radius);
}
.aw-p-share .aw-share-bar {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  max-width: 100%;
}
.aw-p-share .aw-share-live[aria-pressed="true"] {
  color: #8bf7be;
}
@media (max-width: 560px) {
  .aw-p-share .aw-share-compact-label {
    display: none;
  }
}
.aw-p-share .aw-share-sep {
  width: 1px;
  height: 1.1em;
  background: var(--aw-line);
  flex: none;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-sep,
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-sep {
  display: none;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-bar,
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-bar {
  gap: 0.4em;
}
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn {
  padding: 0.25em 0.65em;
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  background: var(--aw-control-bg);
}
.aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share {
  min-width: 0;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  padding: 0.55em 0.65em;
  border-radius: var(--aw-radius);
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share .aw-share-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 0.4em;
  width: 100%;
  max-width: 100%;
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share .aw-share-sep {
  display: none;
}
.aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn {
  flex: 1 1 auto;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  max-width: 100%;
  padding: 0.35em 0.65em;
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  background: var(--aw-control-bg);
  white-space: normal;
  overflow-wrap: anywhere;
  box-sizing: border-box;
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share .aw-share-compact-label {
  display: inline;
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share .aw-link {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.aw-p-share .aw-bm-drawer {
  margin-top: 0.55em;
  padding-top: 0.5em;
  border-top: 1px solid var(--aw-line);
  width: min(21em, calc(100dvw - 44px));
  max-width: 100%;
  box-sizing: border-box;
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 0.4em;
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share .aw-bm-drawer {
  width: 100%;
  max-width: 100%;
  max-height: none;
  overflow-y: visible;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 328px);
}
.aw-p-share .aw-bm-drawer[hidden] { display: none; }
.aw-p-share .aw-bm-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4em;
  min-width: 0;
}
.aw-p-share .aw-bm-title {
  font-size: 0.82em;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
  min-width: 0;
}
.aw-p-share .aw-bm-export {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3em;
  max-width: 100%;
}
.aw-p-share .aw-bm-form {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 0.35em;
  min-width: 0;
}
.aw-p-share .aw-bm-note {
  flex: 1 1 8em;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  font: inherit;
  color: var(--aw-text);
  background: rgb(0 0 0 / 0.45);
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  padding: 0.25em 0.5em;
}
.aw-p-share .aw-bm-save {
  flex: 0 1 auto;
  max-width: 100%;
  box-sizing: border-box;
}
.aw-p-share .aw-bm-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 190px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-p-share .aw-bm-item {
  display: flex;
  align-items: center;
  gap: 0.25em;
  min-width: 0;
  max-width: 100%;
}
.aw-p-share .aw-bm-jump {
  flex: 1;
  min-width: 0;
  text-align: left;
  padding: 0.26em 0.48em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-p-share .aw-bm-del {
  flex: none;
  min-width: 26px;
  padding: 0.2em 0.45em;
}
.aw-ui.aw-phone .aw-sheet-body .aw-p-share :is(.aw-bm-md, .aw-bm-json, .aw-bm-save, .aw-bm-del, .aw-bm-jump) {
  min-width: 44px;
  min-height: 44px;
  box-sizing: border-box;
}
.aw-p-share .aw-bm-empty {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-p-share button:focus-visible,
.aw-p-share input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-p-share .aw-share-btn,
  .aw-p-share .aw-bm-md,
  .aw-p-share .aw-bm-json,
  .aw-p-share .aw-bm-save,
  .aw-p-share .aw-bm-jump,
  .aw-p-share .aw-bm-del {
    min-width: 44px;
    min-height: 44px;
  }
  .aw-p-share .aw-bm-note {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-share,
  .aw-p-share * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])),
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share,
  .aw-p-share .aw-bm-drawer {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-share button,
  .aw-p-share button:hover:not(:disabled),
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn,
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn,
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-share .aw-bm-toggle[aria-expanded="true"],
  .aw-p-share .aw-bm-toggle[aria-expanded="true"]:hover:not(:disabled),
  .aw-p-share .aw-share-live[aria-pressed="true"],
  .aw-p-share .aw-share-live[aria-pressed="true"]:hover:not(:disabled),
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn.aw-bm-toggle[aria-expanded="true"],
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn.aw-bm-toggle[aria-expanded="true"],
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn.aw-bm-toggle[aria-expanded="true"]:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn.aw-share-live[aria-pressed="true"],
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn.aw-share-live[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-share button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-share input.aw-link,
  .aw-p-share input.aw-bm-note {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-share input.aw-link::placeholder,
  .aw-p-share input.aw-bm-note::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-p-share button:focus-visible,
  .aw-p-share input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
