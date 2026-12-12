// Lightweight cold-boot pill stylesheet & ref-counted style upgrade for `panels/share` (#5374).
export const SHARE_STYLE_ID = 'aw-share-style';

const SHARE_TRIGGER_CSS = `
.aw-panel.aw-p-share[hidden],
html.aw-clean .aw-panel.aw-p-share,
body.aw-clean .aw-panel.aw-p-share,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-share,
.aw-ui.aw-clean .aw-panel.aw-p-share,
.aw-clean .aw-panel.aw-p-share {
  display: none;
}
.aw-p-share .aw-share-bar {
  display: inline-flex;
  align-items: center;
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
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-sep {
  display: none;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-bar {
  gap: 0.4em;
}
.aw-p-share .aw-bm-drawer[hidden] { display: none; }
.aw-p-share button:focus-visible,
.aw-p-share input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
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
  .aw-p-share button,
  .aw-p-share button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-share .aw-share-live[aria-pressed="true"],
  .aw-p-share .aw-share-live[aria-pressed="true"]:hover:not(:disabled) {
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
  .aw-p-share input.aw-link {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-share button:focus-visible,
  .aw-p-share input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<
  Document,
  { node: HTMLStyleElement; refs: number; full: boolean }
>();

export function acquireShareStyle(doc: Document): void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return;
  }
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(SHARE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SHARE_STYLE_ID;
  style.textContent = SHARE_TRIGGER_CSS;
  host.append(style);
  styleRefCounts.set(doc, { node: style, refs: 1, full: false });
}

export function upgradeShareStyle(doc: Document, fullCss: string): void {
  const rec = styleRefCounts.get(doc);
  if (rec && !rec.full) {
    rec.full = true;
    rec.node.textContent = fullCss;
  }
}

export function releaseShareStyle(doc: Document): void {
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
