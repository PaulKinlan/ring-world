// Full CSS stylesheet for Command & Tool Dock modal dialog (`?flags=ui-tool-dock`, lazy-upgraded on open).
import { progressiveDialogCss } from '../../dialog-motion.ts';

export const TOOL_DOCK_CSS = `
.aw-panel.aw-p-tool-dock {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-tool-dock[hidden],
html.aw-clean .aw-panel.aw-p-tool-dock,
body.aw-clean .aw-panel.aw-p-tool-dock,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-tool-dock,
.aw-ui.aw-clean .aw-panel.aw-p-tool-dock,
.aw-clean .aw-panel.aw-p-tool-dock,
html.aw-clean dialog.aw-tooldock-dialog,
body.aw-clean dialog.aw-tooldock-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-tooldock-dialog,
.aw-ui.aw-clean dialog.aw-tooldock-dialog,
.aw-clean dialog.aw-tooldock-dialog {
  display: none;
}
.aw-ui button.aw-tooldock-open,
button.aw-tooldock-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: 32px;
  padding: 0.36em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #101726;
  color: #f4f7fc;
  font-size: 0.85em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-tooldock-open:hover:not(:disabled),
button.aw-tooldock-open:hover:not(:disabled) {
  background: #1a253a;
  border-color: #c2f0ff;
}
dialog.aw-tooldock-dialog {
  box-sizing: border-box;
  width: min(36rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 36px);
  margin: auto;
  padding: 0.95rem 1.1rem;
  border-radius: 0.85em;
  border: 1px solid var(--aw-control-line);
  background: #0d1320;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
  font-size: calc(0.86rem * clamp(0.75, var(--aw-scale, 1), 2));
}
dialog.aw-tooldock-dialog[open] {
  display: flex;
  flex-direction: column;
}
/* dialog.aw-tooldock-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills. */
dialog.aw-tooldock-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-tooldock-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.65rem;
}
.aw-tooldock-close { flex: none; }
.aw-tooldock-head .aw-tooldock-title {
  margin: 0;
  font-size: 1.08em;
  line-height: 1.2;
  letter-spacing: 0.01em;
  text-transform: none;
  color: var(--aw-text);
  overflow-wrap: anywhere;
}
.aw-tooldock-position {
  margin-inline-start: auto;
  white-space: nowrap;
  font-size: max(0.86em, 0.6875rem);
  color: var(--aw-dim);
}
.aw-tooldock-search {
  flex: none;
  box-sizing: border-box;
  width: 100%;
  min-height: 36px;
  margin-bottom: 1rem;
  padding: 0.45rem 0.7rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.94em;
}
.aw-tooldock-search::placeholder {
  color: #9db0cb;
}
/* Only results scroll. Leave room for the focus outline on all four edges. */
.aw-tooldock-list {
  min-height: 44px;
  overflow-y: auto;
  overscroll-behavior: contain;
  margin: -5px;
  padding: 5px;
  scroll-padding: 5px;
}
.aw-tooldock-group + .aw-tooldock-group { margin-top: 0.65rem; }
.aw-tooldock-group {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.aw-tooldock-group-title {
  margin: 0;
  font-size: max(0.8em, 0.6875rem);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #a9bed9;
}
.aw-ui button.aw-tooldock-item,
button.aw-tooldock-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.45rem 0.65rem;
  width: 100%;
  min-height: 44px;
  padding: 0.45rem 0.65rem;
  text-align: start;
  border-radius: 0.5em;
  border: 1px solid rgb(255 255 255 / 0.12);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-tooldock-item:hover:not(:disabled),
button.aw-tooldock-item:hover:not(:disabled) {
  background: var(--aw-control-hover);
}
.aw-ui button.aw-tooldock-item[data-selected="true"],
button.aw-tooldock-item[data-selected="true"] {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  box-shadow: inset 4px 0 var(--aw-accent);
}
.aw-tooldock-item-meta kbd {
  overflow-wrap: anywhere;
  font-size: max(0.84em, 0.6875rem);
  color: var(--aw-dim);
}
.aw-tooldock-item-main {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
  flex: 1 1 13rem;
}
.aw-tooldock-item-label {
  font-weight: 600;
  color: #f4f7fc;
  overflow-wrap: anywhere;
}
.aw-tooldock-item-desc {
  font-size: 0.82em;
  color: #c2d2e8;
  overflow-wrap: anywhere;
}
.aw-tooldock-item-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  max-width: 100%;
  flex: 0 0 auto;
}
.aw-tooldock-badge {
  padding: 0.14em 0.52em;
  border-radius: 999px;
  font-size: max(0.8em, 0.6875rem);
  font-weight: 600;
  background: #1d2a42;
  color: #c7e8ff;
  border: 1px solid #4d7ea8;
}
.aw-tooldock-badge[data-active="true"] {
  background: var(--aw-accent);
  color: #0a0d14;
  border-color: var(--aw-accent);
}
.aw-tooldock-empty {
  margin: 0.5rem 0;
  padding: 0.9rem;
  text-align: center;
  color: #c2d2e8;
  border: 1px dashed #486285;
  border-radius: 0.5em;
}
.aw-ui button.aw-tooldock-open:focus-visible,
.aw-ui button.aw-tooldock-item:focus-visible,
.aw-tooldock-dialog button:focus-visible,
.aw-tooldock-search:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
@media (max-width: 520px) {
  .aw-tooldock-position { display: none; }
  .aw-tooldock-head .aw-tooldock-title { font-size: 1em; }
  .aw-ui button.aw-tooldock-close { padding-inline: 0.5em; }
  dialog.aw-tooldock-dialog {
    width: calc(100dvw - 16px);
    padding: 0.75rem 0.85rem;
  }
  .aw-ui button.aw-tooldock-item,
  button.aw-tooldock-item {
    align-items: flex-start;
  }
  .aw-tooldock-item-meta {
    width: 100%;
    justify-content: flex-end;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-tooldock-open,
  button.aw-tooldock-open,
  .aw-ui button.aw-tooldock-close,
  button.aw-tooldock-close,
  .aw-tooldock-search {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-tooldock-dialog {
    width: min(36rem, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
${
  /*#__PURE__*/ progressiveDialogCss('dialog.aw-tooldock-dialog', [
    // Lay out wrapped buttons together. Per-row height estimates move the selected
    // button out of view when its neighbours become visible after a keyboard jump.
    { selector: '.aw-tooldock-group', intrinsicHeightPx: 400 },
  ])
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-tool-dock,
  .aw-p-tool-dock *,
  dialog.aw-tooldock-dialog,
  dialog.aw-tooldock-dialog * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-tooldock-dialog,
  .aw-tooldock-empty {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-ui button.aw-tooldock-open,
  .aw-ui button.aw-tooldock-open:hover:not(:disabled),
  button.aw-tooldock-open,
  button.aw-tooldock-open:hover:not(:disabled),
  .aw-ui button.aw-tooldock-item,
  .aw-ui button.aw-tooldock-item:hover:not(:disabled),
  button.aw-tooldock-item,
  button.aw-tooldock-item:hover:not(:disabled),
  .aw-tooldock-dialog button,
  .aw-tooldock-dialog button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-tooldock-item[data-selected="true"],
  .aw-ui button.aw-tooldock-item[data-selected="true"]:hover:not(:disabled),
  button.aw-tooldock-item[data-selected="true"],
  button.aw-tooldock-item[data-selected="true"]:hover:not(:disabled),
  .aw-tooldock-badge[data-active="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-tooldock-badge {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-tooldock-item-meta kbd,
  .aw-tooldock-item-label,
  .aw-tooldock-item-desc {
    color: inherit;
  }
  .aw-ui button.aw-tooldock-open:disabled,
  button.aw-tooldock-open:disabled,
  .aw-ui button.aw-tooldock-item:disabled,
  button.aw-tooldock-item:disabled,
  .aw-tooldock-dialog button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-tooldock-search {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-tooldock-search::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-tooldock-open:focus-visible,
  .aw-ui button.aw-tooldock-item:focus-visible,
  .aw-tooldock-dialog button:focus-visible,
  .aw-tooldock-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
