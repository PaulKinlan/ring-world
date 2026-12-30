export const panelCss = `
/* Stay in the play column rather than covering the controls with a top-layer modal. */
.aw-ui .aw-top-right > dialog.aw-sidekick,
dialog.aw-sidekick {
  position: static;
  flex: 0 1 auto;
  min-block-size: 0;
  box-sizing: border-box;
  inline-size: min(23em, 100%);
  max-block-size: min(36em, 70dvh);
  overflow: auto;
  overscroll-behavior: contain;
  pointer-events: auto;
  margin: 0;
  padding: 1em;
  font: inherit;
  line-height: 1.45;
  overflow-wrap: anywhere;
  color-scheme: dark;
  color: var(--aw-text, #f3f6fb);
  background: var(--aw-bg-strong, #0a0d14);
  border: 1px solid var(--aw-line, #46505f);
  border-radius: var(--aw-radius, .8em);
}
.aw-clean .aw-sidekick { display: none; }
.aw-sidekick :is(h2,h3,p,ol) { margin: 0; }
.aw-sidekick h2 { font-size: 1.25em; }
.aw-sidekick h3, .aw-sidekick label { font-size: 1em; margin-block-start: 1em; }
.aw-sidekick :is(header,.aw-sidekick-actions,label) { display: flex; align-items: center; gap: .65em; }
.aw-sidekick header { justify-content: space-between; flex-wrap: wrap; }
.aw-sidekick .aw-sidekick-actions { margin-block-start: .75em; flex-wrap: wrap; }
.aw-sidekick [role=status] { margin-block-start: .5em; }
.aw-sidekick [role=status] p { color: var(--aw-accent, #ffc872); }
.aw-sidekick strong { font-size: 1.15em; }
.aw-sidekick ol { padding-inline-start: 1.6em; }
.aw-sidekick li::marker { color: var(--aw-accent, #ffc872); }
.aw-sidekick p[dir] { white-space: pre-wrap; }
.aw-sidekick label { border-block-start: 1px solid var(--aw-line, #46505f); padding-block-start: .6em; font-weight: 600; }
.aw-sidekick label + p { color: var(--aw-dim, #c3ccdc); }
.aw-sidekick input[type="checkbox"] { flex: none; inline-size: 1.25em; block-size: 1.25em; accent-color: var(--aw-accent, #ffc872); }
dialog.aw-sidekick :is(label,button) { min-block-size: 44px; }
dialog.aw-sidekick button {
  font: inherit; padding: .45em .8em; max-inline-size: 100%; white-space: normal;
  color: inherit; background: var(--aw-control-bg, #252933);
  border: 1px solid var(--aw-control-line, #808897); border-radius: var(--aw-control-radius, .48em);
}
.aw-sidekick button:enabled, .aw-sidekick label:has(:enabled) { cursor: pointer; }
.aw-sidekick button:disabled { opacity: .65; }
.aw-sidekick button:enabled:hover { background: var(--aw-control-hover, #3a404a); }
dialog.aw-sidekick :focus-visible { outline: 3px solid var(--aw-accent, #ffc872); outline-offset: 2px; }
@media (max-width: 640px) {
  .aw-ui .aw-top-right:has(> .aw-sidekick[open]) { max-block-size: calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
  .aw-ui .aw-top-right > dialog.aw-sidekick, dialog.aw-sidekick {
    align-self: end;
    inline-size: calc(100dvw - 24px - env(safe-area-inset-left) - env(safe-area-inset-right));
    max-inline-size: none;
    margin-inline-end: env(safe-area-inset-right);
    padding: .8em;
  }
}
`;
