// Styles for "Connect a keyboard" (task web-midi-instruments). One <style> per document.
// Inside the echo stones bar the button takes the panel's own button look (`.aw-ui button`);
// the rules for `.aw-midi-float` are the fallback when the echo stones panel is not there.

export const MIDI_STYLE_ID = 'aw-midi-style';

export const MIDI_CSS = [
  '.aw-midi { display: inline-flex; align-items: center; gap: 0.5em; flex-wrap: wrap; pointer-events: auto; }',
  '.aw-midi[hidden], html.aw-clean .aw-midi, .aw-clean .aw-midi { display: none; }',
  '.aw-midi-btn { display: inline-flex; align-items: center; gap: 0.4em; min-height: max(28px, 2.1em); font-weight: 600; }',
  '.aw-midi-btn[aria-pressed="true"] { border-color: var(--aw-accent, #fbbf24); color: #fef3c7; }',
  '.aw-midi-status { font-size: 0.88em; color: #fde68a; max-width: 30em; }',
  '.aw-midi-status:empty { display: none; }',
  '.aw-midi-float {',
  '  position: fixed; z-index: var(--aw-z-hud-pill, 15);',
  '  left: max(8px, env(safe-area-inset-left, 0px)); bottom: max(56px, calc(env(safe-area-inset-bottom, 0px) + 56px));',
  '  font: 14px/1.35 system-ui, -apple-system, sans-serif; color: var(--aw-text, #e2e8f0);',
  '}',
  '.aw-midi-float .aw-midi-btn {',
  '  padding: 0 1em; min-height: 40px; border-radius: 999px; cursor: pointer; color: inherit; font: inherit; font-weight: 600;',
  '  border: 1px solid var(--aw-line, rgba(148,163,184,0.36)); background: var(--aw-bg, rgba(11,15,22,0.82));',
  '  backdrop-filter: blur(14px) saturate(1.25);',
  '}',
  '.aw-midi-float .aw-midi-btn:focus-visible { outline: 2px solid var(--aw-accent, #fbbf24); outline-offset: 2px; }',
  '.aw-midi-float .aw-midi-status { padding: 4px 10px; border-radius: 10px; background: var(--aw-bg, rgba(11,15,22,0.82)); }',
  // A stone's marker while a key sounds it.
  '.aw-ui button.aw-echo-marker.aw-midi-lit { border-color: #fbbf24; box-shadow: 0 0 0 2px rgb(251 191 36 / 0.55), 0 0 18px rgb(251 191 36 / 0.7); }',
  '.aw-ui button.aw-echo-marker.aw-midi-lit .aw-echo-marker-dot { background: #fbbf24; }',
  '@media (prefers-reduced-motion: no-preference) { .aw-ui button.aw-echo-marker { transition: box-shadow 120ms ease-out; } }',
].join('\n');

/** Adds the style once; returns a function that removes it when the last user lets go. */
export function acquireMidiStyle(doc: Document): () => void {
  let el = doc.getElementById(MIDI_STYLE_ID) as (HTMLStyleElement & { awRefs?: number }) | null;
  if (!el) {
    el = doc.createElement('style');
    el.id = MIDI_STYLE_ID;
    el.textContent = MIDI_CSS;
    doc.head.append(el);
  }
  el.awRefs = (el.awRefs ?? 0) + 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = doc.getElementById(MIDI_STYLE_ID) as
      | (HTMLStyleElement & { awRefs?: number })
      | null;
    if (!cur) return;
    cur.awRefs = (cur.awRefs ?? 1) - 1;
    if (cur.awRefs <= 0) cur.remove();
  };
}
