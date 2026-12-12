// Lightweight trigger stylesheet & ref-counted style upgrade for `panels/tool-dock` (#5374).
import { TOOL_DOCK_STYLE_ID } from './types.ts';

const TOOL_DOCK_TRIGGER_CSS = `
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
.aw-ui button.aw-tooldock-open:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-ui button.aw-tooldock-open,
  button.aw-tooldock-open {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-tool-dock,
  .aw-p-tool-dock * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-ui button.aw-tooldock-open,
  .aw-ui button.aw-tooldock-open:hover:not(:disabled),
  button.aw-tooldock-open,
  button.aw-tooldock-open:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-tooldock-open:disabled,
  button.aw-tooldock-open:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-tooldock-open:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<
  Document,
  { node: HTMLStyleElement; refs: number; full: boolean }
>();

/** Installs the lightweight trigger stylesheet once per active tool-dock instance on `doc`. */
export function acquireToolDockStyle(doc: Document): void {
  const existing = styleUsersByDoc.get(doc);
  if (existing) {
    existing.refs += 1;
    const host = doc.head ?? doc.documentElement;
    if (host && !existing.node.isConnected) host.append(existing.node);
    return;
  }
  const host = doc.head ?? doc.documentElement;
  const style = doc.createElement('style');
  style.id = TOOL_DOCK_STYLE_ID;
  style.textContent = TOOL_DOCK_TRIGGER_CSS;
  host?.append(style);
  styleUsersByDoc.set(doc, { node: style, refs: 1, full: false });
}

/** Upgrades the active `<style>` element on `doc` to the full dialog stylesheet once. */
export function upgradeToolDockStyle(doc: Document, fullCss: string): void {
  const rec = styleUsersByDoc.get(doc);
  if (rec && !rec.full) {
    rec.full = true;
    rec.node.textContent = fullCss;
  }
}

/** Releases one active tool-dock stylesheet reference and removes the `<style>` when unused. */
export function releaseToolDockStyle(doc: Document): void {
  const rec = styleUsersByDoc.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleUsersByDoc.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}
