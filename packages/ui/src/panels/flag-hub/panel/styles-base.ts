// First half of the Flag Explorer CSS (`?flags=flag-hub`, #1414); `styles.ts` appends the rest.
export const FLAG_HUB_CSS_BASE = `
.aw-panel.aw-p-flag-hub {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-flag-hub[hidden],
.aw-clean .aw-panel.aw-p-flag-hub,
html.aw-clean .aw-panel.aw-p-flag-hub,
body.aw-clean .aw-panel.aw-p-flag-hub,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-flag-hub,
.aw-ui.aw-clean .aw-panel.aw-p-flag-hub,
.aw-clean dialog.aw-flaghub-dialog,
html.aw-clean dialog.aw-flaghub-dialog,
body.aw-clean dialog.aw-flaghub-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-flaghub-dialog,
.aw-ui.aw-clean dialog.aw-flaghub-dialog {
  display: none;
}
.aw-ui button.aw-flaghub-open,
button.aw-flaghub-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.42em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-flaghub-open:hover:not(:disabled),
button.aw-flaghub-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-flaghub-dialog {
  box-sizing: border-box;
  width: min(46rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 140px);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #75b4de;
  background: #0e1420;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-flaghub-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-flaghub-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-flaghub-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-flaghub-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-flaghub-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-flaghub-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-flaghub-sub {
  margin: 0.25rem 0 0.7rem;
  font-size: 0.85em;
  color: #cbd7ea;
}
.aw-flaghub-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  margin-bottom: 0.75rem;
}
.aw-flaghub-query {
  flex: 1 1 16rem;
  padding: 0.38rem 0.6rem;
  border-radius: 0.45em;
  border: 1px solid #3d5678;
  background: #0b101b;
  color: #bae6fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8em;
  word-break: break-all;
}
.aw-flaghub-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.aw-ui button.aw-flaghub-close,
.aw-ui button.aw-flaghub-clear,
.aw-ui button.aw-flaghub-keep,
button.aw-flaghub-close,
button.aw-flaghub-clear,
button.aw-flaghub-keep {
  padding: 0.36em 0.68em;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  background-color: #1a2438;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-flaghub-keep[aria-pressed="true"],
button.aw-flaghub-keep[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-flaghub-section-title {
  margin: 0.75rem 0 0.4rem;
  font-size: 0.86em;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: #bae6fd;
}
.aw-flaghub-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.45rem;
}
.aw-ui button.aw-flaghub-preset,
button.aw-flaghub-preset {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.22rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.55em;
  border: 1px solid #5d7ea8;
  background: #141f32;
  background-color: #141f32;
  color: #f4f7fc;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-flaghub-preset[aria-pressed="true"],
button.aw-flaghub-preset[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #163a52;
  background-color: #163a52;
  color: #f7fbff;
}
.aw-flaghub-preset-name {
  font-size: 0.9em;
  font-weight: 700;
  color: inherit;
}
.aw-flaghub-preset-desc,
.aw-flaghub-chip-desc {
  font-size: 0.76em;
  line-height: 1.3;
  color: #d1def0;
}
.aw-flaghub-milestones {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.aw-flaghub-group {
  padding: 0.65rem 0.72rem;
  border-radius: 0.65em;
  border: 1px solid #354768;
  background: #131b2b;
}
.aw-flaghub-group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem;
  margin-bottom: 0.45rem;
}
.aw-flaghub-group-title {
  margin: 0;
  font-size: 0.92em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-flaghub-group-summary {
  font-size: 0.78em;
  color: #cbd7ea;
}
.aw-flaghub-chips {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: 0.42rem;
}
.aw-ui button.aw-flaghub-chip,
button.aw-flaghub-chip {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  padding: 0.48rem 0.6rem;
  border-radius: 0.5em;
  border: 1px solid #5b7196;
  background: #1a2438;
  background-color: #1a2438;
  color: #e8eef8;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-flaghub-chip[aria-pressed="true"],
button.aw-flaghub-chip[aria-pressed="true"] {
  border-color: #8ce3ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-flaghub-chip-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-flaghub-chip-name {
  font-size: 0.86em;
  font-weight: 700;
  color: inherit;
}
.aw-flaghub-chip-state {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.42em;
  border-radius: 999px;
  border: 1px solid #5b7196;
  background: #0e1420;
  color: #e8eef8;
}
.aw-ui button.aw-flaghub-chip[aria-pressed="true"] .aw-flaghub-chip-state {
  border-color: #8ce3ff;
  background: #0b2435;
  color: #bbf7d0;
}
.aw-flaghub-extra {
  margin-top: 0.55rem;
  font-size: 0.78em;
  color: #cbd7ea;
}
.aw-flaghub-workbenches {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: 0.42rem;
}
.aw-ui a.aw-flaghub-wb,
a.aw-flaghub-wb {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  padding: 0.48rem 0.6rem;
  border-radius: 0.5em;
  border: 1px solid #5d7ea8;
  background: #141f32;
  background-color: #141f32;
  color: #f4f7fc;
  text-decoration: none;
}
.aw-ui a.aw-flaghub-wb:hover,
a.aw-flaghub-wb:hover {
  border-color: #baefff;
  background: #1c2b45;
  background-color: #1c2b45;
}
.aw-ui a.aw-flaghub-wb:focus-visible,
a.aw-flaghub-wb:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
`;
