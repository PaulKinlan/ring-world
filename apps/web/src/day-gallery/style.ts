// Ref-counted stylesheet for the Ring of the Day shared atlas & gallery (`web-day-gallery`, #4923).
// Follows UI hygiene (zero `!important`, zero `.aw-ui[hidden]`, canonical `hud-z-ladder` rungs,
// Clean View `.aw-clean`, `prefers-reduced-motion: reduce`, and `forced-colors: active`).

export const DAY_GALLERY_STYLE_ID = 'aw-dg-style';

export const DAY_GALLERY_CSS = [
  'canvas.aw-dg-arch {',
  '  position: fixed; inset: 0; width: 100%; height: 100%;',
  '  pointer-events: none; z-index: 6;',
  '}',
  'canvas.aw-dg-arch[hidden],',
  'html.aw-clean canvas.aw-dg-arch, body.aw-clean canvas.aw-dg-arch, .aw-clean canvas.aw-dg-arch, body:has(.aw-ui.aw-clean) canvas.aw-dg-arch,',
  'html.aw-clean .aw-dg-offer-bar, body.aw-clean .aw-dg-offer-bar, .aw-clean .aw-dg-offer-bar, body:has(.aw-ui.aw-clean) .aw-dg-offer-bar,',
  'html.aw-clean dialog.aw-dg-dialog, body.aw-clean dialog.aw-dg-dialog, .aw-clean dialog.aw-dg-dialog, body:has(.aw-ui.aw-clean) dialog.aw-dg-dialog {',
  '  display: none;',
  '}',
  '.aw-dg-atlas-strip[hidden], .aw-dg-offer-bar[hidden], .aw-dg-found-section[hidden], .aw-dg-lightbox[hidden] {',
  '  display: none;',
  '}',
  '.aw-dg-atlas-strip {',
  '  margin-top: 8px; padding: 8px 10px; border-radius: 8px;',
  '  border: 1px solid rgba(251, 191, 36, 0.28); background: rgba(15, 23, 42, 0.72);',
  '  color: #e2e8f0; font: 12px/1.35 system-ui, -apple-system, sans-serif;',
  '}',
  '.aw-dg-strip-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
  '.aw-dg-strip-title { font-size: 11px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: #fbbf24; }',
  '.aw-dg-strip-summary { font-size: 11.5px; color: #cbd5e1; font-variant-numeric: tabular-nums; margin-right: auto; }',
  '.aw-dg-band {',
  '  position: relative; height: 14px; margin-top: 7px; border-radius: 999px; overflow: hidden;',
  '  background: linear-gradient(90deg, rgba(30, 41, 59, 0.9), rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.9));',
  '  border: 1px solid rgba(148, 163, 184, 0.28);',
  '}',
  '.aw-dg-band-mark {',
  '  position: absolute; top: 0; bottom: 0; border-radius: 999px;',
  '  background: linear-gradient(180deg, #fef3c7, #f59e0b);',
  '  box-shadow: 0 0 8px rgba(251, 191, 36, 0.55);',
  '}',
  '.aw-dg-sector-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }',
  '.aw-dg-sector-chip {',
  '  display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 999px;',
  '  border: 1px solid rgba(251, 191, 36, 0.3); background: rgba(251, 191, 36, 0.1);',
  '  font-size: 11px; color: #fef3c7;',
  '}',
  '.aw-dg-sector-word { font-weight: 500; }',
  '.aw-dg-sector-count { color: #fbbf24; font-weight: 700; font-variant-numeric: tabular-nums; }',
  '.aw-dg-offer-bar {',
  '  position: fixed; right: 12px; bottom: 64px; z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box; max-width: min(340px, calc(100dvw - 24px));',
  '  padding: 10px 12px; border-radius: 10px; pointer-events: auto;',
  '  border: 1px solid rgba(251, 191, 36, 0.45); background: rgba(11, 15, 22, 0.92);',
  '  color: #f8fafc; backdrop-filter: blur(10px); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);',
  '  display: flex; align-items: center; gap: 10px;',
  '  font: 12.5px/1.35 system-ui, -apple-system, sans-serif;',
  '}',
  '.aw-dg-offer-thumb { width: 56px; height: 34px; object-fit: cover; border-radius: 5px; border: 1px solid rgba(148, 163, 184, 0.36); flex: 0 0 auto; }',
  '.aw-dg-offer-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }',
  '.aw-dg-offer-status { font-size: 11.5px; color: #fde68a; }',
  '.aw-dg-offer-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
  '.aw-dg-btn {',
  '  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;',
  '  min-height: 36px; padding: 5px 12px; border-radius: 7px; cursor: pointer; text-decoration: none;',
  '  border: 1px solid rgba(148, 163, 184, 0.38); background: rgba(30, 41, 59, 0.88); color: #e2e8f0;',
  '  font: 500 12.5px/1.2 system-ui, -apple-system, sans-serif;',
  '}',
  '.aw-dg-btn-sm { min-height: 28px; padding: 3px 9px; font-size: 11.5px; }',
  '.aw-dg-btn[data-primary] { border-color: rgba(251, 191, 36, 0.78); background: rgba(251, 191, 36, 0.18); color: #fef3c7; }',
  '.aw-dg-btn:hover:not(:disabled) { border-color: #fbbf24; }',
  '.aw-dg-btn:focus-visible { outline: 2px solid #fbbf24; outline-offset: 2px; }',
  '.aw-dg-btn:disabled { opacity: 0.5; cursor: default; }',
  '.aw-dg-btn[hidden] { display: none; }',
  'dialog.aw-dg-dialog {',
  '  box-sizing: border-box; width: min(760px, calc(100dvw - 24px)); max-height: calc(100dvh - 24px);',
  '  padding: 18px 20px; border-radius: 14px; border: 1px solid rgba(148, 163, 184, 0.34);',
  '  background: rgba(11, 15, 22, 0.97); color: #e2e8f0; overflow: auto;',
  '  font: 13px/1.45 system-ui, -apple-system, sans-serif;',
  '}',
  'dialog.aw-dg-dialog::backdrop { background: rgba(2, 6, 12, 0.62); }',
  '.aw-dg-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }',
  '.aw-dg-eyebrow-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
  '.aw-dg-date { font-size: 11.5px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: #94a3b8; }',
  '.aw-dg-badge {',
  '  display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;',
  '  font-size: 11px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase;',
  '}',
  '.aw-dg-badge[data-state="live"] { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.45); }',
  '.aw-dg-badge[data-state="frozen"] { background: rgba(148, 163, 184, 0.16); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.38); }',
  '.aw-dg-title { margin: 4px 0 2px; font-size: 22px; font-weight: 700; color: #f8fafc; }',
  '.aw-dg-subtitle { margin: 0; font-size: 12.5px; color: #cbd5e1; }',
  '.aw-dg-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-top: 14px; }',
  '.aw-dg-stat { padding: 8px 10px; border-radius: 9px; border: 1px solid rgba(148, 163, 184, 0.22); background: rgba(30, 41, 59, 0.52); }',
  '.aw-dg-stat-val { font-size: 18px; font-weight: 700; color: #f8fafc; font-variant-numeric: tabular-nums; }',
  '.aw-dg-stat-lbl { font-size: 11px; color: #94a3b8; }',
  '.aw-dg-section-h { margin: 16px 0 8px; font-size: 12px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: #fbbf24; }',
  '.aw-dg-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }',
  '.aw-dg-card {',
  '  margin: 0; border-radius: 9px; overflow: hidden; border: 1px solid rgba(148, 163, 184, 0.28);',
  '  background: rgba(15, 23, 42, 0.8); display: flex; flex-direction: column;',
  '}',
  '.aw-dg-card-btn { padding: 0; border: 0; background: transparent; cursor: pointer; display: block; width: 100%; }',
  '.aw-dg-card-btn:focus-visible { outline: 2px solid #fbbf24; outline-offset: -2px; }',
  '.aw-dg-card-img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; object-fit: cover; background: rgba(15, 23, 42, 0.9); }',
  '.aw-dg-card-meta { padding: 6px 8px; font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; gap: 6px; }',
  '.aw-dg-empty { margin: 6px 0 0; font-size: 12.5px; color: #94a3b8; }',
  '.aw-dg-shift-note { margin: 12px 0 0; padding: 8px 10px; border-radius: 8px; background: rgba(148, 163, 184, 0.12); color: #cbd5e1; font-size: 12px; }',
  '.aw-dg-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(148, 163, 184, 0.2); }',
  '.aw-dg-foot-note { margin: 0; font-size: 11.5px; color: #94a3b8; }',
  '.aw-dg-foot-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
  '.aw-dg-lightbox { margin-top: 12px; padding: 10px; border-radius: 10px; border: 1px solid rgba(251, 191, 36, 0.4); background: rgba(2, 6, 12, 0.85); text-align: center; }',
  '.aw-dg-lightbox-img { max-width: 100%; max-height: 50dvh; border-radius: 6px; display: block; margin: 0 auto 8px; }',
  '@media (max-width: 560px) {',
  '  .aw-dg-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
  '  dialog.aw-dg-dialog { padding: 14px; }',
  '  .aw-dg-btn-sm { min-height: 36px; }',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .aw-dg-btn, .aw-dg-band-mark { transition: none; }',
  '}',
  '@media (forced-colors: active) {',
  '  .aw-dg-atlas-strip, .aw-dg-offer-bar, dialog.aw-dg-dialog, .aw-dg-stat, .aw-dg-card, .aw-dg-shift-note, .aw-dg-lightbox {',
  '    forced-color-adjust: auto; background: Canvas; color: CanvasText; border-color: CanvasText;',
  '  }',
  '  .aw-dg-strip-title, .aw-dg-strip-summary, .aw-dg-title, .aw-dg-subtitle, .aw-dg-date, .aw-dg-stat-val, .aw-dg-stat-lbl, .aw-dg-section-h, .aw-dg-empty, .aw-dg-foot-note, .aw-dg-offer-status, .aw-dg-card-meta {',
  '    color: CanvasText; background: Canvas;',
  '  }',
  '  .aw-dg-band-mark { forced-color-adjust: none; background: Highlight; }',
  '  .aw-dg-btn { background: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-dg-btn:hover:not(:disabled) { border-color: Highlight; }',
  '  .aw-dg-btn:focus-visible, .aw-dg-card-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');

const styleRefs = new WeakMap<Document, number>();

export function acquireDayGalleryStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  styleRefs.set(doc, (styleRefs.get(doc) ?? 0) + 1);
  if (!doc.getElementById(DAY_GALLERY_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = DAY_GALLERY_STYLE_ID;
    style.textContent = DAY_GALLERY_CSS;
    doc.head.append(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (styleRefs.get(doc) ?? 1) - 1;
    if (left > 0) {
      styleRefs.set(doc, left);
      return;
    }
    styleRefs.delete(doc);
    doc.getElementById(DAY_GALLERY_STYLE_ID)?.remove();
  };
}
