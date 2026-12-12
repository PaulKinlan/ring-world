// Full CSS stylesheet for `panels/ring-picker` (#5374, lazy-upgraded on expand / Tour / Orrery).
export const RING_PICKER_STYLE_ID = 'aw-ring-picker-style';

export const RING_PICKER_CSS = `
.aw-panel.aw-p-ring-picker[hidden],
html.aw-clean .aw-panel.aw-p-ring-picker,
body.aw-clean .aw-panel.aw-p-ring-picker,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-ring-picker,
.aw-ui.aw-clean .aw-panel.aw-p-ring-picker,
.aw-clean .aw-panel.aw-p-ring-picker {
  display: none;
}
.aw-p-ring-picker .aw-keep-view-row {
  gap: 0.35em;
  align-items: center;
}
.aw-p-ring-picker .aw-keep-view-row[hidden] {
  display: none;
}
.aw-p-ring-picker .aw-habitat-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35em;
  margin-top: 0.35em;
}
.aw-p-ring-picker .aw-habitat-row[hidden] {
  display: none;
}
.aw-p-ring-picker .aw-habitat-label {
  font-size: 0.85em;
  opacity: 0.85;
  margin-right: 0.15em;
}
.aw-p-ring-picker button.aw-habitat-btn {
  padding: 0.16em 0.55em;
  min-height: 24px;
  font-size: 0.82em;
}
.aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"] {
  background: var(--aw-accent);
  color: #0d111a;
  border-color: var(--aw-accent);
  font-weight: 700;
}
.aw-p-ring-picker input.aw-keep-view {
  -webkit-appearance: none;
  appearance: none;
  position: relative;
  flex: 0 0 auto;
  display: inline-grid;
  place-content: center;
  width: max(24px, 1.85em);
  height: max(24px, 1.85em);
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
}
.aw-p-ring-picker input.aw-keep-view::before {
  content: "";
  width: 14px;
  height: 14px;
  border-radius: 4px;
  background: var(--aw-control-bg);
  border: 1px solid var(--aw-control-line);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.aw-p-ring-picker input.aw-keep-view:hover:not(:disabled)::before {
  background: var(--aw-control-hover);
  border-color: rgb(255 255 255 / 0.42);
}
.aw-p-ring-picker input.aw-keep-view:checked::before {
  background: var(--aw-accent);
  border-color: var(--aw-accent);
}
.aw-p-ring-picker input.aw-keep-view:checked::after {
  content: "";
  position: absolute;
  width: 4.5px;
  height: 8.5px;
  border-right: 2px solid #0d111a;
  border-bottom: 2px solid #0d111a;
  transform: translateY(-1px) rotate(45deg);
}
.aw-p-ring-picker button:focus-visible,
.aw-p-ring-picker select:focus-visible,
.aw-p-ring-picker input.aw-keep-view:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@supports (reading-flow: flex-visual) {
  .aw-p-ring-picker .aw-habitat-row {
    reading-flow: flex-visual;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-p-ring-picker button.aw-habitat-btn {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"] {
    color: contrast-color(#ffc872);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-ring-picker,
  .aw-p-ring-picker *,
  .aw-p-ring-picker input.aw-keep-view::before {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-ring-picker {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-ring-picker button,
  .aw-p-ring-picker button:hover:not(:disabled),
  .aw-p-ring-picker button.aw-habitat-btn,
  .aw-p-ring-picker button.aw-habitat-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-ring-picker select {
    forced-color-adjust: auto;
    border: 1px solid FieldText;
    background: Field;
    color: FieldText;
  }
  .aw-p-ring-picker button[aria-pressed="true"],
  .aw-p-ring-picker button[aria-pressed="true"]:hover:not(:disabled),
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"],
  .aw-p-ring-picker button.aw-habitat-btn[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-ring-picker button:disabled,
  .aw-p-ring-picker select:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-ring-picker input.aw-keep-view::before,
  .aw-p-ring-picker input.aw-keep-view:hover:not(:disabled)::before {
    background: Canvas;
    border-color: ButtonText;
  }
  .aw-p-ring-picker input.aw-keep-view:checked::before {
    background: Highlight;
    border-color: Highlight;
  }
  .aw-p-ring-picker input.aw-keep-view:checked::after {
    border-color: HighlightText;
  }
  .aw-p-ring-picker button:focus-visible,
  .aw-p-ring-picker select:focus-visible,
  .aw-p-ring-picker input.aw-keep-view:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
