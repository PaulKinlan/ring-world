// Lightweight cold-boot trigger stylesheet & ref-counted upgrade for `panels/options` (#5374).
import { OPTIONS_STYLE_ID } from './guards.ts';

const OPTIONS_TRIGGER_CSS = `
.aw-panel.aw-p-options {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-options[hidden],
html.aw-clean .aw-panel.aw-p-options,
body.aw-clean .aw-panel.aw-p-options,
.aw-clean .aw-panel.aw-p-options,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-options,
html.aw-clean dialog.aw-opt-dialog,
body.aw-clean dialog.aw-opt-dialog,
.aw-clean dialog.aw-opt-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-opt-dialog {
  display: none;
}
.aw-ui button.aw-opt-trigger,
button.aw-opt-trigger {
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
.aw-ui button.aw-opt-trigger:hover:not(:disabled),
button.aw-opt-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-opt-trigger:focus-visible,
button.aw-opt-trigger:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-opt-glyph {
  font-size: 1em;
  line-height: 1;
}
@media (pointer: coarse) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-opt-glyph {
    color: CanvasText;
  }
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-opt-trigger:hover:not(:disabled),
  button.aw-opt-trigger:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-opt-trigger:disabled,
  button.aw-opt-trigger:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-opt-trigger:focus-visible,
  button.aw-opt-trigger:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<
  Document,
  { node: HTMLStyleElement; refs: number; full: boolean }
>();

export function acquireOptionsTriggerStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseOptionsStyle(doc);
  }
  const style = doc.createElement('style');
  style.id = OPTIONS_STYLE_ID;
  style.textContent = OPTIONS_TRIGGER_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1, full: false });
  return () => releaseOptionsStyle(doc);
}

export function upgradeOptionsStyle(doc: Document, fullCss: string): void {
  const rec = styleRefCounts.get(doc);
  if (rec && !rec.full) {
    rec.full = true;
    rec.node.textContent = fullCss;
  }
}

function releaseOptionsStyle(doc: Document): void {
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
