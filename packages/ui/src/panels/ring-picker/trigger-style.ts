// Lightweight trigger stylesheet & ref-counted style upgrade for `panels/ring-picker` (#5374).
export const RING_PICKER_STYLE_ID = 'aw-ring-picker-style';

const RING_PICKER_TRIGGER_CSS = `
.aw-panel.aw-p-ring-picker[hidden],
html.aw-clean .aw-panel.aw-p-ring-picker,
body.aw-clean .aw-panel.aw-p-ring-picker,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-ring-picker,
.aw-ui.aw-clean .aw-panel.aw-p-ring-picker,
.aw-clean .aw-panel.aw-p-ring-picker {
  display: none;
}
.aw-p-ring-picker button:focus-visible,
.aw-p-ring-picker select:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-ring-picker,
  .aw-p-ring-picker * {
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
  .aw-p-ring-picker button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-ring-picker button:focus-visible,
  .aw-p-ring-picker select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<
  Document,
  { node: HTMLStyleElement; refs: number; full: boolean }
>();

export function acquireRingPickerStyle(doc: Document): void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return;
  }
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(RING_PICKER_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = RING_PICKER_STYLE_ID;
  style.textContent = RING_PICKER_TRIGGER_CSS;
  host.append(style);
  styleRefCounts.set(doc, { node: style, refs: 1, full: false });
}

export function upgradeRingPickerStyle(doc: Document, fullCss: string): void {
  const rec = styleRefCounts.get(doc);
  if (rec && !rec.full) {
    rec.full = true;
    rec.node.textContent = fullCss;
  }
}

export function releaseRingPickerStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}
