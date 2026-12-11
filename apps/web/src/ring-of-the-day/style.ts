// Styles for the ring of the day card and calendar. One ref-counted <style> per document.
// Colours follow the HUD panels around it (packages/ui): dark slate glass, amber accent.

export const RING_OF_THE_DAY_STYLE_ID = 'aw-rotd-style';

const KIND_COLOURS = [
  '.aw-rotd-dot[data-kind="small"] { background: #7dd3fc; }',
  '.aw-rotd-dot[data-kind="bishop"] { background: #a5b4fc; }',
  '.aw-rotd-dot[data-kind="tuned"] { background: #6ee7b7; }',
  '.aw-rotd-dot[data-kind="orbital"] { background: #fcd34d; }',
  '.aw-rotd-dot[data-kind="cylinder"] { background: #f9a8d4; border-radius: 2px; }',
];

export const RING_OF_THE_DAY_CSS = [
  '.aw-rotd {',
  '  position: fixed; top: 12px; left: 12px; z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box; width: min(338px, calc(100dvw - 24px)); padding: 8px 12px;',
  '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.28);',
  '  background: rgba(11,15,22,0.86); color: #e2e8f0; backdrop-filter: blur(8px);',
  '  font: 12.5px/1.4 system-ui, -apple-system, sans-serif; pointer-events: auto;',
  '}',
  '.aw-area .aw-rotd { position: static; top: auto; left: auto; z-index: auto; width: 100%; flex: 0 0 auto; }',
  '.aw-rotd[hidden], .aw-rotd [hidden], html.aw-clean .aw-rotd, body.aw-clean .aw-rotd, .aw-clean .aw-rotd, body:has(.aw-ui.aw-clean) .aw-rotd { display: none; }',
  '.aw-rotd-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }',
  '.aw-rotd-eyebrow { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #fbbf24; }',
  '.aw-rotd-count { font-size: 11px; color: #94a3b8; text-align: right; font-variant-numeric: tabular-nums; }',
  '.aw-rotd-main { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 3px; }',
  '.aw-rotd-name { margin: 0; min-width: 0; font-size: 16px; font-weight: 650; letter-spacing: 0.01em; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.aw-rotd-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; margin-top: 3px; font-size: 12px; color: #cbd5e1; }',
  '.aw-rotd-detail .aw-rotd-name { margin-top: 4px; white-space: normal; }',
  '.aw-rotd-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: #94a3b8; }',
  ...KIND_COLOURS,
  '.aw-rotd-note { margin: 6px 0 0; padding: 5px 8px; border-radius: 6px; background: rgba(251,191,36,0.12); color: #fde68a; }',
  '.aw-rotd-actions { display: flex; flex: 0 0 auto; gap: 6px; }',
  '.aw-rotd-detail .aw-rotd-actions { margin-top: 8px; }',
  '.aw-rotd-btn, .aw-ui .aw-rotd-btn {',
  '  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;',
  '  min-height: 28px; padding: 3px 10px; border-radius: 6px; cursor: pointer; text-decoration: none;',
  '  border: 1px solid rgba(148,163,184,0.36); background: rgba(30,41,59,0.85); color: #e2e8f0;',
  '  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;',
  '}',
  '.aw-rotd-btn[data-primary], .aw-ui .aw-rotd-btn[data-primary] { border-color: rgba(251,191,36,0.7); background: rgba(251,191,36,0.16); color: #fef3c7; }',
  '.aw-rotd-btn:hover, .aw-ui .aw-rotd-btn:hover { border-color: #fbbf24; }',
  '.aw-rotd-btn:focus-visible, .aw-ui .aw-rotd-btn:focus-visible { outline: 2px solid #fbbf24; outline-offset: 2px; }',
  '.aw-rotd-btn:disabled, .aw-ui .aw-rotd-btn:disabled { opacity: 0.45; cursor: default; }',
  '.aw-rotd-btn[hidden], .aw-ui .aw-rotd-btn[hidden] { display: none; }',
  '.aw-rotd-x, .aw-ui .aw-rotd-x { min-height: 22px; width: 22px; padding: 0; border-color: transparent; background: transparent; color: #cbd5e1; font-size: 14px; }',
  '.aw-rotd[data-collapsed] { padding: 4px 6px 4px 12px; }',
  '.aw-rotd[data-collapsed] .aw-rotd-body { display: none; }',
  '.aw-rotd[data-collapsed] .aw-rotd-head { align-items: center; }',

  'dialog.aw-rotd-cal {',
  '  box-sizing: border-box; width: min(600px, calc(100dvw - 24px)); max-height: calc(100dvh - 24px);',
  '  padding: 16px; border-radius: 12px; border: 1px solid rgba(148,163,184,0.34); overflow: auto;',
  '  background: rgba(11,15,22,0.96); color: #e2e8f0; font: 13px/1.45 system-ui, -apple-system, sans-serif;',
  '}',
  'dialog.aw-rotd-cal::backdrop { background: rgba(2,6,12,0.55); }',
  'html.aw-clean dialog.aw-rotd-cal, body.aw-clean dialog.aw-rotd-cal, .aw-clean dialog.aw-rotd-cal { display: none; }',
  '.aw-rotd-cal-head { display: flex; align-items: center; gap: 8px; }',
  '.aw-rotd-cal-title { flex: 1 1 auto; margin: 0; font-size: 16px; font-weight: 650; color: #f8fafc; }',
  '.aw-rotd-cal-month { min-width: 9.5em; text-align: center; font-weight: 600; font-variant-numeric: tabular-nums; }',
  '.aw-rotd-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin-top: 12px; }',
  '.aw-rotd-cal-dow { padding: 2px 0; text-align: center; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #94a3b8; }',
  '.aw-rotd-cell, .aw-ui .aw-rotd-cell {',
  '  box-sizing: border-box; display: flex; flex-direction: column; align-items: flex-start; gap: 2px;',
  '  min-height: 62px; padding: 5px 6px; border-radius: 8px; text-align: left; cursor: pointer;',
  '  border: 1px solid rgba(148,163,184,0.22); background: rgba(30,41,59,0.55); color: #e2e8f0;',
  '  font: 11px/1.25 system-ui, -apple-system, sans-serif; overflow: hidden;',
  '}',
  '.aw-rotd-cell:hover:not(:disabled) { border-color: #fbbf24; }',
  '.aw-rotd-cell:focus-visible { outline: 2px solid #fbbf24; outline-offset: 1px; }',
  '.aw-rotd-cell:disabled { cursor: default; background: transparent; border-style: dashed; color: #64748b; }',
  '.aw-rotd-cell[aria-pressed="true"] { border-color: #fbbf24; background: rgba(251,191,36,0.14); }',
  '.aw-rotd-cell[aria-current="date"] .aw-rotd-cell-num { color: #fbbf24; }',
  '.aw-rotd-cell-top { display: flex; align-items: center; gap: 5px; width: 100%; }',
  '.aw-rotd-cell-num { font-size: 12.5px; font-weight: 650; font-variant-numeric: tabular-nums; }',
  '.aw-rotd-cell-seen { margin-left: auto; color: #6ee7b7; font-weight: 650; font-variant-numeric: tabular-nums; }',
  '.aw-rotd-cell-name { color: #cbd5e1; overflow-wrap: anywhere; }',
  '.aw-rotd-detail { margin-top: 12px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(148,163,184,0.22); background: rgba(30,41,59,0.45); }',
  '.aw-rotd-detail-date { font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #94a3b8; }',
  '.aw-rotd-thumbs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }',
  '.aw-rotd-thumb { display: block; width: 88px; height: 50px; object-fit: cover; border-radius: 4px; border: 1px solid rgba(148,163,184,0.34); background: rgba(15,23,42,0.7); }',
  '.aw-rotd-foot { margin: 10px 0 0; font-size: 11.5px; color: #94a3b8; }',
  '@media (max-width: 520px) {',
  '  dialog.aw-rotd-cal { padding: 12px; }',
  '  .aw-rotd-cell, .aw-ui .aw-rotd-cell { min-height: 46px; padding: 4px; }',
  '  .aw-rotd-cell-name { display: none; }',
  '  .aw-rotd-btn, .aw-ui .aw-rotd-btn { min-height: 36px; }',
  '}',
  '@media (forced-colors: active) {',
  '  .aw-rotd, dialog.aw-rotd-cal, .aw-rotd-detail { forced-color-adjust: auto; background: Canvas; color: CanvasText; border-color: CanvasText; }',
  '  .aw-rotd-thumb { border-color: CanvasText; background: Canvas; }',
  '  .aw-rotd-eyebrow, .aw-rotd-count, .aw-rotd-name, .aw-rotd-meta, .aw-rotd-note, .aw-rotd-cell-name, .aw-rotd-cell-seen, .aw-rotd-foot, .aw-rotd-detail-date, .aw-rotd-cal-dow { color: CanvasText; background: Canvas; }',
  '  .aw-rotd-dot { forced-color-adjust: none; }',
  '  .aw-rotd-btn, .aw-ui .aw-rotd-btn, .aw-rotd-cell, .aw-ui .aw-rotd-cell { background: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-rotd-btn:hover, .aw-ui .aw-rotd-btn:hover, .aw-rotd-cell:hover:not(:disabled), .aw-ui .aw-rotd-cell:hover:not(:disabled) { background: ButtonFace; color: ButtonText; border-color: Highlight; }',
  '  .aw-rotd-cell:disabled, .aw-ui .aw-rotd-cell:disabled, .aw-rotd-btn:disabled, .aw-ui .aw-rotd-btn:disabled { opacity: 1; background: ButtonFace; color: GrayText; border-color: GrayText; }',
  '  .aw-rotd-cell[aria-pressed="true"] { border-color: Highlight; outline: 2px solid Highlight; }',
  '  .aw-rotd-btn:focus-visible, .aw-ui .aw-rotd-btn:focus-visible, .aw-rotd-cell:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');

const refs = new WeakMap<Document, number>();

/** Adds the stylesheet (once per document) and returns the function that gives it back. */
export function acquireRingOfTheDayStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  refs.set(doc, (refs.get(doc) ?? 0) + 1);
  if (!doc.getElementById(RING_OF_THE_DAY_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = RING_OF_THE_DAY_STYLE_ID;
    style.textContent = RING_OF_THE_DAY_CSS;
    doc.head.append(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (refs.get(doc) ?? 1) - 1;
    if (left > 0) {
      refs.set(doc, left);
      return;
    }
    refs.delete(doc);
    doc.getElementById(RING_OF_THE_DAY_STYLE_ID)?.remove();
  };
}
