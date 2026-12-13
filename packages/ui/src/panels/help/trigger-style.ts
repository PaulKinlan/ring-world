// Lightweight cold-boot trigger stylesheet & ref-counted style upgrade for `panels/help` (#5374).
import { HELP_STYLE_ID } from './guards.ts';

const HELP_TRIGGER_CSS = `
.aw-panel.aw-p-help {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-help[hidden],
html.aw-clean .aw-panel.aw-p-help,
body.aw-clean .aw-panel.aw-p-help,
.aw-clean .aw-panel.aw-p-help,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-help,
html.aw-clean dialog.aw-help-dialog,
body.aw-clean dialog.aw-help-dialog,
.aw-clean dialog.aw-help-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-help-dialog {
  display: none;
}
.aw-ui button.aw-help-trigger,
button.aw-help-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4em;
  min-width: 32px;
  min-height: 32px;
  padding: 0.34em 0.78em;
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  border-radius: 999px;
  background: #141b2a;
  color: #f4f7fc;
  font: 600 0.88em/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-help-trigger:hover:not(:disabled),
button.aw-help-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-help-trigger:focus-visible,
button.aw-help-trigger:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-help-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35em;
  height: 1.35em;
  border-radius: 50%;
  background: #25334d;
  color: #f8fafc;
  font-weight: 700;
  font-size: 0.92em;
}
@media (pointer: coarse) {
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-help-trigger {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-help-glyph { color: CanvasText; }
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-help-trigger:hover:not(:disabled),
  button.aw-help-trigger:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-help-trigger:disabled,
  button.aw-help-trigger:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-help-trigger:focus-visible,
  button.aw-help-trigger:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<
  Document,
  { node: HTMLStyleElement; refs: number; full: boolean }
>();

export function acquireHelpTriggerStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseHelpStyle(doc);
  }
  const style = doc.createElement('style');
  style.id = HELP_STYLE_ID;
  style.textContent = HELP_TRIGGER_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1, full: false });
  return () => releaseHelpStyle(doc);
}

export function upgradeHelpStyle(doc: Document, fullCss: string): void {
  const rec = styleRefCounts.get(doc);
  if (rec && !rec.full) {
    rec.full = true;
    rec.node.textContent = fullCss;
  }
}

function releaseHelpStyle(doc: Document): void {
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
