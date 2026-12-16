import { progressiveDialogCss } from '../../../dialog-motion.ts';
import { WORLD_LAB_BASE_CSS } from './styles-base.ts';

export const WORLD_LAB_PANEL_ID = 'world-lab';
export const WORLD_LAB_STYLE_ID = 'aw-world-lab-style';

export const WORLD_LAB_CSS = `${WORLD_LAB_BASE_CSS}
${progressiveDialogCss('dialog.aw-worldlab-dialog', [
  { selector: '.aw-worldlab-card', intrinsicHeightPx: 84 },
  { selector: '.aw-worldlab-showcase-item:not([hidden])', intrinsicHeightPx: 68 },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-p-world-lab,
  .aw-p-world-lab *,
  dialog.aw-worldlab-dialog,
  dialog.aw-worldlab-dialog * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-worldlab-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-worldlab-physics,
  .aw-worldlab-url,
  .aw-worldlab-cat-badge,
  .aw-worldlab-switch-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-worldlab-title,
  .aw-worldlab-sub,
  .aw-worldlab-label,
  .aw-worldlab-showcase-count,
  .aw-worldlab-showcase-empty,
  .aw-worldlab-note,
  .aw-worldlab-metric-k,
  .aw-worldlab-metric-v,
  .aw-worldlab-copy-status {
    color: CanvasText;
  }
  .aw-ui button.aw-worldlab-open,
  button.aw-worldlab-open,
  .aw-ui button.aw-worldlab-open:hover:not(:disabled),
  button.aw-worldlab-open:hover:not(:disabled),
  .aw-ui button.aw-worldlab-search-clear,
  button.aw-worldlab-search-clear,
  .aw-ui button.aw-worldlab-cat-filter,
  button.aw-worldlab-cat-filter,
  .aw-ui button.aw-worldlab-showcase,
  button.aw-worldlab-showcase,
  .aw-ui button.aw-worldlab-showcase-copy,
  button.aw-worldlab-showcase-copy,
  .aw-ui button.aw-worldlab-showcase-copy:hover,
  button.aw-worldlab-showcase-copy:hover,
  .aw-ui button.aw-worldlab-card,
  button.aw-worldlab-card,
  .aw-ui button.aw-worldlab-band,
  button.aw-worldlab-band,
  .aw-ui button.aw-worldlab-seed-roll,
  button.aw-worldlab-seed-roll,
  .aw-ui button.aw-worldlab-switch,
  button.aw-worldlab-switch,
  .aw-ui button.aw-worldlab-secondary,
  button.aw-worldlab-secondary,
  .aw-worldlab-dialog button,
  .aw-worldlab-dialog button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
    box-shadow: none;
  }
  .aw-worldlab-showcase-tag,
  .aw-worldlab-card-name,
  .aw-worldlab-card-dim,
  .aw-worldlab-card-desc {
    color: inherit;
  }
  .aw-ui button.aw-worldlab-card[aria-pressed="true"],
  button.aw-worldlab-card[aria-pressed="true"],
  .aw-ui button.aw-worldlab-band[aria-pressed="true"],
  button.aw-worldlab-band[aria-pressed="true"],
  .aw-ui button.aw-worldlab-showcase[aria-pressed="true"],
  button.aw-worldlab-showcase[aria-pressed="true"],
  .aw-ui button.aw-worldlab-cat-filter[aria-pressed="true"],
  button.aw-worldlab-cat-filter[aria-pressed="true"],
  .aw-ui button.aw-worldlab-primary,
  button.aw-worldlab-primary,
  .aw-worldlab-switch[aria-checked="true"] .aw-worldlab-switch-badge {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    box-shadow: none;
  }
  .aw-ui button.aw-worldlab-band:disabled,
  button.aw-worldlab-band:disabled,
  .aw-worldlab-dialog button:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-worldlab-select,
  .aw-worldlab-search,
  .aw-worldlab-seed-input {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-worldlab-search::placeholder,
  .aw-worldlab-seed-input::placeholder {
    color: GrayText;
  }
  .aw-ui button.aw-worldlab-open:focus-visible,
  button.aw-worldlab-open:focus-visible,
  .aw-worldlab-dialog button:focus-visible,
  .aw-worldlab-select:focus-visible,
  .aw-worldlab-search:focus-visible,
  .aw-worldlab-seed-input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

/** Ref-counted injection of `WORLD_LAB_CSS` into `doc`. */
export function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(WORLD_LAB_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = WORLD_LAB_STYLE_ID;
  style.textContent = WORLD_LAB_CSS;
  host.append(style);
}

/** Releases one style reference and removes the `<style>` tag when the last instance unmounts. */
export function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(WORLD_LAB_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}
