// Ref-counted stylesheet injection and HUD CSS for `?flags=ring-atlas` (`#6926`).

const STYLE_ATTR = 'data-aw-ring-atlas-style';

export const ATLAS_CSS = `
.aw-atlas-trigger {
  position: fixed;
  top: 60px;
  --aw-atlas-base: 60px; --aw-atlas-sg: 0px; --aw-atlas-cg: 0px; --aw-atlas-opt: 0px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 6px 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 32px;
}
.aw-atlas-trigger:hover {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.7);
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-first-light:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 108px; --aw-atlas-base: 108px; }
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 152px; --aw-atlas-base: 152px; }
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 196px; --aw-atlas-base: 196px; }
body:has(.aw-sg-wrap:not([hidden])) .aw-atlas-trigger { --aw-atlas-sg: 44px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
@media (max-width: 980px) {
  body:has(.aw-opt-trigger:not([hidden]):where(:not(#arcward-ui *))) .aw-atlas-trigger { --aw-atlas-opt: 74px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
}
@media (max-width: 720px) {
  body:has(.aw-cg-trigger:not([hidden])) .aw-atlas-trigger { --aw-atlas-cg: 56px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
  body:has(.aw-cg-trigger:not([hidden])):has(.aw-opt-trigger:not([hidden]):where(:not(#arcward-ui *))) .aw-atlas-trigger { --aw-atlas-opt: 58px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
}
html.aw-clean .aw-atlas-trigger,
body.aw-clean .aw-atlas-trigger,
.aw-clean .aw-atlas-trigger,
body:has(.aw-ui.aw-clean) .aw-atlas-trigger,
html.aw-clean dialog.aw-atlas-dialog,
body.aw-clean dialog.aw-atlas-dialog,
.aw-clean dialog.aw-atlas-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-atlas-dialog {
  display: none;
}
.aw-atlas-trigger:focus-visible,
.aw-atlas-btn:focus-visible,
.aw-atlas-chip:focus-visible,
.aw-atlas-input:focus-visible,
.aw-atlas-search-input:focus-visible,
.aw-atlas-textarea:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-atlas-dialog {
  box-sizing: border-box;
  width: min(640px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 48px);
  margin: auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #0c121a;
  color: #f1f5f9;
  padding: 16px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
}
.aw-atlas-dialog::backdrop {
  background: rgba(2, 6, 14, 0.68);
}
.aw-atlas-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.aw-atlas-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-atlas-head-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}
.aw-atlas-map-wrap {
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  background: #08101c;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-atlas-map-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 7px;
  background: #0b1526;
  cursor: crosshair;
}
.aw-atlas-map-svg [hidden] {
  display: none;
}
.aw-atlas-map-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: #cbd5e1;
}
.aw-atlas-legend-items {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.aw-atlas-swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  margin-right: 4px;
  vertical-align: -1px;
}
.aw-atlas-swatch--land {
  background: #1a4d3e;
  border: 1px solid #6ee7b7;
}
.aw-atlas-swatch--window {
  background: repeating-linear-gradient(
    -45deg,
    #14365c,
    #14365c 2px,
    #25639b 2px,
    #25639b 4px
  );
  border: 1px dashed #7dd3fc;
}
.aw-atlas-sector-summary {
  font-size: 11.5px;
  color: #e0f2fe;
  background: #10253c;
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 7px;
  padding: 5px 8px;
}
.aw-atlas-sector-summary[hidden] {
  display: none;
}
.aw-atlas-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-atlas-chip {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: #182638;
  color: #f8fafc;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.aw-atlas-chip:hover {
  background: #243952;
}
.aw-atlas-chip[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-atlas-chip[aria-pressed="true"]:hover {
  background: #0369a1;
  border-color: #bae6fd;
  color: #f8fafc;
}
.aw-atlas-search-input {
  flex: 1 1 180px;
  min-height: 30px;
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12px;
  font-family: inherit;
}
.aw-atlas-count {
  font-size: 11.5px;
  color: #bae6fd;
  font-weight: 600;
  white-space: nowrap;
}
.aw-atlas-landmark-item {
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.78);
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-atlas-section {
  margin-top: 14px;
}
.aw-atlas-section-title {
  margin: 0 0 8px 0;
  font-size: 13px;
  font-weight: 700;
  color: #e2e8f0;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.aw-atlas-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px;
}
.aw-atlas-card {
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.88);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-atlas-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-atlas-card-title {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  overflow-wrap: anywhere;
}
.aw-atlas-badge {
  font-size: 11px;
  font-weight: 600;
  color: #bae6fd;
  background: rgba(14, 116, 144, 0.45);
  border: 1px solid rgba(125, 211, 252, 0.45);
  border-radius: 999px;
  padding: 2px 7px;
  white-space: nowrap;
}
.aw-atlas-desc {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
  line-height: 1.4;
}
.aw-atlas-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-atlas-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  background: #1e293b;
  color: #f8fafc;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 30px;
}
.aw-atlas-btn:hover {
  background: #334155;
}
.aw-atlas-btn-primary {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-atlas-btn-primary:hover {
  background: #0369a1;
  border-color: #bae6fd;
  color: #f8fafc;
}
.aw-atlas-input,
.aw-atlas-textarea {
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
}
.aw-atlas-input {
  flex: 1 1 180px;
  min-height: 30px;
}
.aw-atlas-textarea {
  width: 100%;
  min-height: 64px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  box-sizing: border-box;
}
.aw-atlas-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.aw-atlas-item {
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-atlas-item-meta {
  font-size: 12px;
  color: #cbd5e1;
  overflow-wrap: anywhere;
}
.aw-atlas-status {
  margin-top: 8px;
  min-height: 16px;
  font-size: 12px;
  color: #fde68a;
  overflow-wrap: anywhere;
}
@media (max-width: 600px), (pointer: coarse) {
  .aw-atlas-trigger { max-width: calc(100dvw - 20px); min-height: 44px; }
  .aw-atlas-btn, .aw-atlas-chip, .aw-atlas-input, .aw-atlas-search-input { min-height: 44px; }
  dialog.aw-atlas-dialog,
  .aw-atlas-dialog {
    width: calc(100dvw - 24px);
    max-width: calc(100dvw - 24px);
    padding: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-atlas-trigger,
  .aw-atlas-btn,
  .aw-atlas-chip {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-atlas-dialog,
  .aw-atlas-card,
  .aw-atlas-landmark-item,
  .aw-atlas-item,
  .aw-atlas-map-wrap,
  .aw-atlas-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-atlas-trigger,
  .aw-atlas-trigger:hover,
  .aw-atlas-btn,
  .aw-atlas-btn:hover,
  .aw-atlas-chip,
  .aw-atlas-chip:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-atlas-trigger:hover,
  .aw-atlas-btn:hover,
  .aw-atlas-chip:hover {
    border-color: Highlight;
  }
  .aw-atlas-chip[aria-pressed="true"],
  .aw-atlas-chip[aria-pressed="true"]:hover,
  .aw-atlas-btn-primary,
  .aw-atlas-btn-primary:hover {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  .aw-atlas-search-input,
  .aw-atlas-input,
  .aw-atlas-textarea {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-atlas-search-input::placeholder,
  .aw-atlas-input::placeholder,
  .aw-atlas-textarea::placeholder {
    color: GrayText;
  }
  .aw-atlas-sector-summary {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid GrayText;
  }
  .aw-atlas-trigger:focus-visible,
  .aw-atlas-btn:focus-visible,
  .aw-atlas-btn-primary:focus-visible,
  .aw-atlas-chip:focus-visible,
  .aw-atlas-input:focus-visible,
  .aw-atlas-search-input:focus-visible,
  .aw-atlas-textarea:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

/**
 * Injects the Ring Atlas stylesheet once per Document and returns a release hook.
 */
export function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = ATLAS_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseStyle(doc);
}

/**
 * Releases one reference to the Ring Atlas stylesheet for `doc`, removing it on zero.
 */
export function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already-detached style nodes.
    }
  }
}
