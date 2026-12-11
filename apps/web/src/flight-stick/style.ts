// Styles for the flight stick section of the controls guide (task web-flight-stick).
export const FLIGHT_STICK_STYLE_ID = 'aw-fs-style';

export const FLIGHT_STICK_CSS = [
  '.aw-fs-section { margin-top: 18px; padding-top: 14px; border-top: 1px solid rgba(148,163,184,0.28); }',
  '.aw-fs-section h3 { margin: 0 0 6px; }',
  '.aw-fs-status, .aw-fs-hint { margin: 0 0 10px; color: #b6c2d6; font-size: 13px; line-height: 1.45; max-width: 68ch; }',
  '.aw-fs-device { margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.28); background: rgba(2,6,23,0.5); }',
  '.aw-fs-name { display: block; font-weight: 700; }',
  '.aw-fs-meta { display: block; margin: 2px 0 8px; color: #94a3b8; font-size: 12px; }',
  '.aw-fs-row { display: grid; grid-template-columns: 5.5em minmax(80px, 1fr) 3.2em auto auto; gap: 8px; align-items: center; margin: 4px 0; font-size: 13px; }',
  '@media (max-width: 560px) { .aw-fs-row { grid-template-columns: 5.5em 1fr 3.2em; } }',
  '.aw-fs-bar { position: relative; height: 12px; border-radius: 6px; background: #020617; overflow: hidden; border: 1px solid rgba(148,163,184,0.25); }',
  '.aw-fs-bar i { position: absolute; top: 0; bottom: 0; left: 50%; width: 0; background: #fbbf24; }',
  '.aw-fs-bar[data-centred="true"]::after { content: ""; position: absolute; left: 50%; top: 0; bottom: 0; width: 1px; background: #64748b; }',
  '.aw-fs-value { text-align: right; font: 12px ui-monospace, monospace; font-variant-numeric: tabular-nums; color: #cbd5e1; }',
  '.aw-fs-row select, .aw-fs-reset { min-height: 28px; padding: 2px 8px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.45); background: #101724; color: #f4f7fc; font: inherit; }',
  '.aw-fs-row label { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }',
  '.aw-fs-row select:focus-visible, .aw-fs-row input:focus-visible, .aw-fs-reset:focus-visible { outline: 2px solid #fbbf24; outline-offset: 2px; }',
  '.aw-fs-reset { cursor: pointer; margin-top: 6px; }',
  '.aw-fs-reset[hidden] { display: none; }',
].join('\n');

export function acquireFlightStickStyle(doc: Document): () => void {
  let el = doc.getElementById(FLIGHT_STICK_STYLE_ID) as
    | (HTMLStyleElement & { awRefs?: number })
    | null;
  if (!el) {
    el = doc.createElement('style');
    el.id = FLIGHT_STICK_STYLE_ID;
    el.textContent = FLIGHT_STICK_CSS;
    doc.head.append(el);
  }
  el.awRefs = (el.awRefs ?? 0) + 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = doc.getElementById(FLIGHT_STICK_STYLE_ID) as
      | (HTMLStyleElement & { awRefs?: number })
      | null;
    if (!cur) return;
    cur.awRefs = (cur.awRefs ?? 1) - 1;
    if (cur.awRefs <= 0) cur.remove();
  };
}
