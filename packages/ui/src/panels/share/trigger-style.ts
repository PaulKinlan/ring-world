// Lightweight cold-boot pill stylesheet & ref-counted style upgrade for `panels/share` (#5374).
export const SHARE_STYLE_ID = 'aw-share-style';

// Keep the pill within the desktop corner even when a bookmark count adds width.
export const SHARE_BAR_CSS = `
.aw-p-share .aw-share-bar {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  max-width: 100%;
}
@media (max-width: 560px) {
  .aw-p-share .aw-share-compact-label {
    display: none;
  }
}
@media (max-width: 560px) and (pointer: fine) {
  .aw-ui:not(.aw-phone) .aw-share-bar {
    justify-content: center;
  }
  .aw-ui:not(.aw-phone) .aw-p-share .aw-share-sep,
  .aw-ui:not(.aw-phone) .aw-share-bar > button:first-child svg {
    display: none;
  }
  .aw-ui:not(.aw-phone) .aw-p-share .aw-share-btn {
    padding-inline: 0.4em;
    min-width: 24px;
    min-height: 24px;
  }
}
`;

const SHARE_TRIGGER_CSS = `
.aw-panel.aw-p-share[hidden],
html.aw-clean .aw-panel.aw-p-share,
body.aw-clean .aw-panel.aw-p-share,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-share,
.aw-ui.aw-clean .aw-panel.aw-p-share,
.aw-clean .aw-panel.aw-p-share {
  display: none;
}
${SHARE_BAR_CSS}
.aw-p-share .aw-share-live[aria-pressed="true"] {
  color: #8bf7be;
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
  flex-wrap: wrap;
  gap: 0.4em;
  max-width: 100%;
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
.aw-p-share .aw-bm-drawer[hidden] { display: none; }
.aw-p-share button:focus-visible,
.aw-p-share input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-p-share .aw-share-btn {
    min-width: 44px;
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
  .aw-p-share button,
  .aw-p-share button:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn,
  .aw-ui.aw-phone .aw-sheet-body > .aw-panel.aw-p-share .aw-share-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-share .aw-share-live[aria-pressed="true"],
  .aw-p-share .aw-share-live[aria-pressed="true"]:hover:not(:disabled),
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
