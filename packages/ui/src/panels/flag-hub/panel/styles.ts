// Flag Explorer CSS (`?flags=flag-hub`, #1414): Clean View, HUD yield, progressive dialog motion,
// reduced motion and forced colors. `FLAG_HUB_CSS` is byte-identical to the pre-split template.
import { progressiveDialogCss } from '../../../dialog-motion.ts';
import { FLAG_HUB_CSS_BASE } from './styles-base.ts';

export const FLAG_HUB_CSS = `${FLAG_HUB_CSS_BASE}.aw-flaghub-wb-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-flaghub-wb-name {
  font-size: 0.86em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-flaghub-wb-pkg {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.42em;
  border-radius: 999px;
  border: 1px solid #5d7ea8;
  background: #0e1420;
  color: #bae6fd;
}
.aw-flaghub-wb-desc {
  font-size: 0.76em;
  line-height: 1.3;
  color: #d1def0;
}
.aw-flaghub-controls-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  margin-bottom: 0.45rem;
}
.aw-flaghub-controls-summary {
  font-size: 0.78em;
  color: #d1def0;
}
.aw-ui button.aw-flaghub-ctrl-filter,
button.aw-flaghub-ctrl-filter {
  padding: 0.28em 0.6em;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  background-color: #1a2438;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"],
button.aw-flaghub-ctrl-filter[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-flaghub-controls-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: 0.42rem;
}
.aw-flaghub-ctrl {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.22rem;
  padding: 0.48rem 0.6rem;
  border-radius: 0.5em;
  border: 1px solid #485f85;
  background: #131b2b;
  background-color: #131b2b;
  color: #f4f7fc;
}
.aw-flaghub-ctrl[data-active="true"] {
  border-color: #8ce3ff;
  background: #163a52;
  background-color: #163a52;
  color: #f8fcff;
}
.aw-flaghub-ctrl[hidden] {
  display: none;
}
.aw-flaghub-ctrl-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-flaghub-kbd {
  display: inline-block;
  padding: 0.1em 0.42em;
  border-radius: 0.35em;
  border: 1px solid #6b89b5;
  background: #0b101b;
  color: #f4f7fc;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78em;
  font-weight: 700;
}
.aw-flaghub-ctrl-badge {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.42em;
  border-radius: 999px;
  border: 1px solid #5b7196;
  background: #0e1420;
  color: #d1def0;
}
.aw-flaghub-ctrl[data-control-kind="core"] .aw-flaghub-ctrl-badge {
  border-color: #75b4de;
  background: #141f32;
  color: #bae6fd;
}
.aw-flaghub-ctrl[data-active="true"][data-control-kind="flag"] .aw-flaghub-ctrl-badge {
  border-color: #8ce3ff;
  background: #0b2435;
  color: #bbf7d0;
}
.aw-flaghub-ctrl-action {
  font-size: 0.85em;
  font-weight: 700;
  color: inherit;
}
.aw-flaghub-ctrl-desc {
  font-size: 0.76em;
  line-height: 1.3;
  color: #d1def0;
}
.aw-ui button.aw-flaghub-open:focus-visible,
.aw-ui button.aw-flaghub-close:focus-visible,
.aw-ui button.aw-flaghub-clear:focus-visible,
.aw-ui button.aw-flaghub-keep:focus-visible,
.aw-ui button.aw-flaghub-ctrl-filter:focus-visible,
.aw-ui button.aw-flaghub-preset:focus-visible,
.aw-ui button.aw-flaghub-chip:focus-visible,
button.aw-flaghub-open:focus-visible,
button.aw-flaghub-close:focus-visible,
button.aw-flaghub-clear:focus-visible,
button.aw-flaghub-keep:focus-visible,
button.aw-flaghub-ctrl-filter:focus-visible,
button.aw-flaghub-preset:focus-visible,
button.aw-flaghub-chip:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-flaghub-dialog', [
  { selector: '.aw-flaghub-preset', intrinsicHeightPx: 58 },
  { selector: '.aw-flaghub-chip:not([data-search-hidden="true"])', intrinsicHeightPx: 64 },
  { selector: '.aw-flaghub-ctrl:not([hidden])', intrinsicHeightPx: 72 },
  { selector: 'a.aw-flaghub-wb', intrinsicHeightPx: 64 },
])}
@media (forced-colors: active) {
  dialog.aw-flaghub-dialog,
  .aw-flaghub-group,
  .aw-flaghub-query {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui button.aw-flaghub-open,
  .aw-ui button.aw-flaghub-open:hover:not(:disabled),
  .aw-ui button.aw-flaghub-close,
  .aw-ui button.aw-flaghub-close:hover:not(:disabled),
  .aw-ui button.aw-flaghub-clear,
  .aw-ui button.aw-flaghub-clear:hover:not(:disabled),
  .aw-ui button.aw-flaghub-keep,
  .aw-ui button.aw-flaghub-keep:hover:not(:disabled),
  .aw-ui button.aw-flaghub-ctrl-filter,
  .aw-ui button.aw-flaghub-ctrl-filter:hover:not(:disabled),
  .aw-ui button.aw-flaghub-preset,
  .aw-ui button.aw-flaghub-preset:hover:not(:disabled),
  .aw-ui button.aw-flaghub-chip,
  .aw-ui button.aw-flaghub-chip:hover:not(:disabled),
  button.aw-flaghub-open,
  button.aw-flaghub-open:hover:not(:disabled),
  button.aw-flaghub-close,
  button.aw-flaghub-close:hover:not(:disabled),
  button.aw-flaghub-clear,
  button.aw-flaghub-clear:hover:not(:disabled),
  button.aw-flaghub-keep,
  button.aw-flaghub-keep:hover:not(:disabled),
  button.aw-flaghub-ctrl-filter,
  button.aw-flaghub-ctrl-filter:hover:not(:disabled),
  button.aw-flaghub-preset,
  button.aw-flaghub-preset:hover:not(:disabled),
  button.aw-flaghub-chip,
  button.aw-flaghub-chip:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ui a.aw-flaghub-wb,
  .aw-ui a.aw-flaghub-wb:hover,
  a.aw-flaghub-wb,
  a.aw-flaghub-wb:hover {
    forced-color-adjust: auto;
    border: 2px solid LinkText;
    background: Canvas;
    color: LinkText;
  }
  .aw-flaghub-wb-name,
  .aw-flaghub-wb-pkg,
  .aw-flaghub-wb-desc,
  .aw-flaghub-preset-desc,
  .aw-flaghub-chip-desc {
    color: inherit;
  }
  .aw-flaghub-wb-pkg {
    background: Canvas;
    border-color: LinkText;
  }
  .aw-flaghub-ctrl,
  .aw-flaghub-kbd,
  .aw-flaghub-ctrl-badge,
  .aw-flaghub-ctrl[data-control-kind="core"] .aw-flaghub-ctrl-badge,
  .aw-flaghub-ctrl[data-active="true"][data-control-kind="flag"] .aw-flaghub-ctrl-badge {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-flaghub-ctrl[data-active="true"] {
    border: 2px solid Highlight;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui button.aw-flaghub-preset[aria-pressed="true"],
  .aw-ui button.aw-flaghub-preset[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"],
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-keep[aria-pressed="true"],
  .aw-ui button.aw-flaghub-keep[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"],
  .aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-preset[aria-pressed="true"],
  button.aw-flaghub-preset[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-chip[aria-pressed="true"],
  button.aw-flaghub-chip[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-keep[aria-pressed="true"],
  button.aw-flaghub-keep[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-ctrl-filter[aria-pressed="true"],
  button.aw-flaghub-ctrl-filter[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-flaghub-chip-state {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"] .aw-flaghub-chip-state,
  button.aw-flaghub-chip[aria-pressed="true"] .aw-flaghub-chip-state {
    background: Highlight;
    color: HighlightText;
    border-color: HighlightText;
  }
  .aw-ui button.aw-flaghub-open:disabled,
  .aw-ui button.aw-flaghub-close:disabled,
  .aw-ui button.aw-flaghub-clear:disabled,
  .aw-ui button.aw-flaghub-keep:disabled,
  .aw-ui button.aw-flaghub-ctrl-filter:disabled,
  .aw-ui button.aw-flaghub-preset:disabled,
  .aw-ui button.aw-flaghub-chip:disabled,
  button.aw-flaghub-open:disabled,
  button.aw-flaghub-close:disabled,
  button.aw-flaghub-clear:disabled,
  button.aw-flaghub-keep:disabled,
  button.aw-flaghub-ctrl-filter:disabled,
  button.aw-flaghub-preset:disabled,
  button.aw-flaghub-chip:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-flaghub-open:focus-visible,
  .aw-ui button.aw-flaghub-close:focus-visible,
  .aw-ui button.aw-flaghub-clear:focus-visible,
  .aw-ui button.aw-flaghub-keep:focus-visible,
  .aw-ui button.aw-flaghub-ctrl-filter:focus-visible,
  .aw-ui button.aw-flaghub-preset:focus-visible,
  .aw-ui button.aw-flaghub-chip:focus-visible,
  .aw-ui a.aw-flaghub-wb:focus-visible,
  button.aw-flaghub-open:focus-visible,
  button.aw-flaghub-close:focus-visible,
  button.aw-flaghub-clear:focus-visible,
  button.aw-flaghub-keep:focus-visible,
  button.aw-flaghub-ctrl-filter:focus-visible,
  button.aw-flaghub-preset:focus-visible,
  button.aw-flaghub-chip:focus-visible,
  a.aw-flaghub-wb:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-flag-hub,
  .aw-panel.aw-p-flag-hub *,
  dialog.aw-flaghub-dialog,
  dialog.aw-flaghub-dialog * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
`;
