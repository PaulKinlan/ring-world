// Ref-counted stylesheet for the hull-walk indicator (task web-hull-walk). No !important.
const STYLE_ID = 'aw-hull-walk-style';

const CSS = `
.aw-hw {
  position: fixed;
  left: 50%;
  bottom: 88px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  min-width: 240px;
  max-width: min(92vw, 420px);
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(8, 14, 24, 0.82);
  color: #e6f1ff;
  font: 13px/1.4 system-ui, -apple-system, sans-serif;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
}
.aw-hw-label { font-weight: 600; }
.aw-hw-detail { color: #b6c7dc; margin-top: 2px; }
.aw-hw-bar {
  margin-top: 8px;
  height: 6px;
  border-radius: 3px;
  background: rgba(148, 220, 255, 0.18);
  overflow: hidden;
}
.aw-hw-fill { height: 100%; background: #7dd3fc; transition: width 120ms linear; }
.aw-hw[data-phase='drifting'] .aw-hw-fill { background: #fbbf24; }
.aw-hw-actions { display: flex; gap: 8px; margin-top: 8px; }
.aw-hw-btn {
  min-height: 36px;
  min-width: 36px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(148, 220, 255, 0.45);
  background: rgba(20, 34, 52, 0.9);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.aw-hw-btn[hidden] { display: none; }
.aw-hw-btn:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 2px; }
html.aw-clean .aw-hw,
body.aw-clean .aw-hw,
body:has(.aw-ui.aw-clean) .aw-hw { display: none; }
@media (prefers-reduced-motion: reduce) {
  .aw-hw-fill { transition: none; }
}
@media (forced-colors: active) {
  .aw-hw { border: 1px solid CanvasText; }
  .aw-hw-fill { background: Highlight; }
  .aw-hw-btn { border-color: ButtonText; }
  .aw-hw-btn:focus-visible { outline: 2px solid Highlight; }
}
`;

let refs = 0;
let styleEl: HTMLStyleElement | null = null;

export function acquireHullWalkStyle(doc: Document): () => void {
  refs++;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS;
    doc.head.append(styleEl);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    refs = Math.max(0, refs - 1);
    if (refs === 0 && styleEl) {
      styleEl.remove();
      styleEl = null;
    }
  };
}
