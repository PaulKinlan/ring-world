// Dormant World Lab — Geometry & Generator Switcher panel (`?flags=world-lab`, #2219).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `WORLD_LAB_EVENT`. Zero `style.ts` edits; zero `innerHTML`.
import { h, setAttr, uid } from '../../dom.ts';
import type { Panel, UiApi } from '../../types.ts';
import {
  buildShowcaseCardUrl,
  buildWorldLabUrl,
  computeCylinderPhysicsReadout,
  extractWorldSeedFromHref,
  filterWorldLabShowcaseCards,
  formatCylinderPhysicsReadout,
  normalizeWorldLabDetail,
  presetById,
  rollWorldLabSeed,
  sanitizeWorldSeedSlug,
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_BAND_OPTIONS,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_EVENT,
  WORLD_LAB_PRESETS,
  WORLD_LAB_READY_EVENT,
  WORLD_LAB_SHOWCASE_CARDS,
  WORLD_LAB_SHOWCASE_CATEGORIES,
  type WorldLabApplyDetail,
  type WorldLabBands,
  type WorldLabGeneratorOption,
  type WorldLabPresetId,
  type WorldLabSelection,
  type WorldLabShowcaseCategory,
  type WorldLabSpecPhysics,
} from './types.ts';

export const WORLD_LAB_PANEL_ID = 'world-lab';
export const WORLD_LAB_STYLE_ID = 'aw-world-lab-style';

export const WORLD_LAB_CSS = `
.aw-panel.aw-p-world-lab {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-world-lab[hidden],
html.aw-clean .aw-panel.aw-p-world-lab,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab,
.aw-ui.aw-clean .aw-panel.aw-p-world-lab {
  display: none;
}
.aw-ui button.aw-worldlab-open,
button.aw-worldlab-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: 32px;
  padding: 0.36em 0.78em;
  border-radius: 999px;
  border: 1px solid #ffc872;
  background: #101726;
  color: #f4f7fc;
  font-size: 0.85em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-worldlab-open:hover:not(:disabled),
button.aw-worldlab-open:hover:not(:disabled) {
  background: #1a253a;
  border-color: #ffe0a8;
}
dialog.aw-worldlab-dialog {
  box-sizing: border-box;
  width: min(38rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #d4a656;
  background: #0d1320;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
  font-size: calc(0.86rem * clamp(0.75, var(--aw-scale, 1), 2));
}
dialog.aw-worldlab-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-worldlab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}
.aw-worldlab-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-worldlab-sub {
  margin: 0 0 0.8rem;
  font-size: 0.86em;
  color: #c2d2e8;
}
.aw-worldlab-section {
  margin-bottom: 0.85rem;
}
.aw-worldlab-label {
  display: block;
  margin: 0 0 0.38rem;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #a9bed9;
}
.aw-worldlab-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.45rem;
}
.aw-worldlab-showcase-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.36rem;
}
.aw-worldlab-showcase-head .aw-worldlab-label {
  margin: 0;
}
.aw-worldlab-showcase-count {
  font-size: 0.76em;
  font-weight: 600;
  color: #c2d2e8;
  font-variant-numeric: tabular-nums;
}
.aw-worldlab-search-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.42rem;
}
.aw-worldlab-search {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 32px;
  padding: 0.28rem 0.62rem;
  border-radius: 0.48em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.8em;
}
.aw-worldlab-search::placeholder {
  color: #9db4d2;
}
.aw-worldlab-search:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-ui button.aw-worldlab-search-clear,
button.aw-worldlab-search-clear {
  min-height: 30px;
  padding: 0.22rem 0.56rem;
  border-radius: 0.45em;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-search-clear[hidden],
button.aw-worldlab-search-clear[hidden],
.aw-worldlab-showcase-item[hidden],
.aw-worldlab-showcase-empty[hidden] {
  display: none;
}
.aw-worldlab-cat-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
  margin-bottom: 0.45rem;
}
.aw-ui button.aw-worldlab-cat-filter,
button.aw-worldlab-cat-filter {
  min-height: 28px;
  padding: 0.22rem 0.58rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-cat-filter[aria-pressed="true"],
button.aw-worldlab-cat-filter[aria-pressed="true"] {
  background: #1e3a5f;
  border-color: #93e5ff;
  color: #f8fafc;
}
.aw-worldlab-showcases {
  display: flex;
  flex-wrap: wrap;
  gap: 0.38rem;
}
.aw-worldlab-showcase-item {
  display: inline-flex;
  align-items: stretch;
  gap: 2px;
}
.aw-ui button.aw-worldlab-showcase[hidden],
button.aw-worldlab-showcase[hidden] {
  display: none;
}
.aw-ui button.aw-worldlab-showcase-copy,
button.aw-worldlab-showcase-copy {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0.24rem 0.52rem;
  border-radius: 999px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font-size: 0.72em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-showcase-copy:hover,
button.aw-worldlab-showcase-copy:hover {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-worldlab-showcase-empty {
  margin: 0.25rem 0 0;
  font-size: 0.8em;
  color: #c2d2e8;
}
.aw-ui button.aw-worldlab-showcase,
button.aw-worldlab-showcase {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 32px;
  padding: 0.28rem 0.62rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-showcase[aria-pressed="true"],
button.aw-worldlab-showcase[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #ffc872;
  box-shadow: inset 0 0 0 1px #ffc872;
}
.aw-worldlab-showcase-tag {
  font-size: 0.82em;
  font-weight: 700;
  color: #ffe0a8;
}
.aw-ui button.aw-worldlab-card,
button.aw-worldlab-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  padding: 0.55rem 0.68rem;
  min-height: 44px;
  text-align: start;
  border-radius: 0.55em;
  border: 1px solid rgb(255 255 255 / 0.16);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-card[aria-pressed="true"],
button.aw-worldlab-card[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #ffc872;
  box-shadow: inset 0 0 0 1px #ffc872;
}
.aw-worldlab-card-name {
  font-weight: 700;
  color: #f4f7fc;
}
.aw-worldlab-card-dim {
  font-size: 0.78em;
  color: #ffc872;
  font-variant-numeric: tabular-nums;
}
.aw-worldlab-card-desc {
  font-size: 0.78em;
  color: #c2d2e8;
  line-height: 1.3;
}
.aw-worldlab-bands {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: 0.45rem;
}
.aw-ui button.aw-worldlab-band,
button.aw-worldlab-band {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.14rem;
  padding: 0.48rem 0.65rem;
  min-height: 44px;
  text-align: start;
  border-radius: 0.5em;
  border: 1px solid rgb(255 255 255 / 0.16);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-band[aria-pressed="true"],
button.aw-worldlab-band[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #93e5ff;
}
.aw-ui button.aw-worldlab-band:disabled,
button.aw-worldlab-band:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-worldlab-note {
  margin: 0.3rem 0 0;
  font-size: 0.8em;
  color: #a9bed9;
}
.aw-worldlab-gen-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.38rem;
}
.aw-worldlab-gen-head .aw-worldlab-label {
  margin: 0;
}
.aw-worldlab-cat-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.14rem 0.5rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #1a2a42;
  color: #b8dcff;
  font-size: 0.72em;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.aw-worldlab-select {
  box-sizing: border-box;
  width: 100%;
  min-height: 38px;
  padding: 0.42rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.92em;
}
.aw-worldlab-seed-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.aw-worldlab-seed-input {
  box-sizing: border-box;
  flex: 1 1 12rem;
  min-height: 38px;
  padding: 0.42rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.88em;
}
.aw-ui button.aw-worldlab-seed-roll,
button.aw-worldlab-seed-roll {
  flex: 0 0 auto;
  min-height: 38px;
  padding: 0.42rem 0.82rem;
}
.aw-worldlab-url {
  display: block;
  padding: 0.48rem 0.65rem;
  border-radius: 0.45em;
  border: 1px solid #3d5678;
  background: #090e18;
  color: #bae6fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8em;
  word-break: break-all;
}
.aw-worldlab-physics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7.2rem, 1fr));
  gap: 0.4rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #334866;
  background: #10192b;
  color: #f4f7fc;
}
.aw-worldlab-physics[hidden] {
  display: none;
}
.aw-worldlab-metric {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.aw-worldlab-metric-k {
  font-size: 0.72em;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #a9bed9;
}
.aw-worldlab-metric-v {
  font-size: 0.88em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #ffe0a8;
}
.aw-worldlab-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-top: 0.85rem;
}
.aw-worldlab-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.aw-ui button.aw-worldlab-switch,
button.aw-worldlab-switch {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 36px;
  padding: 0.36rem 0.68rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
}
.aw-worldlab-switch-badge {
  padding: 0.08rem 0.42rem;
  border-radius: 999px;
  font-size: 0.76em;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-worldlab-switch[aria-checked="true"] .aw-worldlab-switch-badge {
  background: #7be0c3;
  color: #071620;
}
.aw-ui button.aw-worldlab-secondary,
button.aw-worldlab-secondary {
  min-height: 38px;
  padding: 0.45rem 0.88rem;
  border-radius: 999px;
  border: 1px solid #6b87ad;
  background: #141c2c;
  color: #f4f7fc;
  font-weight: 600;
  cursor: pointer;
}
.aw-worldlab-copy-status {
  margin: 0.35rem 0 0;
  min-height: 1.2em;
  font-size: 0.8em;
  color: #bae6fd;
  text-align: end;
}
.aw-ui button.aw-worldlab-primary,
button.aw-worldlab-primary {
  min-height: 38px;
  padding: 0.45rem 1rem;
  border-radius: 999px;
  border: 1px solid #ffc872;
  background: #ffc872;
  color: #0a0d14;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-open:focus-visible,
.aw-worldlab-dialog button:focus-visible,
.aw-worldlab-select:focus-visible,
.aw-worldlab-seed-input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-world-lab,
  .aw-p-world-lab *,
  dialog.aw-worldlab-dialog,
  dialog.aw-worldlab-dialog * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-worldlab-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
    box-shadow: none;
  }
  .aw-worldlab-title,
  .aw-worldlab-sub,
  .aw-worldlab-label,
  .aw-worldlab-showcase-head .aw-worldlab-label,
  .aw-worldlab-showcase-count,
  .aw-worldlab-note,
  .aw-worldlab-gen-head .aw-worldlab-label,
  .aw-worldlab-metric-k,
  .aw-worldlab-metric-v,
  .aw-worldlab-copy-status,
  .aw-worldlab-showcase-empty {
    color: CanvasText;
  }
  .aw-worldlab-url,
  .aw-worldlab-physics,
  .aw-worldlab-cat-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ui button.aw-worldlab-open,
  button.aw-worldlab-open,
  .aw-ui button.aw-worldlab-open:hover:not(:disabled),
  button.aw-worldlab-open:hover:not(:disabled),
  .aw-ui button.aw-worldlab-search-clear,
  button.aw-worldlab-search-clear,
  .aw-ui button.aw-worldlab-search-clear:hover,
  button.aw-worldlab-search-clear:hover,
  .aw-ui button.aw-worldlab-cat-filter,
  button.aw-worldlab-cat-filter,
  .aw-ui button.aw-worldlab-cat-filter:hover,
  button.aw-worldlab-cat-filter:hover,
  .aw-ui button.aw-worldlab-showcase-copy,
  button.aw-worldlab-showcase-copy,
  .aw-ui button.aw-worldlab-showcase-copy:hover,
  button.aw-worldlab-showcase-copy:hover,
  .aw-ui button.aw-worldlab-showcase,
  button.aw-worldlab-showcase,
  .aw-ui button.aw-worldlab-showcase:hover,
  button.aw-worldlab-showcase:hover,
  .aw-ui button.aw-worldlab-card,
  button.aw-worldlab-card,
  .aw-ui button.aw-worldlab-card:hover,
  button.aw-worldlab-card:hover,
  .aw-ui button.aw-worldlab-band,
  button.aw-worldlab-band,
  .aw-ui button.aw-worldlab-band:hover,
  button.aw-worldlab-band:hover,
  .aw-ui button.aw-worldlab-seed-roll,
  button.aw-worldlab-seed-roll,
  .aw-ui button.aw-worldlab-seed-roll:hover,
  button.aw-worldlab-seed-roll:hover,
  .aw-ui button.aw-worldlab-switch,
  button.aw-worldlab-switch,
  .aw-ui button.aw-worldlab-switch:hover,
  button.aw-worldlab-switch:hover,
  .aw-ui button.aw-worldlab-secondary,
  button.aw-worldlab-secondary,
  .aw-ui button.aw-worldlab-secondary:hover,
  button.aw-worldlab-secondary:hover,
  .aw-worldlab-dialog button,
  .aw-worldlab-dialog button:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
    box-shadow: none;
  }
  .aw-worldlab-card .aw-worldlab-card-name,
  .aw-worldlab-card .aw-worldlab-card-dim,
  .aw-worldlab-card .aw-worldlab-card-desc,
  .aw-worldlab-showcase .aw-worldlab-showcase-tag {
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-worldlab-switch .aw-worldlab-switch-badge {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-worldlab-card[aria-pressed="true"],
  button.aw-worldlab-card[aria-pressed="true"],
  .aw-ui button.aw-worldlab-card[aria-pressed="true"]:hover,
  button.aw-worldlab-card[aria-pressed="true"]:hover,
  .aw-ui button.aw-worldlab-band[aria-pressed="true"],
  button.aw-worldlab-band[aria-pressed="true"],
  .aw-ui button.aw-worldlab-band[aria-pressed="true"]:hover,
  button.aw-worldlab-band[aria-pressed="true"]:hover,
  .aw-ui button.aw-worldlab-showcase[aria-pressed="true"],
  button.aw-worldlab-showcase[aria-pressed="true"],
  .aw-ui button.aw-worldlab-showcase[aria-pressed="true"]:hover,
  button.aw-worldlab-showcase[aria-pressed="true"]:hover,
  .aw-ui button.aw-worldlab-cat-filter[aria-pressed="true"],
  button.aw-worldlab-cat-filter[aria-pressed="true"],
  .aw-ui button.aw-worldlab-cat-filter[aria-pressed="true"]:hover,
  button.aw-worldlab-cat-filter[aria-pressed="true"]:hover,
  .aw-ui button.aw-worldlab-switch[aria-checked="true"],
  button.aw-worldlab-switch[aria-checked="true"],
  .aw-ui button.aw-worldlab-switch[aria-checked="true"]:hover,
  button.aw-worldlab-switch[aria-checked="true"]:hover,
  .aw-ui button.aw-worldlab-primary,
  button.aw-worldlab-primary,
  .aw-ui button.aw-worldlab-primary:hover,
  button.aw-worldlab-primary:hover {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-worldlab-card[aria-pressed="true"] .aw-worldlab-card-name,
  .aw-worldlab-card[aria-pressed="true"] .aw-worldlab-card-dim,
  .aw-worldlab-card[aria-pressed="true"] .aw-worldlab-card-desc,
  .aw-worldlab-showcase[aria-pressed="true"] .aw-worldlab-showcase-tag {
    color: HighlightText;
    border-color: HighlightText;
  }
  .aw-worldlab-switch[aria-checked="true"] .aw-worldlab-switch-badge {
    background: HighlightText;
    color: Highlight;
    border-color: HighlightText;
  }
  .aw-ui button.aw-worldlab-band:disabled,
  button.aw-worldlab-band:disabled,
  .aw-ui button.aw-worldlab-band:disabled:hover,
  button.aw-worldlab-band:disabled:hover {
    opacity: 1;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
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
    opacity: 1;
  }
  .aw-worldlab-search:focus-visible,
  .aw-ui button.aw-worldlab-open:focus-visible,
  button.aw-worldlab-open:focus-visible,
  .aw-worldlab-dialog button:focus-visible,
  .aw-ui button.aw-worldlab-search-clear:focus-visible,
  .aw-ui button.aw-worldlab-cat-filter:focus-visible,
  .aw-ui button.aw-worldlab-showcase-copy:focus-visible,
  .aw-ui button.aw-worldlab-showcase:focus-visible,
  .aw-ui button.aw-worldlab-card:focus-visible,
  .aw-ui button.aw-worldlab-band:focus-visible,
  .aw-ui button.aw-worldlab-seed-roll:focus-visible,
  .aw-ui button.aw-worldlab-switch:focus-visible,
  .aw-ui button.aw-worldlab-secondary:focus-visible,
  .aw-ui button.aw-worldlab-primary:focus-visible,
  .aw-worldlab-select:focus-visible,
  .aw-worldlab-seed-input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(WORLD_LAB_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = WORLD_LAB_STYLE_ID;
  style.textContent = WORLD_LAB_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(WORLD_LAB_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable')?.toLowerCase();
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
      const role = el.getAttribute('role')?.toLowerCase();
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    } catch {
      // Ignore attribute lookup failures on synthetic or restricted targets.
    }
  }
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'file' &&
      type !== 'color' &&
      type !== 'image'
    );
  }
  return false;
}

function releaseForDialog(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) api.exitPointerLock();
    else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // Ignore pointer-lock exit errors.
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // Ignore releaseGameInput errors.
  }
}

const panel: Panel = {
  id: WORLD_LAB_PANEL_ID,
  area: 'top-right',
  order: 6,
  mount({ api, el, toast }) {
    el.hidden = true;
    const doc = el.ownerDocument;
    let destroyed = false;
    let active = false;
    let styleAcquired = false;
    let currentHref = '/r/amber-hollow';
    let selection: WorldLabSelection = {
      preset: 'open-ring',
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
      livingExplore: true,
    };
    let generators: readonly WorldLabGeneratorOption[] = WORLD_LAB_DEFAULT_GENERATORS;
    let specPhysics: WorldLabSpecPhysics | undefined;

    let openBtn: HTMLButtonElement | null = null;
    let dialog: HTMLDialogElement | null = null;
    let subEl: HTMLParagraphElement | null = null;
    let closeBtn: HTMLButtonElement | null = null;
    let presetButtons: Map<WorldLabPresetId, HTMLButtonElement> = new Map();
    let showcaseButtons: Map<string, HTMLButtonElement> = new Map();
    let showcaseItems: Map<string, HTMLElement> = new Map();
    let showcaseFilterButtons: Map<WorldLabShowcaseCategory, HTMLButtonElement> = new Map();
    let showcaseSearchInput: HTMLInputElement | null = null;
    let showcaseClearBtn: HTMLButtonElement | null = null;
    let showcaseEmptyEl: HTMLParagraphElement | null = null;
    let showcaseCountEl: HTMLElement | null = null;
    let activeShowcaseCategory: WorldLabShowcaseCategory = 'all';
    let showcaseQuery = '';
    let bandButtons: Map<WorldLabBands, HTMLButtonElement> = new Map();
    let bandNoteEl: HTMLParagraphElement | null = null;
    let physicsSectionEl: HTMLDivElement | null = null;
    let physicsGravityEl: HTMLElement | null = null;
    let physicsDiameterEl: HTMLElement | null = null;
    let physicsSpinEl: HTMLElement | null = null;
    let physicsPeriodEl: HTMLElement | null = null;
    let physicsZeroGEl: HTMLElement | null = null;
    let genSelect: HTMLSelectElement | null = null;
    let genCategoryEl: HTMLElement | null = null;
    let genDescEl: HTMLParagraphElement | null = null;
    let seedInput: HTMLInputElement | null = null;
    let seedRollCounter = 0;
    let urlCodeEl: HTMLElement | null = null;
    let livingSwitchBtn: HTMLButtonElement | null = null;
    let livingSwitchBadge: HTMLElement | null = null;
    let copyStatusEl: HTMLParagraphElement | null = null;
    let returnFocusEl: HTMLElement | null = null;
    let dialogWasOpen = false;

    const hasOpenModal = (): boolean => {
      if (typeof doc.querySelector !== 'function') return false;
      try {
        return (
          doc.querySelector('dialog[open]') !== null ||
          doc.querySelector('[aria-modal="true"]:not([hidden])') !== null
        );
      } catch {
        return false;
      }
    };

    const isClean = (): boolean => {
      try {
        if (el.closest?.('.aw-ui.aw-clean')) return true;
      } catch {
        // Ignore selector errors on detached or mock nodes.
      }
      try {
        if (doc.documentElement?.classList?.contains('aw-clean')) return true;
      } catch {
        // Ignore classList errors on mock documents.
      }
      try {
        return (
          typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null
        );
      } catch {
        return false;
      }
    };

    const setStyleActive = (need: boolean) => {
      if (need === styleAcquired) return;
      styleAcquired = need;
      if (need) acquireStyle(doc);
      else releaseStyle(doc);
    };

    const syncControls = () => {
      if (subEl) {
        subEl.textContent = `Switch between Open Ringworlds, Island Three, Rama O’Neill cylinders, and ${generators.length} pluggable worldgen profiles.`;
      }
      for (const [id, btn] of presetButtons) {
        setAttr(btn, 'aria-pressed', String(selection.preset === id));
      }
      const visibleShowcases = filterWorldLabShowcaseCards(activeShowcaseCategory, showcaseQuery);
      const visibleIds = new Set(visibleShowcases.map((c) => c.id));
      const hasShowcaseFilter = activeShowcaseCategory !== 'all' || showcaseQuery.trim().length > 0;
      if (showcaseSearchInput && showcaseSearchInput.value !== showcaseQuery) {
        showcaseSearchInput.value = showcaseQuery;
      }
      if (showcaseClearBtn) {
        showcaseClearBtn.hidden = !hasShowcaseFilter;
      }
      if (showcaseEmptyEl) {
        showcaseEmptyEl.hidden = visibleShowcases.length > 0;
      }
      for (const cat of WORLD_LAB_SHOWCASE_CATEGORIES) {
        const filterBtn = showcaseFilterButtons.get(cat.id);
        if (filterBtn) {
          setAttr(filterBtn, 'aria-pressed', String(activeShowcaseCategory === cat.id));
        }
      }
      if (showcaseCountEl) {
        const catMeta = WORLD_LAB_SHOWCASE_CATEGORIES.find((c) => c.id === activeShowcaseCategory);
        showcaseCountEl.textContent = !hasShowcaseFilter
          ? `${visibleShowcases.length} showcases`
          : activeShowcaseCategory === 'all'
            ? `${visibleShowcases.length} of ${WORLD_LAB_SHOWCASE_CARDS.length} matching`
            : `${visibleShowcases.length} of ${WORLD_LAB_SHOWCASE_CARDS.length} · ${catMeta?.label ?? activeShowcaseCategory}`;
      }
      for (const card of WORLD_LAB_SHOWCASE_CARDS) {
        const btn = showcaseButtons.get(card.id);
        const itemWrap = showcaseItems.get(card.id);
        const hidden = !visibleIds.has(card.id);
        if (itemWrap) itemWrap.hidden = hidden;
        if (!btn) continue;
        btn.hidden = hidden;
        const matched =
          selection.preset === card.preset &&
          selection.ends === card.ends &&
          selection.bands === card.bands &&
          selection.generator === card.generator;
        setAttr(btn, 'aria-pressed', String(matched));
      }
      const isCaps = selection.ends === 'caps';
      for (const [b, btn] of bandButtons) {
        btn.disabled = !isCaps;
        setAttr(btn, 'aria-pressed', String(isCaps && selection.bands === b));
      }
      if (bandNoteEl) {
        bandNoteEl.textContent = isCaps
          ? 'Switch between continuous landscape (Option A) and alternating land/window bands (Option B).'
          : 'Select Island Three or Rama (closed end caps) to toggle cylinder window bands.';
      }
      if (genSelect) {
        if (genSelect.value !== selection.generator) {
          genSelect.value = selection.generator;
        }
        const match = generators.find((g) => g.id === selection.generator);
        if (genCategoryEl) {
          const cat = match?.category ?? 'Classic';
          genCategoryEl.textContent = cat;
          setAttr(genCategoryEl, 'data-gen-category', cat);
        }
        if (genDescEl) {
          genDescEl.textContent = match?.description ?? '';
        }
      }
      if (livingSwitchBtn && livingSwitchBadge) {
        const enabled = selection.livingExplore !== false;
        setAttr(livingSwitchBtn, 'aria-checked', String(enabled));
        livingSwitchBadge.textContent = enabled ? 'ON' : 'OFF';
      }
      if (seedInput) {
        const displaySeed = selection.seed ?? extractWorldSeedFromHref(currentHref);
        if (doc.activeElement !== seedInput && seedInput.value !== displaySeed) {
          seedInput.value = displaySeed;
        }
      }
      if (urlCodeEl) {
        urlCodeEl.textContent = buildWorldLabUrl(currentHref, selection);
      }
      if (physicsSectionEl) {
        const phys = computeCylinderPhysicsReadout(selection, specPhysics);
        if (!phys) {
          physicsSectionEl.hidden = true;
        } else {
          const fmt = formatCylinderPhysicsReadout(phys);
          physicsSectionEl.hidden = false;
          if (physicsGravityEl) physicsGravityEl.textContent = fmt.gravity;
          if (physicsDiameterEl) physicsDiameterEl.textContent = fmt.diameter;
          if (physicsSpinEl) physicsSpinEl.textContent = fmt.rimSpin;
          if (physicsPeriodEl) physicsPeriodEl.textContent = fmt.period;
          if (physicsZeroGEl) physicsZeroGEl.textContent = fmt.zeroGAltitude;
        }
      }
    };

    const populateGeneratorOptions = () => {
      if (!genSelect) return;
      const frag = doc.createDocumentFragment();
      let hasSelected = false;
      const hasCategories = generators.some((g) => Boolean(g.category));
      if (hasCategories) {
        const groups = new Map<string, HTMLOptGroupElement>();
        for (const g of generators) {
          if (g.id === selection.generator) hasSelected = true;
          const cat = g.category ?? 'Classic';
          let grp = groups.get(cat);
          if (!grp) {
            grp = h('optgroup', { label: cat }) as HTMLOptGroupElement;
            groups.set(cat, grp);
            frag.append(grp);
          }
          grp.append(h('option', { value: g.id }, g.label));
        }
      } else {
        for (const g of generators) {
          if (g.id === selection.generator) hasSelected = true;
          frag.append(h('option', { value: g.id }, g.label));
        }
      }
      if (!hasSelected) {
        frag.append(h('option', { value: selection.generator }, selection.generator));
      }
      genSelect.replaceChildren(frag);
      genSelect.value = selection.generator;
    };

    const syncClosedState = () => {
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
      if (!dialogWasOpen) return;
      dialogWasOpen = false;
      const target = returnFocusEl?.isConnected ? returnFocusEl : openBtn;
      returnFocusEl = null;
      if (!destroyed && !isClean() && target?.isConnected && typeof target.focus === 'function') {
        target.focus();
      }
    };

    const closeDialog = () => {
      if (!dialog) return;
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
      syncClosedState();
    };

    const openDialog = () => {
      if (destroyed || !active || !dialog || dialog.open || isClean()) return;
      const prev = doc.activeElement as HTMLElement | null;
      returnFocusEl = prev && prev !== doc.body ? prev : openBtn;
      releaseForDialog(api, doc);
      populateGeneratorOptions();
      syncControls();
      dialogWasOpen = true;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else setAttr(dialog, 'open', '');
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
      closeBtn?.focus();
    };

    const ensureDom = () => {
      if (openBtn && dialog) return;
      const dialogId = uid('world-lab-dialog');
      const titleId = uid('world-lab-title');
      const genSelectId = uid('world-lab-gen');
      const seedInputId = uid('world-lab-seed');

      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-open',
          'aria-haspopup': 'dialog',
          'aria-controls': dialogId,
          'aria-expanded': 'false',
          'aria-keyshortcuts': 'Alt+Shift+0',
          title: 'Open World Lab geometry & generator switcher (Alt+Shift+0)',
        },
        'World Lab',
      ) as HTMLButtonElement;
      openBtn.addEventListener('click', () => {
        if (!destroyed) openDialog();
      });

      closeBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Close World Lab' },
        'Close',
      ) as HTMLButtonElement;
      closeBtn.addEventListener('click', () => {
        if (!destroyed) closeDialog();
      });

      const copyUrlToClipboard = (fullUrl: string, okStatus: string, okToast: string) => {
        const writeFallback = (): Promise<void> => {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            return navigator.clipboard.writeText(fullUrl);
          }
          if (doc.body && typeof doc.execCommand === 'function') {
            const ta = doc.createElement('textarea');
            try {
              ta.value = fullUrl;
              ta.setAttribute('readonly', '');
              ta.setAttribute('aria-hidden', 'true');
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              ta.style.pointerEvents = 'none';
              doc.body.appendChild(ta);
              ta.select();
              if (doc.execCommand('copy')) return Promise.resolve();
            } finally {
              ta.remove();
            }
          }
          return Promise.reject(new Error('Clipboard unavailable'));
        };
        const writer = api.copyText ?? writeFallback;
        void Promise.resolve()
          .then(() => writer(fullUrl))
          .then(
            () => {
              if (!destroyed && copyStatusEl) copyStatusEl.textContent = okStatus;
              if (!destroyed) toast(okToast);
            },
            () => {
              if (!destroyed && copyStatusEl) {
                copyStatusEl.textContent = 'Could not copy shareable link.';
              }
              if (!destroyed) toast('Could not copy link');
            },
          );
      };

      showcaseSearchInput = h('input', {
        type: 'search',
        role: 'searchbox',
        class: 'aw-worldlab-search',
        'aria-label': 'Filter showcase worlds and generators',
        placeholder: 'Search showcases, generators, or biomes…',
        autocomplete: 'off',
      }) as HTMLInputElement;
      showcaseSearchInput.addEventListener('input', () => {
        if (destroyed || !showcaseSearchInput) return;
        showcaseQuery = showcaseSearchInput.value;
        syncControls();
      });

      showcaseClearBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-search-clear',
          'data-action': 'clear-showcase-search',
          hidden: true,
        },
        'Clear',
      ) as HTMLButtonElement;
      showcaseClearBtn.addEventListener('click', () => {
        if (destroyed) return;
        showcaseQuery = '';
        activeShowcaseCategory = 'all';
        syncControls();
        showcaseSearchInput?.focus();
      });

      const showcaseSearchRow = h(
        'div',
        { class: 'aw-worldlab-search-row' },
        showcaseSearchInput,
        showcaseClearBtn,
      );

      showcaseFilterButtons = new Map();
      const showcaseFilterRow = h('div', {
        class: 'aw-worldlab-cat-filters',
        role: 'group',
        'aria-label': 'Filter showcase worlds by category',
      });
      for (const cat of WORLD_LAB_SHOWCASE_CATEGORIES) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-worldlab-cat-filter',
            'data-showcase-category': cat.id,
            'aria-pressed': String(cat.id === activeShowcaseCategory),
          },
          cat.label,
        ) as HTMLButtonElement;
        btn.addEventListener('click', () => {
          if (destroyed) return;
          activeShowcaseCategory = cat.id;
          syncControls();
        });
        showcaseFilterButtons.set(cat.id, btn);
        showcaseFilterRow.append(btn);
      }
      showcaseCountEl = h(
        'span',
        {
          class: 'aw-worldlab-showcase-count',
          'data-showcase-count': '',
          role: 'status',
          'aria-live': 'polite',
        },
        `${WORLD_LAB_SHOWCASE_CARDS.length} showcases`,
      );

      showcaseButtons = new Map();
      showcaseItems = new Map();
      const showcaseRow = h('div', {
        class: 'aw-worldlab-showcases',
        role: 'group',
        'aria-label': '1-click showcase worlds',
      });
      for (const card of WORLD_LAB_SHOWCASE_CARDS) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-worldlab-showcase',
            'data-showcase': card.id,
            'aria-pressed': 'false',
          },
          h('span', {}, card.label),
          h('span', { class: 'aw-worldlab-showcase-tag' }, card.tag),
        ) as HTMLButtonElement;
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selection = {
            preset: card.preset,
            ends: card.ends,
            bands: card.bands,
            generator: card.generator,
            ...(selection.seed !== undefined ? { seed: selection.seed } : {}),
            livingExplore: selection.livingExplore !== false,
          };
          populateGeneratorOptions();
          syncControls();
        });

        const cardCopyBtn = h(
          'button',
          {
            type: 'button',
            class: 'aw-worldlab-showcase-copy',
            'data-action': 'copy-showcase-link',
            'data-showcase-copy': card.id,
            'aria-label': `Copy shareable link for ${card.label}`,
            title: `Copy launch link for ${card.label} (${card.generator})`,
          },
          'Copy Link',
        ) as HTMLButtonElement;
        cardCopyBtn.addEventListener('click', () => {
          if (destroyed) return;
          const relUrl = buildShowcaseCardUrl(currentHref, card, {
            ...(selection.seed !== undefined ? { seed: selection.seed } : {}),
            livingExplore: selection.livingExplore !== false,
          });
          const full = `${api.origin ?? doc.defaultView?.location?.origin ?? 'https://arcward.app'}${relUrl}`;
          copyUrlToClipboard(full, `Copied ${card.label} link.`, `Copied ${card.label} link`);
        });

        const itemWrap = h(
          'div',
          { class: 'aw-worldlab-showcase-item', 'data-showcase-item': card.id },
          btn,
          cardCopyBtn,
        );
        showcaseButtons.set(card.id, btn);
        showcaseItems.set(card.id, itemWrap);
        showcaseRow.append(itemWrap);
      }

      showcaseEmptyEl = h(
        'p',
        { class: 'aw-worldlab-showcase-empty', 'data-showcase-empty': 'true', hidden: true },
        'No showcase worlds match your search or category filter.',
      ) as HTMLParagraphElement;

      presetButtons = new Map();
      const presetGrid = h('div', {
        class: 'aw-worldlab-presets',
        role: 'group',
        'aria-label': 'Geometry preset',
      });
      for (const p of WORLD_LAB_PRESETS) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-worldlab-card',
            'data-preset': p.id,
            'aria-pressed': 'false',
          },
          h('span', { class: 'aw-worldlab-card-name' }, p.label),
          h('span', { class: 'aw-worldlab-card-dim' }, p.dimensions),
          h('span', { class: 'aw-worldlab-card-desc' }, p.description),
        ) as HTMLButtonElement;
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selection = {
            preset: p.id,
            ends: p.ends,
            bands: p.defaultBands,
            generator: p.defaultGenerator,
            ...(selection.seed !== undefined ? { seed: selection.seed } : {}),
            livingExplore: selection.livingExplore !== false,
          };
          populateGeneratorOptions();
          syncControls();
        });
        presetButtons.set(p.id, btn);
        presetGrid.append(btn);
      }

      bandButtons = new Map();
      const bandGrid = h('div', {
        class: 'aw-worldlab-bands',
        role: 'group',
        'aria-label': 'Cylinder banding option',
      });
      for (const opt of WORLD_LAB_BAND_OPTIONS) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-worldlab-band',
            'data-bands': String(opt.bands),
            'aria-pressed': 'false',
          },
          h('span', { class: 'aw-worldlab-card-name' }, opt.label),
          h('span', { class: 'aw-worldlab-card-desc' }, opt.description),
        ) as HTMLButtonElement;
        btn.addEventListener('click', () => {
          if (destroyed || selection.ends !== 'caps') return;
          const nextGen = opt.bands === 6 ? 'oneill-banded-v1' : 'oneill-habitat-v1';
          const nextPreset: WorldLabPresetId =
            selection.preset === 'rama'
              ? 'rama'
              : opt.bands === 6
                ? 'island-three-banded'
                : 'island-three';
          selection = { ...selection, preset: nextPreset, bands: opt.bands, generator: nextGen };
          populateGeneratorOptions();
          syncControls();
        });
        bandButtons.set(opt.bands, btn);
        bandGrid.append(btn);
      }
      bandNoteEl = h('p', { class: 'aw-worldlab-note' }) as HTMLParagraphElement;

      genSelect = h('select', {
        id: genSelectId,
        class: 'aw-worldlab-select',
        'aria-label': 'World generator profile',
      }) as HTMLSelectElement;
      genSelect.addEventListener('change', () => {
        if (destroyed || !genSelect) return;
        const nextId = genSelect.value;
        const opt = generators.find((g) => g.id === nextId);
        const nextEnds = opt?.recommendedEnds ?? selection.ends;
        const nextBands: WorldLabBands =
          nextEnds === 'caps' ? (opt?.recommendedBands ?? selection.bands) : 1;
        const nextPreset: WorldLabPresetId =
          nextEnds === 'rim'
            ? 'open-ring'
            : selection.preset === 'rama'
              ? 'rama'
              : nextBands === 6
                ? 'island-three-banded'
                : 'island-three';
        selection = {
          preset: nextPreset,
          ends: nextEnds,
          bands: nextBands,
          generator: nextId,
          ...(selection.seed !== undefined ? { seed: selection.seed } : {}),
          livingExplore: selection.livingExplore !== false,
        };
        syncControls();
      });
      genCategoryEl = h(
        'span',
        { class: 'aw-worldlab-cat-badge', 'data-gen-category': 'Classic' },
        'Classic',
      );
      genDescEl = h('p', { class: 'aw-worldlab-note' }) as HTMLParagraphElement;

      seedInput = h('input', {
        id: seedInputId,
        type: 'text',
        class: 'aw-worldlab-seed-input',
        maxlength: '48',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': 'World seed or ring name',
        value: extractWorldSeedFromHref(currentHref),
      }) as HTMLInputElement;
      seedInput.addEventListener('input', () => {
        if (destroyed || !seedInput) return;
        const clean = sanitizeWorldSeedSlug(seedInput.value);
        const baseSeed = extractWorldSeedFromHref(currentHref);
        if (clean && clean !== baseSeed) {
          selection = { ...selection, seed: clean };
        } else {
          const { seed: _removed, ...rest } = selection;
          selection = rest;
        }
        syncControls();
      });

      const seedRollBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-secondary aw-worldlab-seed-roll',
          'data-action': 'randomize-seed',
        },
        'Randomize Seed',
      ) as HTMLButtonElement;
      seedRollBtn.addEventListener('click', () => {
        if (destroyed) return;
        seedRollCounter += 1;
        const curSeed =
          selection.seed ??
          sanitizeWorldSeedSlug(seedInput?.value) ??
          extractWorldSeedFromHref(currentHref);
        const nextSeed = rollWorldLabSeed(curSeed, seedRollCounter);
        selection = { ...selection, seed: nextSeed };
        if (seedInput) seedInput.value = nextSeed;
        syncControls();
        if (copyStatusEl) copyStatusEl.textContent = `Rolled seed: ${nextSeed}.`;
      });

      physicsGravityEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'gravity' }, '');
      physicsDiameterEl = h(
        'span',
        { class: 'aw-worldlab-metric-v', 'data-metric': 'diameter' },
        '',
      );
      physicsSpinEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'spin' }, '');
      physicsPeriodEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'period' }, '');
      physicsZeroGEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'zero-g' }, '');

      const metric = (label: string, valEl: HTMLElement) =>
        h(
          'div',
          { class: 'aw-worldlab-metric' },
          h('span', { class: 'aw-worldlab-metric-k' }, label),
          valEl,
        );

      physicsSectionEl = h(
        'div',
        { class: 'aw-worldlab-section', 'data-section': 'cylinder-physics', hidden: true },
        h('span', { class: 'aw-worldlab-label' }, 'Cylinder Rotational Physics'),
        h(
          'div',
          { class: 'aw-worldlab-physics' },
          metric('Rim Gravity g₀', physicsGravityEl),
          metric('Diameter 2R', physicsDiameterEl),
          metric('Rim Spin v_rim', physicsSpinEl),
          metric('Rotation Period T', physicsPeriodEl),
          metric('0g Axis Altitude', physicsZeroGEl),
        ),
      ) as HTMLDivElement;

      urlCodeEl = h('code', { class: 'aw-worldlab-url' });

      livingSwitchBadge = h('span', { class: 'aw-worldlab-switch-badge' }, 'ON');
      livingSwitchBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-switch',
          role: 'switch',
          'aria-checked': 'true',
          'data-action': 'toggle-living-explore',
        },
        'Launch with Living Explore',
        livingSwitchBadge,
      ) as HTMLButtonElement;
      livingSwitchBtn.addEventListener('click', () => {
        if (destroyed) return;
        selection = { ...selection, livingExplore: selection.livingExplore === false };
        syncControls();
      });

      copyStatusEl = h('p', {
        class: 'aw-worldlab-copy-status',
        role: 'status',
        'aria-live': 'polite',
        'data-status': 'copy',
      }) as HTMLParagraphElement;

      const copyBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-secondary',
          'data-action': 'copy-link',
        },
        'Copy Shareable World Link',
      ) as HTMLButtonElement;
      copyBtn.addEventListener('click', () => {
        if (destroyed) return;
        const targetUrl = buildWorldLabUrl(currentHref, selection);
        const full = `${api.origin ?? doc.defaultView?.location?.origin ?? 'https://arcward.app'}${targetUrl}`;
        copyUrlToClipboard(full, 'Copied shareable World Lab link.', 'Copied World Lab link');
      });

      const launchBtn = h(
        'button',
        { type: 'button', class: 'aw-worldlab-primary', 'data-action': 'launch' },
        'Apply World',
      ) as HTMLButtonElement;
      launchBtn.addEventListener('click', () => {
        if (destroyed) return;
        const url = buildWorldLabUrl(currentHref, selection);
        const sel: WorldLabSelection = { ...selection };
        const presetLabel = presetById(sel.preset).label;
        closeDialog();
        toast(`Launching ${presetLabel} (${sel.generator})`);
        doc.dispatchEvent(
          new CustomEvent<WorldLabApplyDetail>(WORLD_LAB_APPLY_EVENT, {
            detail: { selection: sel, url },
          }),
        );
      });

      subEl = h(
        'p',
        { class: 'aw-worldlab-sub' },
        `Switch between Open Ringworlds, Island Three, Rama O’Neill cylinders, and ${generators.length} pluggable worldgen profiles.`,
      ) as HTMLParagraphElement;

      const dlg = h(
        'dialog',
        {
          id: dialogId,
          class: 'aw-worldlab-dialog',
          'aria-labelledby': titleId,
        },
        h(
          'div',
          { class: 'aw-worldlab-head' },
          h('h2', { id: titleId, class: 'aw-worldlab-title' }, 'World Lab · Geometry & Generator'),
          closeBtn,
        ),
        subEl,
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h(
            'div',
            { class: 'aw-worldlab-showcase-head' },
            h('span', { class: 'aw-worldlab-label' }, '1-Click Showcase Presets'),
            showcaseCountEl,
          ),
          showcaseSearchRow,
          showcaseFilterRow,
          showcaseRow,
          showcaseEmptyEl,
        ),
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h('span', { class: 'aw-worldlab-label' }, 'Geometry Preset'),
          presetGrid,
        ),
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h('span', { class: 'aw-worldlab-label' }, 'Cylinder Banding'),
          bandGrid,
          bandNoteEl,
        ),
        physicsSectionEl,
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h(
            'div',
            { class: 'aw-worldlab-gen-head' },
            h('label', { class: 'aw-worldlab-label', for: genSelectId }, 'World Generator Profile'),
            genCategoryEl,
          ),
          genSelect,
          genDescEl,
        ),
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h('label', { class: 'aw-worldlab-label', for: seedInputId }, 'World Seed / Ring Name'),
          h('div', { class: 'aw-worldlab-seed-row' }, seedInput, seedRollBtn),
        ),
        h(
          'div',
          { class: 'aw-worldlab-section' },
          h('span', { class: 'aw-worldlab-label' }, 'Shareable Link'),
          urlCodeEl,
        ),
        h(
          'div',
          { class: 'aw-worldlab-footer' },
          livingSwitchBtn,
          h('div', { class: 'aw-worldlab-actions' }, copyBtn, launchBtn),
        ),
        copyStatusEl,
      ) as HTMLDialogElement;

      dialog = dlg;
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeDialog();
      });
      dlg.addEventListener('close', () => {
        if (!destroyed) syncClosedState();
      });
      dlg.addEventListener('keydown', (e) => {
        if (!shouldHandleEscape(e)) return;
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
      });
      dlg.addEventListener('click', (e) => {
        if (e.target !== dlg) return;
        const r = dlg.getBoundingClientRect();
        const inside =
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom;
        if (!inside) closeDialog();
      });

      el.replaceChildren(openBtn, dlg);
      populateGeneratorOptions();
      syncControls();
    };

    const teardownDom = () => {
      closeDialog();
      openBtn = null;
      dialog = null;
      subEl = null;
      closeBtn = null;
      presetButtons.clear();
      showcaseButtons.clear();
      showcaseItems.clear();
      showcaseFilterButtons.clear();
      showcaseSearchInput = null;
      showcaseClearBtn = null;
      showcaseEmptyEl = null;
      showcaseCountEl = null;
      activeShowcaseCategory = 'all';
      showcaseQuery = '';
      bandButtons.clear();
      bandNoteEl = null;
      physicsSectionEl = null;
      physicsGravityEl = null;
      physicsDiameterEl = null;
      physicsSpinEl = null;
      physicsPeriodEl = null;
      physicsZeroGEl = null;
      genSelect = null;
      genCategoryEl = null;
      genDescEl = null;
      seedInput = null;
      seedRollCounter = 0;
      urlCodeEl = null;
      livingSwitchBtn = null;
      livingSwitchBadge = null;
      copyStatusEl = null;
      el.replaceChildren();
      el.hidden = true;
      setStyleActive(false);
    };

    const onLabEvent = (ev: Event) => {
      if (destroyed) return;
      const detail = normalizeWorldLabDetail((ev as CustomEvent<unknown>).detail);
      active = detail.active;
      currentHref = detail.currentHref;
      selection = detail.selection;
      specPhysics = detail.specPhysics;
      if (detail.generators) generators = detail.generators;
      if (!active) {
        teardownDom();
        return;
      }
      setStyleActive(true);
      ensureDom();
      el.hidden = false;
      populateGeneratorOptions();
      syncControls();
      if (detail.open === true) openDialog();
      else if (detail.open === false) closeDialog();
    };

    const isEditableEventTarget = (e: KeyboardEvent): boolean => {
      if (isEditableTarget(e.target)) return true;
      try {
        const composed = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
        if (isEditableTarget(composed)) return true;
      } catch {
        // Synthetic or shadow-DOM events may restrict composedPath.
      }
      try {
        return isEditableTarget(doc.activeElement);
      } catch {
        return false;
      }
    };

    const onDocKeyDown = (e: KeyboardEvent) => {
      if (
        destroyed ||
        !active ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.metaKey ||
        !e.altKey ||
        !e.shiftKey
      ) {
        return;
      }
      if (e.code !== 'Digit0' && e.key !== '0' && e.key !== ')') return;
      if (isEditableEventTarget(e)) return;
      if (isClean()) return;
      if (dialog?.open) {
        e.preventDefault();
        closeDialog();
        return;
      }
      if (hasOpenModal()) return;
      e.preventDefault();
      openDialog();
    };

    const shouldHandleEscape = (e: KeyboardEvent): boolean =>
      !destroyed &&
      Boolean(dialog?.open) &&
      !e.defaultPrevented &&
      !e.repeat &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      (e.key === 'Escape' || e.code === 'Escape') &&
      !isEditableEventTarget(e);

    const onCaptureEscape = (e: KeyboardEvent) => {
      if (!shouldHandleEscape(e)) return;
      e.preventDefault();
      e.stopPropagation();
      closeDialog();
    };

    doc.addEventListener(WORLD_LAB_EVENT, onLabEvent);
    doc.addEventListener('keydown', onCaptureEscape, true);
    doc.addEventListener('keydown', onDocKeyDown);
    doc.dispatchEvent(new CustomEvent(WORLD_LAB_READY_EVENT));

    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        doc.removeEventListener(WORLD_LAB_EVENT, onLabEvent);
        doc.removeEventListener('keydown', onCaptureEscape, true);
        doc.removeEventListener('keydown', onDocKeyDown);
        teardownDom();
      },
    };
  },
};

export default panel;
