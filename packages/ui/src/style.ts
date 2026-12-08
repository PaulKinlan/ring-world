// The overlay's CSS, kept with the code so the package has no asset pipeline. Every rule
// is under `.aw-ui`, so nothing leaks into the page.
export const UI_CSS = `
.aw-ui {
  --aw-bg: rgb(12 14 20 / 0.62);
  --aw-bg-strong: rgb(12 14 20 / 0.82);
  --aw-line: rgb(255 255 255 / 0.12);
  --aw-text: #eef1f6;
  --aw-dim: #a9b1c0;
  --aw-accent: #ffc46b;
  --aw-good: #7fd49a;
  --aw-warn: #ffb057;
  --aw-bad: #ff6f6f;
  position: absolute;
  inset: 0;
  pointer-events: none;
  font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--aw-text);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
  z-index: 10;
}
.aw-ui *, .aw-ui *::before, .aw-ui *::after { box-sizing: border-box; }
.aw-area {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(340px, calc(100vw - 24px));
}
.aw-top-left { top: 12px; left: 12px; }
.aw-top-right { top: 12px; right: 12px; align-items: flex-end; }
.aw-bottom-left { bottom: 12px; left: 12px; }
.aw-bottom-right { bottom: 12px; right: 12px; align-items: flex-end; }
.aw-panel {
  pointer-events: auto;
  background: var(--aw-bg);
  backdrop-filter: blur(10px) saturate(1.2);
  border: 1px solid var(--aw-line);
  border-radius: 10px;
  padding: 10px 12px;
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
}
.aw-panel[hidden] { display: none; }
.aw-panel:empty { display: none; }
.aw-panel h2 {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-row { display: flex; align-items: center; gap: 8px; }
.aw-row + .aw-row { margin-top: 6px; }
.aw-grow { flex: 1; min-width: 0; }
.aw-ui button, .aw-ui select {
  font: inherit;
  color: var(--aw-text);
  background: rgb(255 255 255 / 0.08);
  border: 1px solid var(--aw-line);
  border-radius: 6px;
  padding: 4px 10px;
  min-height: 28px;
  cursor: pointer;
}
.aw-ui select { padding-right: 6px; }
.aw-ui select option { background: #1a1d26; }
.aw-ui button:hover, .aw-ui select:hover { background: rgb(255 255 255 / 0.16); }
.aw-ui button[aria-pressed="true"] { background: rgb(255 196 107 / 0.25); border-color: var(--aw-accent); }
.aw-ui :focus-visible { outline: 2px solid var(--aw-accent); outline-offset: 2px; }
.aw-ui input[type="range"] { accent-color: var(--aw-accent); width: 100%; margin: 0; }
.aw-ui label { color: var(--aw-dim); white-space: nowrap; }
.aw-label { min-width: 6.5em; }
.aw-title { font-size: 16px; font-weight: 600; letter-spacing: 0.01em; }
.aw-facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 12px;
  margin: 8px 0 0;
}
.aw-facts dt { color: var(--aw-dim); }
.aw-facts dd { margin: 0; text-align: right; }
.aw-value { min-width: 4.5em; text-align: right; }
.aw-toast {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translate(-50%, 8px);
  background: var(--aw-bg-strong);
  border: 1px solid var(--aw-line);
  border-radius: 999px;
  padding: 6px 14px;
  opacity: 0;
  transition: opacity 0.2s, transform 0.2s;
}
.aw-toast.aw-show { opacity: 1; transform: translate(-50%, 0); }
.aw-hud { width: 300px; font-size: 12px; }
.aw-hud canvas { display: block; width: 100%; height: 56px; }
.aw-bars { display: grid; grid-template-columns: 7em 1fr 4.2em; gap: 2px 6px; align-items: center; margin-top: 4px; }
.aw-bars .aw-name { color: var(--aw-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.aw-bar { position: relative; height: 8px; background: rgb(255 255 255 / 0.06); border-radius: 2px; overflow: hidden; }
.aw-bar > i { position: absolute; inset: 0 auto 0 0; background: var(--aw-good); }
.aw-bar > b { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--aw-text); opacity: 0.7; }
.aw-bar.aw-over > i { background: var(--aw-bad); }
.aw-bar.aw-near > i { background: var(--aw-warn); }
.aw-sub { margin-top: 8px; color: var(--aw-dim); font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; }
.aw-link { display: block; width: 300px; margin-top: 6px; font: inherit; color: var(--aw-text); background: rgb(0 0 0 / 0.35); border: 1px solid var(--aw-line); border-radius: 6px; padding: 4px 8px; }
.aw-link[hidden] { display: none; }
.aw-errors { width: 320px; }
.aw-errors ol { margin: 0; padding: 0; list-style: none; max-height: 160px; overflow: auto; }
.aw-errors li { padding: 3px 0; border-top: 1px solid var(--aw-line); color: #ffd2d2; word-break: break-word; }
.aw-errors li small { color: var(--aw-dim); margin-right: 6px; }
@media (prefers-reduced-motion: reduce) { .aw-toast { transition: none; } }
@media (prefers-reduced-transparency: reduce) { .aw-panel { background: var(--aw-bg-strong); backdrop-filter: none; } }
`;
