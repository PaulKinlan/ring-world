// Styles for the "Look around" button (task web-magic-window). One ref-counted <style>
// per document. Colours follow the phone HUD's Menu pill (packages/ui): dark glass, amber.

export const MAGIC_WINDOW_STYLE_ID = 'aw-mw-style';

export const MAGIC_WINDOW_CSS = [
  '.aw-mw {',
  '  position: fixed; z-index: var(--aw-z-hud-pill, 15);',
  '  top: max(8px, env(safe-area-inset-top, 0px)); left: max(8px, env(safe-area-inset-left, 0px));',
  '  display: flex; flex-direction: column; align-items: flex-start; gap: 6px;',
  // Narrow: on a landscape phone the top centre of the screen belongs to the survey readout.
  '  max-width: min(200px, calc(50vw - 8px)); pointer-events: none;',
  '  font: 14px/1.35 system-ui, -apple-system, sans-serif; color: var(--aw-text, #e2e8f0);',
  '}',
  '.aw-mw[hidden], .aw-mw [hidden], html.aw-clean .aw-mw, body.aw-clean .aw-mw, .aw-clean .aw-mw, body:has(.aw-ui.aw-clean) .aw-mw { display: none; }',
  '.aw-mw-row { display: flex; gap: 8px; }',
  '.aw-mw-recentre { padding: 0; width: 48px; }',
  '.aw-mw-btn {',
  '  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 0.5em;',
  '  min-width: 48px; min-height: 48px; padding: 0 1em; border-radius: 999px; cursor: pointer;',
  '  border: 1px solid var(--aw-line, rgba(148,163,184,0.36));',
  '  background: linear-gradient(180deg, var(--aw-surface-hi, rgba(255,255,255,0.08)), transparent 45%), var(--aw-bg, rgba(11,15,22,0.82));',
  '  color: inherit; font: 600 14px/1.2 system-ui, -apple-system, sans-serif;',
  '  backdrop-filter: blur(14px) saturate(1.25);',
  '  box-shadow: 0 1px 0 inset rgb(255 255 255 / 0.14), 0 8px 22px rgb(0 0 0 / 0.42);',
  '  pointer-events: auto; touch-action: manipulation; -webkit-tap-highlight-color: transparent; user-select: none;',
  '}',
  '.aw-mw-btn:focus-visible { outline: 2px solid var(--aw-accent, #fbbf24); outline-offset: 2px; }',
  '.aw-mw-btn:disabled { opacity: 0.5; cursor: default; }',
  '.aw-mw-btn[aria-pressed="true"] { border-color: var(--aw-accent, #fbbf24); background: rgba(251,191,36,0.2); color: #fef3c7; }',
  '.aw-mw-icon { flex: 0 0 auto; width: 20px; height: 20px; }',
  '.aw-mw-note {',
  '  margin: 0; padding: 6px 10px; border-radius: 10px; pointer-events: none;',
  '  background: var(--aw-bg, rgba(11,15,22,0.82)); border: 1px solid var(--aw-line, rgba(148,163,184,0.28));',
  '  color: #fde68a; font-size: 13px; backdrop-filter: blur(10px);',
  '}',
  '.aw-mw-note:empty { display: none; }',
  // Asked for by the link (?look=window): larger, amber, with one line saying what it does.
  '.aw-mw[data-prominent] .aw-mw-toggle { min-height: 56px; padding: 0 1.25em; font-size: 16px; border-color: var(--aw-accent, #fbbf24); background: rgba(251,191,36,0.24); color: #fef3c7; animation: aw-mw-pulse 2.4s ease-in-out infinite; }',
  '.aw-mw[data-prominent] .aw-mw-icon { width: 24px; height: 24px; }',
  '@keyframes aw-mw-pulse {',
  '  0%, 100% { box-shadow: 0 1px 0 inset rgb(255 255 255 / 0.14), 0 8px 22px rgb(0 0 0 / 0.42), 0 0 0 0 rgba(251,191,36,0.55); }',
  '  50% { box-shadow: 0 1px 0 inset rgb(255 255 255 / 0.14), 0 8px 22px rgb(0 0 0 / 0.42), 0 0 0 10px rgba(251,191,36,0); }',
  '}',
  '@media (prefers-reduced-motion: reduce) { .aw-mw[data-prominent] .aw-mw-toggle { animation: none; } }',
  ':root[data-aw-reduced-motion="true"] .aw-mw[data-prominent] .aw-mw-toggle, [data-aw-reduced-motion="true"] .aw-mw[data-prominent] .aw-mw-toggle { animation: none; }',
  '@media (forced-colors: active) {',
  '  .aw-mw-btn, .aw-mw-note { forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-mw-btn:disabled { opacity: 1; background: ButtonFace; color: GrayText; border-color: GrayText; }',
  '  .aw-mw-btn[aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; }',
  '  .aw-mw-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');

const counts = new WeakMap<Document, number>();

/** Adds the style to `doc` (once, however many callers). Returns the release. */
export function acquireMagicWindowStyle(doc: Document): () => void {
  const n = counts.get(doc) ?? 0;
  counts.set(doc, n + 1);
  if (n === 0 && !doc.getElementById(MAGIC_WINDOW_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = MAGIC_WINDOW_STYLE_ID;
    style.textContent = MAGIC_WINDOW_CSS;
    (doc.head ?? doc.documentElement).append(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (counts.get(doc) ?? 1) - 1;
    if (left > 0) {
      counts.set(doc, left);
      return;
    }
    counts.delete(doc);
    doc.getElementById(MAGIC_WINDOW_STYLE_ID)?.remove();
  };
}
