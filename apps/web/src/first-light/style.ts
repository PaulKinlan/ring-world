// Ref-counted stylesheet for `?flags=first-light` top-center HUD pill (#3088, #5106, #6551).

/** Style tag ID for the ref-counted `?flags=first-light` stylesheet. */
export const FIRST_LIGHT_STYLE_ID = 'aw-first-light-style';

export const FIRST_LIGHT_CSS = [
  '.aw-first-light {',
  '  position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box;',
  '  display: inline-flex; align-items: center; gap: 10px;',
  '  max-width: min(560px, calc(100dvw - 32px)); padding: 7px 12px 7px 14px;',
  '  border-radius: 999px; border: 1px solid rgba(148,163,184,0.34);',
  '  background: rgba(11,15,24,0.86); background-color: rgba(11,15,24,0.86); color: #f1f5f9;',
  '  backdrop-filter: blur(8px); font: 500 12.5px/1.35 system-ui, -apple-system, sans-serif;',
  '  pointer-events: auto; user-select: none; box-shadow: 0 6px 20px rgba(0,0,0,0.35);',
  '  transition: opacity 220ms ease-out, border-color 220ms ease-out;',
  '}',
  'body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: 108px; }',
  '.aw-first-light[data-step="complete"] { border-color: rgba(126,242,166,0.65); }',
  'aside.aw-first-light[hidden], html.aw-clean .aw-first-light, body.aw-clean .aw-first-light, .aw-clean .aw-first-light, body:has(.aw-ui.aw-clean) .aw-first-light { display: none; }',
  '.aw-fl-dots { display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto; }',
  '.aw-fl-dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(148,163,184,0.38); }',
  '.aw-fl-dot[data-state="active"] { background: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,0.28); }',
  '.aw-fl-dot[data-state="done"] { background: #7ef2a6; }',
  '.aw-fl-text { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #f8fafc; }',
  '.aw-fl-dismiss {',
  '  flex: 0 0 auto; width: 22px; height: 22px; padding: 0; box-sizing: border-box;',
  '  display: inline-flex; align-items: center; justify-content: center;',
  '  border-radius: 50%; border: 1px solid transparent; background: transparent;',
  '  color: #cbd5e1; font: 600 14px/1 system-ui, sans-serif; cursor: pointer;',
  '}',
  '.aw-fl-dismiss:hover { background: rgba(148,163,184,0.2); color: #ffffff; }',
  '.aw-fl-dismiss:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
  '@media (max-width: 640px) {',
  '  .aw-first-light { top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px)); max-width: calc(100dvw - 24px); padding: 4px 8px 4px 12px; font-size: 12px; }',
  '  body:has(.aw-mobile-hint:not([hidden])) .aw-first-light { top: max(76px, calc(env(safe-area-inset-top, 0px) + 76px)); }',
  '  body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: max(144px, calc(env(safe-area-inset-top, 0px) + 132px)); }',
  '  .aw-fl-dismiss { min-width: 44px; min-height: 44px; }',
  '}',
  '@media (prefers-reduced-motion: reduce) { .aw-first-light { transition: none; } }',
  '@media (forced-colors: active) {',
  '  .aw-first-light { forced-color-adjust: auto; background: Canvas; background-color: Canvas; color: CanvasText; border-color: CanvasText; box-shadow: none; }',
  '  .aw-fl-text { forced-color-adjust: auto; color: CanvasText; }',
  '  .aw-fl-dot[data-state="active"], .aw-fl-dot[data-state="done"] { forced-color-adjust: auto; background: Highlight; box-shadow: none; }',
  '  .aw-fl-dismiss, .aw-fl-dismiss:hover, .aw-fl-dismiss:focus-visible { forced-color-adjust: auto; background: ButtonFace; background-color: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-fl-dismiss:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');

const firstLightStyleRefs = new WeakMap<Document, number>();

export function acquireFirstLightStyle(doc: Document): boolean {
  if (!doc.head || typeof doc.head.append !== 'function') return false;
  const prev = firstLightStyleRefs.get(doc) ?? 0;
  firstLightStyleRefs.set(doc, prev + 1);
  if (!doc.getElementById(FIRST_LIGHT_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = FIRST_LIGHT_STYLE_ID;
    style.textContent = FIRST_LIGHT_CSS;
    doc.head.append(style);
  }
  return true;
}

export function releaseFirstLightStyle(doc: Document | undefined): void {
  if (!doc) return;
  const prev = firstLightStyleRefs.get(doc) ?? 0;
  if (prev <= 1) {
    firstLightStyleRefs.delete(doc);
    try {
      doc.getElementById?.(FIRST_LIGHT_STYLE_ID)?.remove();
    } catch {
      // Ignore teardown errors on minimal stub documents.
    }
  } else {
    firstLightStyleRefs.set(doc, prev - 1);
  }
}
