// Dormant Feature & Milestone Flag Explorer panel (`?flags=flag-hub`, #1414).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `FLAG_HUB_EVENT`. Zero `style.ts` edits.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import { formatShortcut } from '../../key-labels.ts';
import type { Panel, PanelInstance, UiApi } from '../../types.ts';
import {
  applyPresetToFlags,
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_EVENT,
  FLAG_HUB_FLAG,
  FLAG_HUB_MILESTONES,
  FLAG_HUB_READY_EVENT,
  type FlagHubApplyDetail,
  type FlagHubControlEntry,
  type FlagHubEntry,
  type FlagHubPanelDetail,
  type FlagHubPreset,
  type FlagHubWorkbench,
  formatFlagsQuery,
  matchingPresetId,
  normalizeFlagHubDetail,
  normalizeFlagList,
  sanitizeWorkbenchHref,
  toggleFlagInList,
} from './types.ts';

const STYLE_ID = 'aw-flag-hub-style';

export const FLAG_HUB_CSS = `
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
.aw-flaghub-wb-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-flaghub-wb-name {
  font-size: 0.86em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-flaghub-wb-pkg {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.42em;
  border-radius: 999px;
  border: 1px solid #5d7ea8;
  background: #0e1420;
  color: #bae6fd;
}
.aw-flaghub-wb-desc {
  font-size: 0.76em;
  line-height: 1.3;
  color: #d1def0;
}
.aw-flaghub-controls-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  margin-bottom: 0.45rem;
}
.aw-flaghub-controls-summary {
  font-size: 0.78em;
  color: #d1def0;
}
.aw-ui button.aw-flaghub-ctrl-filter,
button.aw-flaghub-ctrl-filter {
  padding: 0.28em 0.6em;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  background-color: #1a2438;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"],
button.aw-flaghub-ctrl-filter[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-flaghub-controls-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: 0.42rem;
}
.aw-flaghub-ctrl {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.22rem;
  padding: 0.48rem 0.6rem;
  border-radius: 0.5em;
  border: 1px solid #485f85;
  background: #131b2b;
  background-color: #131b2b;
  color: #f4f7fc;
}
.aw-flaghub-ctrl[data-active="true"] {
  border-color: #8ce3ff;
  background: #163a52;
  background-color: #163a52;
  color: #f8fcff;
}
.aw-flaghub-ctrl[hidden] {
  display: none;
}
.aw-flaghub-ctrl-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-flaghub-kbd {
  display: inline-block;
  padding: 0.1em 0.42em;
  border-radius: 0.35em;
  border: 1px solid #6b89b5;
  background: #0b101b;
  color: #f4f7fc;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78em;
  font-weight: 700;
}
.aw-flaghub-ctrl-badge {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.42em;
  border-radius: 999px;
  border: 1px solid #5b7196;
  background: #0e1420;
  color: #d1def0;
}
.aw-flaghub-ctrl[data-control-kind="core"] .aw-flaghub-ctrl-badge {
  border-color: #75b4de;
  background: #141f32;
  color: #bae6fd;
}
.aw-flaghub-ctrl[data-active="true"][data-control-kind="flag"] .aw-flaghub-ctrl-badge {
  border-color: #8ce3ff;
  background: #0b2435;
  color: #bbf7d0;
}
.aw-flaghub-ctrl-action {
  font-size: 0.85em;
  font-weight: 700;
  color: inherit;
}
.aw-flaghub-ctrl-desc {
  font-size: 0.76em;
  line-height: 1.3;
  color: #d1def0;
}
.aw-ui button.aw-flaghub-open:focus-visible,
.aw-ui button.aw-flaghub-close:focus-visible,
.aw-ui button.aw-flaghub-clear:focus-visible,
.aw-ui button.aw-flaghub-keep:focus-visible,
.aw-ui button.aw-flaghub-ctrl-filter:focus-visible,
.aw-ui button.aw-flaghub-preset:focus-visible,
.aw-ui button.aw-flaghub-chip:focus-visible,
button.aw-flaghub-open:focus-visible,
button.aw-flaghub-close:focus-visible,
button.aw-flaghub-clear:focus-visible,
button.aw-flaghub-keep:focus-visible,
button.aw-flaghub-ctrl-filter:focus-visible,
button.aw-flaghub-preset:focus-visible,
button.aw-flaghub-chip:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-flaghub-dialog', [
  { selector: '.aw-flaghub-preset', intrinsicHeightPx: 58 },
  { selector: '.aw-flaghub-chip:not([data-search-hidden="true"])', intrinsicHeightPx: 64 },
  { selector: '.aw-flaghub-ctrl:not([hidden])', intrinsicHeightPx: 72 },
  { selector: 'a.aw-flaghub-wb', intrinsicHeightPx: 64 },
])}
@media (forced-colors: active) {
  dialog.aw-flaghub-dialog,
  .aw-flaghub-group,
  .aw-flaghub-query {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui button.aw-flaghub-open,
  .aw-ui button.aw-flaghub-open:hover:not(:disabled),
  .aw-ui button.aw-flaghub-close,
  .aw-ui button.aw-flaghub-close:hover:not(:disabled),
  .aw-ui button.aw-flaghub-clear,
  .aw-ui button.aw-flaghub-clear:hover:not(:disabled),
  .aw-ui button.aw-flaghub-keep,
  .aw-ui button.aw-flaghub-keep:hover:not(:disabled),
  .aw-ui button.aw-flaghub-ctrl-filter,
  .aw-ui button.aw-flaghub-ctrl-filter:hover:not(:disabled),
  .aw-ui button.aw-flaghub-preset,
  .aw-ui button.aw-flaghub-preset:hover:not(:disabled),
  .aw-ui button.aw-flaghub-chip,
  .aw-ui button.aw-flaghub-chip:hover:not(:disabled),
  button.aw-flaghub-open,
  button.aw-flaghub-open:hover:not(:disabled),
  button.aw-flaghub-close,
  button.aw-flaghub-close:hover:not(:disabled),
  button.aw-flaghub-clear,
  button.aw-flaghub-clear:hover:not(:disabled),
  button.aw-flaghub-keep,
  button.aw-flaghub-keep:hover:not(:disabled),
  button.aw-flaghub-ctrl-filter,
  button.aw-flaghub-ctrl-filter:hover:not(:disabled),
  button.aw-flaghub-preset,
  button.aw-flaghub-preset:hover:not(:disabled),
  button.aw-flaghub-chip,
  button.aw-flaghub-chip:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ui a.aw-flaghub-wb,
  .aw-ui a.aw-flaghub-wb:hover,
  a.aw-flaghub-wb,
  a.aw-flaghub-wb:hover {
    forced-color-adjust: auto;
    border: 2px solid LinkText;
    background: Canvas;
    color: LinkText;
  }
  .aw-flaghub-wb-name,
  .aw-flaghub-wb-pkg,
  .aw-flaghub-wb-desc,
  .aw-flaghub-preset-desc,
  .aw-flaghub-chip-desc {
    color: inherit;
  }
  .aw-flaghub-wb-pkg {
    background: Canvas;
    border-color: LinkText;
  }
  .aw-flaghub-ctrl,
  .aw-flaghub-kbd,
  .aw-flaghub-ctrl-badge,
  .aw-flaghub-ctrl[data-control-kind="core"] .aw-flaghub-ctrl-badge,
  .aw-flaghub-ctrl[data-active="true"][data-control-kind="flag"] .aw-flaghub-ctrl-badge {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-flaghub-ctrl[data-active="true"] {
    border: 2px solid Highlight;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui button.aw-flaghub-preset[aria-pressed="true"],
  .aw-ui button.aw-flaghub-preset[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"],
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-keep[aria-pressed="true"],
  .aw-ui button.aw-flaghub-keep[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"],
  .aw-ui button.aw-flaghub-ctrl-filter[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-preset[aria-pressed="true"],
  button.aw-flaghub-preset[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-chip[aria-pressed="true"],
  button.aw-flaghub-chip[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-keep[aria-pressed="true"],
  button.aw-flaghub-keep[aria-pressed="true"]:hover:not(:disabled),
  button.aw-flaghub-ctrl-filter[aria-pressed="true"],
  button.aw-flaghub-ctrl-filter[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-flaghub-chip-state {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ui button.aw-flaghub-chip[aria-pressed="true"] .aw-flaghub-chip-state,
  button.aw-flaghub-chip[aria-pressed="true"] .aw-flaghub-chip-state {
    background: Highlight;
    color: HighlightText;
    border-color: HighlightText;
  }
  .aw-ui button.aw-flaghub-open:disabled,
  .aw-ui button.aw-flaghub-close:disabled,
  .aw-ui button.aw-flaghub-clear:disabled,
  .aw-ui button.aw-flaghub-keep:disabled,
  .aw-ui button.aw-flaghub-ctrl-filter:disabled,
  .aw-ui button.aw-flaghub-preset:disabled,
  .aw-ui button.aw-flaghub-chip:disabled,
  button.aw-flaghub-open:disabled,
  button.aw-flaghub-close:disabled,
  button.aw-flaghub-clear:disabled,
  button.aw-flaghub-keep:disabled,
  button.aw-flaghub-ctrl-filter:disabled,
  button.aw-flaghub-preset:disabled,
  button.aw-flaghub-chip:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-flaghub-open:focus-visible,
  .aw-ui button.aw-flaghub-close:focus-visible,
  .aw-ui button.aw-flaghub-clear:focus-visible,
  .aw-ui button.aw-flaghub-keep:focus-visible,
  .aw-ui button.aw-flaghub-ctrl-filter:focus-visible,
  .aw-ui button.aw-flaghub-preset:focus-visible,
  .aw-ui button.aw-flaghub-chip:focus-visible,
  .aw-ui a.aw-flaghub-wb:focus-visible,
  button.aw-flaghub-open:focus-visible,
  button.aw-flaghub-close:focus-visible,
  button.aw-flaghub-clear:focus-visible,
  button.aw-flaghub-keep:focus-visible,
  button.aw-flaghub-ctrl-filter:focus-visible,
  button.aw-flaghub-preset:focus-visible,
  button.aw-flaghub-chip:focus-visible,
  a.aw-flaghub-wb:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-flag-hub,
  .aw-panel.aw-p-flag-hub *,
  dialog.aw-flaghub-dialog,
  dialog.aw-flaghub-dialog * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
`;

const CSS = FLAG_HUB_CSS;

export interface FlagHubPanelOptions
  extends FlagHubPanelDetail,
    Partial<Pick<UiApi, 'exitPointerLock' | 'releaseGameInput'>> {
  readonly onApply?: (detail: FlagHubApplyDetail) => void;
}

export interface FlagHubPanelHandle {
  apply(detail: FlagHubPanelDetail): void;
  setOpen(open: boolean): void;
  getFlags(): readonly string[];
  destroy(): void;
}

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  host.appendChild(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  if (prev <= 1) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleUsersByDoc.set(doc, prev - 1);
  }
}

export function mountFlagHubPanel(
  root: HTMLElement,
  initial: FlagHubPanelOptions = {},
): FlagHubPanelHandle {
  const init = normalizeFlagHubDetail(initial);
  let visible = init.visible;
  let showTrigger = init.showTrigger ?? true;
  let isOpen = init.open ?? false;
  let keepHubFlag = init.keepHubFlag;
  let activeFlags: readonly string[] = normalizeFlagList(init.activeFlags);
  let entries: readonly FlagHubEntry[] = init.entries;
  let presets: readonly FlagHubPreset[] = init.presets;
  let workbenches: readonly FlagHubWorkbench[] = init.workbenches;
  let controls: readonly FlagHubControlEntry[] = init.controls;
  let note = init.note;
  let urlPreview = init.urlPreview;
  let showActiveControlsOnly = false;
  let built = false;
  let styleAcquired = false;
  let destroyed = false;
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subtitleEl: HTMLElement | null = null;
  let queryEl: HTMLElement | null = null;
  let keepBtn: HTMLButtonElement | null = null;
  let extraEl: HTMLElement | null = null;
  let presetSection: HTMLElement | null = null;
  let milestonesSection: HTMLElement | null = null;
  let controlsSection: HTMLElement | null = null;
  let controlsSummaryEl: HTMLElement | null = null;
  let controlsFilterBtn: HTMLButtonElement | null = null;
  let workbenchSection: HTMLElement | null = null;

  const presetButtons = new Map<string, HTMLButtonElement>();
  const chipButtons = new Map<
    string,
    { btn: HTMLButtonElement; badge: HTMLElement; entry: FlagHubEntry }
  >();
  const controlRows = new Map<
    string,
    { row: HTMLElement; badge: HTMLElement; entry: FlagHubControlEntry }
  >();

  const doc = root.ownerDocument ?? document;

  function emitApply(
    nextFlags: readonly string[],
    source: FlagHubApplyDetail['source'],
    presetId: string | null,
  ): void {
    activeFlags = normalizeFlagList(nextFlags);
    urlPreview = '';
    renderDom();
    const detail: FlagHubApplyDetail = {
      flags: activeFlags,
      keepHub: keepHubFlag,
      presetId,
      source,
      urlQuery: formatFlagsQuery(activeFlags),
    };
    try {
      initial.onApply?.(detail);
    } catch {
      // Isolate onApply callback errors from flag-hub UI dispatch.
    }
    try {
      doc.dispatchEvent(new CustomEvent<FlagHubApplyDetail>(FLAG_HUB_APPLY_EVENT, { detail }));
    } catch {
      // Isolate action listener errors from flag-hub controls.
    }
  }

  function canFocus(el: HTMLElement | null): el is HTMLElement {
    return Boolean(
      el?.isConnected && typeof el.focus === 'function' && (!root.hidden || !root.contains(el)),
    );
  }

  function restoreFocus(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (destroyed) return;
    if (canFocus(target)) {
      try {
        target.focus();
        return;
      } catch {
        // Fall back to openBtn below.
      }
    }
    if (canFocus(openBtn)) {
      try {
        openBtn.focus();
      } catch {
        // Ignore focus errors in synthetic DOM environments.
      }
    }
  }

  function releaseControlsForDialog(): void {
    try {
      if (initial.exitPointerLock) {
        initial.exitPointerLock();
      } else if (doc.pointerLockElement) {
        doc.exitPointerLock?.();
      }
    } catch {
      // ignore pointer lock exit failures
    }
    try {
      initial.releaseGameInput?.();
    } catch {
      // ignore input release failures
    }
  }

  function syncRootVisibility(): void {
    if (openBtn) openBtn.hidden = !showTrigger;
    const dialogOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
    root.hidden = !visible || (!showTrigger && !dialogOpen && !isOpen);
  }

  function openDialog(): void {
    if (!dialog) return;
    isOpen = true;
    root.hidden = false;
    const alreadyOpen = dialog.open || dialog.hasAttribute('open');
    if (!alreadyOpen) {
      const active = doc.activeElement;
      returnFocusEl =
        active &&
        typeof (active as HTMLElement).focus === 'function' &&
        active !== doc.body &&
        active !== doc.documentElement
          ? (active as HTMLElement)
          : openBtn;
      releaseControlsForDialog();
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
  }

  function closeDialog(shouldRestoreFocus = true): void {
    isOpen = false;
    const wasOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
    if (dialog && wasOpen) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
    if (wasOpen && shouldRestoreFocus) {
      restoreFocus();
    } else if (!shouldRestoreFocus) {
      returnFocusEl = null;
    }
    syncRootVisibility();
  }

  function rebuildSections(): void {
    if (!presetSection || !milestonesSection || !workbenchSection) return;
    presetSection.textContent = '';
    milestonesSection.textContent = '';
    workbenchSection.textContent = '';
    if (controlsSection) controlsSection.textContent = '';
    presetButtons.clear();
    chipButtons.clear();
    controlRows.clear();

    for (const preset of presets) {
      const btn = h('button', {
        type: 'button',
        class: 'aw-flaghub-preset',
        'data-flaghub-preset': preset.id,
        'aria-pressed': 'false',
      }) as HTMLButtonElement;
      const nameEl = h('span', { class: 'aw-flaghub-preset-name' }, preset.label);
      const descEl = h('span', { class: 'aw-flaghub-preset-desc' }, preset.summary);
      btn.append(nameEl, descEl);
      btn.addEventListener('click', () => {
        const nextFlags = applyPresetToFlags(activeFlags, preset, {
          keepHubFlag,
          preserveUnknown: true,
          catalog: entries,
        });
        emitApply(nextFlags, 'preset', preset.id);
      });
      presetButtons.set(preset.id, btn);
      presetSection.appendChild(btn);
    }

    for (const milestone of FLAG_HUB_MILESTONES) {
      const groupEntries = entries.filter((e) => e.milestone === milestone.id);
      if (groupEntries.length === 0) continue;
      const groupEl = h('section', {
        class: 'aw-flaghub-group',
        'data-flaghub-milestone': milestone.id,
      });
      const headEl = h('div', { class: 'aw-flaghub-group-head' });
      headEl.append(
        h('h3', { class: 'aw-flaghub-group-title' }, milestone.label),
        h('span', { class: 'aw-flaghub-group-summary' }, milestone.summary),
      );
      const chipsWrap = h('div', {
        class: 'aw-flaghub-chips',
        role: 'group',
        'aria-label': milestone.label,
      });

      for (const entry of groupEntries) {
        const btn = h('button', {
          type: 'button',
          class: 'aw-flaghub-chip',
          'data-flaghub-flag': entry.id,
          'aria-pressed': 'false',
        }) as HTMLButtonElement;
        const topRow = h('div', { class: 'aw-flaghub-chip-top' });
        const titleEl = h('span', { class: 'aw-flaghub-chip-name' }, entry.label);
        const badgeEl = h('span', { class: 'aw-flaghub-chip-state' }, 'Off');
        topRow.append(titleEl, badgeEl);
        const descEl = h('span', { class: 'aw-flaghub-chip-desc' }, entry.description);
        btn.append(topRow, descEl);
        btn.addEventListener('click', () => {
          const nextFlags = toggleFlagInList(activeFlags, entry.id, {
            keepHubFlag,
            catalog: entries,
          });
          emitApply(nextFlags, 'toggle', matchingPresetId(nextFlags, presets));
        });
        chipButtons.set(entry.id, { btn, badge: badgeEl, entry });
        chipsWrap.appendChild(btn);
      }

      groupEl.append(headEl, chipsWrap);
      milestonesSection.appendChild(groupEl);
    }

    for (const wb of workbenches) {
      const safeHref = sanitizeWorkbenchHref(wb.href);
      if (!safeHref) continue;
      const link = h('a', {
        class: 'aw-flaghub-wb',
        'data-flaghub-wb': wb.id,
        href: safeHref,
        target: '_blank',
        rel: 'noopener noreferrer',
      });
      const topRow = h('div', { class: 'aw-flaghub-wb-top' });
      topRow.append(
        h('span', { class: 'aw-flaghub-wb-name' }, wb.label),
        h('span', { class: 'aw-flaghub-wb-pkg' }, `${wb.pkg} \u2197`),
      );
      link.append(topRow, h('span', { class: 'aw-flaghub-wb-desc' }, wb.summary));
      workbenchSection.appendChild(link);
    }

    if (controlsSection) {
      for (const ctrl of controls) {
        const row = h('div', {
          class: 'aw-flaghub-ctrl',
          role: 'listitem',
          'data-flaghub-control': ctrl.id,
          'data-control-kind': ctrl.flag ? 'flag' : 'core',
          'data-active': ctrl.flag ? 'false' : 'true',
        });
        const topRow = h('div', { class: 'aw-flaghub-ctrl-top' });
        const kbdEl = h(
          'kbd',
          { class: 'aw-flaghub-kbd' },
          formatShortcut(ctrl.keys, { nav: doc.defaultView?.navigator }),
        );
        const badgeEl = h(
          'span',
          { class: 'aw-flaghub-ctrl-badge' },
          ctrl.flag ? `Flag: ${ctrl.flag}` : 'Core',
        );
        topRow.append(kbdEl, badgeEl);
        const actionEl = h('span', { class: 'aw-flaghub-ctrl-action' }, ctrl.action);
        const descEl = h('span', { class: 'aw-flaghub-ctrl-desc' }, ctrl.summary);
        row.append(topRow, actionEl, descEl);
        controlRows.set(ctrl.id, { row, badge: badgeEl, entry: ctrl });
        controlsSection.appendChild(row);
      }
    }
  }

  function ensureBuilt(): void {
    if (built) return;
    built = true;
    if (!styleAcquired) {
      styleAcquired = true;
      acquireStyle(doc);
    }

    const titleId = 'aw-flaghub-title';
    openBtn = h('button', {
      type: 'button',
      class: 'aw-flaghub-open',
      'data-flaghub-trigger': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    }) as HTMLButtonElement;
    setText(openBtn, 'Flags');
    openBtn.addEventListener('click', () => {
      if (isOpen) {
        closeDialog();
      } else {
        openDialog();
      }
    });

    dialog = h('dialog', {
      class: 'aw-flaghub-dialog',
      closedby: 'any',
      'data-flaghub-dialog': 'true',
      'aria-labelledby': titleId,
    }) as HTMLDialogElement;

    const head = h('div', { class: 'aw-flaghub-head' });
    const titleWrap = h('div', {});
    titleWrap.appendChild(
      h('h2', { id: titleId, class: 'aw-flaghub-title' }, 'Feature & Milestone Flags'),
    );
    subtitleEl = h(
      'p',
      { class: 'aw-flaghub-sub' },
      'Pick a milestone showcase bundle or toggle flags individually. Selecting an option updates the active URL flags.',
    );
    titleWrap.appendChild(subtitleEl);

    const closeBtn = h('button', {
      type: 'button',
      class: 'aw-flaghub-close',
      'data-flaghub-close': 'true',
      'aria-label': 'Close Feature Flags explorer',
    }) as HTMLButtonElement;
    setText(closeBtn, 'Close');
    closeBtn.addEventListener('click', () => closeDialog());
    head.append(titleWrap, closeBtn);

    const toolbar = h('div', { class: 'aw-flaghub-toolbar' });
    queryEl = h(
      'div',
      { class: 'aw-flaghub-query', 'data-flaghub-query': 'true' },
      '?flags=flag-hub',
    );

    const actions = h('div', { class: 'aw-flaghub-actions' });
    keepBtn = h('button', {
      type: 'button',
      class: 'aw-flaghub-keep',
      'data-flaghub-keep': 'true',
      'aria-pressed': keepHubFlag ? 'true' : 'false',
    }) as HTMLButtonElement;
    keepBtn.addEventListener('click', () => {
      keepHubFlag = !keepHubFlag;
      renderDom();
    });

    const clearBtn = h('button', {
      type: 'button',
      class: 'aw-flaghub-clear',
      'data-flaghub-clear': 'true',
    }) as HTMLButtonElement;
    setText(clearBtn, 'Reset flags');
    clearBtn.addEventListener('click', () => {
      const nextFlags = keepHubFlag ? [FLAG_HUB_FLAG] : [];
      emitApply(nextFlags, 'clear', null);
    });
    actions.append(keepBtn, clearBtn);
    toolbar.append(queryEl, actions);

    presetSection = h('div', {
      class: 'aw-flaghub-presets',
      role: 'group',
      'aria-label': 'Milestone preset bundles',
    });
    milestonesSection = h('div', { class: 'aw-flaghub-milestones' });
    const controlsBar = h('div', { class: 'aw-flaghub-controls-bar' });
    controlsSummaryEl = h('span', {
      class: 'aw-flaghub-controls-summary',
      'data-flaghub-controls-summary': 'true',
    });
    controlsFilterBtn = h('button', {
      type: 'button',
      class: 'aw-flaghub-ctrl-filter',
      'data-flaghub-ctrl-filter': 'true',
      'aria-pressed': 'false',
    }) as HTMLButtonElement;
    setText(controlsFilterBtn, 'Active hotkeys only');
    controlsFilterBtn.addEventListener('click', () => {
      showActiveControlsOnly = !showActiveControlsOnly;
      renderDom();
    });
    controlsBar.append(controlsSummaryEl, controlsFilterBtn);

    controlsSection = h('div', {
      class: 'aw-flaghub-controls-grid',
      'data-flaghub-controls': 'true',
      role: 'list',
      'aria-label': 'Controls and active-flag hotkeys reference',
    });
    workbenchSection = h('div', {
      class: 'aw-flaghub-workbenches',
      role: 'group',
      'aria-label': 'Interactive package workbenches',
    });
    extraEl = h('div', { class: 'aw-flaghub-extra', 'data-flaghub-extra': 'true' });

    dialog.append(
      head,
      toolbar,
      h('div', { class: 'aw-flaghub-section-title' }, 'Showcase Bundles'),
      presetSection,
      h('div', { class: 'aw-flaghub-section-title' }, 'Flags by Milestone'),
      milestonesSection,
      h('div', { class: 'aw-flaghub-section-title' }, 'Controls & Active-Flag Hotkeys'),
      controlsBar,
      controlsSection,
      h(
        'div',
        { class: 'aw-flaghub-section-title' },
        'Interactive Workbenches (pnpm dev / pnpm wb)',
      ),
      workbenchSection,
      extraEl,
    );

    dialog.addEventListener('close', () => {
      isOpen = false;
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
      if (!destroyed && returnFocusEl !== null) {
        restoreFocus();
      }
      syncRootVisibility();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });

    rebuildSections();
    root.append(openBtn, dialog);
  }

  function renderDom(): void {
    if (destroyed) return;
    if (!visible) {
      if (isOpen || dialog?.open || dialog?.hasAttribute('open')) closeDialog();
      syncRootVisibility();
      return;
    }

    ensureBuilt();
    syncRootVisibility();

    const activeSet = new Set(activeFlags);
    const nonHubCount = activeFlags.filter((f) => f !== FLAG_HUB_FLAG).length;
    if (openBtn) {
      setText(openBtn, nonHubCount > 0 ? `Flags (${nonHubCount})` : 'Flags');
      setAttr(openBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    }

    if (subtitleEl) {
      setText(
        subtitleEl,
        note ||
          'Pick a milestone showcase bundle or toggle flags individually. Selecting an option updates the active URL flags.',
      );
    }

    if (queryEl) {
      if (urlPreview) {
        setText(queryEl, urlPreview);
      } else {
        const query = formatFlagsQuery(activeFlags);
        setText(queryEl, query ? `?${query}` : '(no active ?flags)');
      }
    }

    if (keepBtn) {
      setAttr(keepBtn, 'aria-pressed', keepHubFlag ? 'true' : 'false');
      setText(keepBtn, keepHubFlag ? 'Keep Explorer: On' : 'Keep Explorer: Off');
    }

    const activePreset = matchingPresetId(activeFlags, presets);
    for (const [presetId, btn] of presetButtons) {
      setAttr(btn, 'aria-pressed', activePreset === presetId ? 'true' : 'false');
    }

    const knownIds = new Set<string>();
    for (const [flagId, ref] of chipButtons) {
      knownIds.add(flagId);
      const on = activeSet.has(flagId);
      setAttr(ref.btn, 'aria-pressed', on ? 'true' : 'false');
      setText(ref.badge, on ? 'On' : 'Off');
    }

    let coreCtrlCount = 0;
    let flagCtrlCount = 0;
    let activeFlagCtrlCount = 0;
    for (const ref of controlRows.values()) {
      const flag = ref.entry.flag;
      const isCore = flag === undefined;
      const on = isCore || activeSet.has(flag);
      if (isCore) {
        coreCtrlCount++;
      } else {
        flagCtrlCount++;
        if (on) activeFlagCtrlCount++;
      }
      setAttr(ref.row, 'data-active', on ? 'true' : 'false');
      ref.row.hidden = showActiveControlsOnly && !on;
      setText(ref.badge, isCore ? 'Core' : on ? `Active · ${flag}` : `Flag: ${flag}`);
    }
    if (controlsFilterBtn) {
      setAttr(controlsFilterBtn, 'aria-pressed', showActiveControlsOnly ? 'true' : 'false');
      setText(
        controlsFilterBtn,
        showActiveControlsOnly ? 'Active hotkeys only: On' : 'Active hotkeys only',
      );
    }
    if (controlsSummaryEl) {
      setText(
        controlsSummaryEl,
        `${coreCtrlCount} bare-\`/\` core · ${activeFlagCtrlCount}/${flagCtrlCount} active flag shortcuts`,
      );
    }

    if (extraEl) {
      const other = activeFlags.filter((f) => f !== FLAG_HUB_FLAG && !knownIds.has(f));
      if (other.length > 0) {
        extraEl.hidden = false;
        setText(extraEl, `Custom URL flags preserved: ${other.join(', ')}`);
      } else {
        extraEl.hidden = true;
        setText(extraEl, '');
      }
    }

    if (isOpen) openDialog();
    else closeDialog();
  }

  function apply(detail: FlagHubPanelDetail): void {
    if (destroyed) return;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const raw = detail as Record<string, unknown>;
    const prevEntries = entries;
    const prevPresets = presets;
    const prevWorkbenches = workbenches;
    const prevControls = controls;
    const norm = normalizeFlagHubDetail(detail);
    visible = norm.visible;
    if (norm.showTrigger !== undefined) showTrigger = norm.showTrigger;
    if (norm.open !== undefined) isOpen = norm.open;
    if (
      (Object.hasOwn(raw, 'activeFlags') && raw.activeFlags !== undefined) ||
      (Object.hasOwn(raw, 'availableFlags') && raw.availableFlags !== undefined)
    ) {
      activeFlags = norm.activeFlags;
    }
    if (
      (Object.hasOwn(raw, 'entries') && raw.entries !== undefined) ||
      (Object.hasOwn(raw, 'availableFlags') && raw.availableFlags !== undefined)
    ) {
      entries = norm.entries;
    }
    if (Object.hasOwn(raw, 'presets') && raw.presets !== undefined) presets = norm.presets;
    if (Object.hasOwn(raw, 'workbenches') && raw.workbenches !== undefined) {
      workbenches = norm.workbenches;
    }
    if (Object.hasOwn(raw, 'controls') && raw.controls !== undefined) controls = norm.controls;
    if (Object.hasOwn(raw, 'note') && raw.note !== undefined) note = norm.note;
    if (Object.hasOwn(raw, 'urlPreview') && raw.urlPreview !== undefined) {
      urlPreview = norm.urlPreview;
    }
    if (Object.hasOwn(raw, 'keepHubFlag') && raw.keepHubFlag !== undefined) {
      keepHubFlag = norm.keepHubFlag;
    }
    if (
      built &&
      (entries !== prevEntries ||
        presets !== prevPresets ||
        workbenches !== prevWorkbenches ||
        controls !== prevControls)
    ) {
      rebuildSections();
    }
    renderDom();
  }

  function onFlagHubEvent(event: Event): void {
    if (destroyed || !event || typeof event !== 'object') return;
    const custom = event as CustomEvent<FlagHubPanelDetail>;
    if (!custom.detail || typeof custom.detail !== 'object' || Array.isArray(custom.detail)) return;
    apply(custom.detail);
  }

  try {
    doc.addEventListener(FLAG_HUB_EVENT, onFlagHubEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }

  if (visible) {
    renderDom();
  } else {
    root.hidden = true;
  }

  try {
    doc.dispatchEvent(new CustomEvent(FLAG_HUB_READY_EVENT));
  } catch {
    // Isolate ready handshake listener failures.
  }

  return {
    apply,
    setOpen(open: boolean) {
      if (destroyed) return;
      isOpen = open;
      if (visible) renderDom();
    },
    getFlags() {
      return [...activeFlags];
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        doc.removeEventListener(FLAG_HUB_EVENT, onFlagHubEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog(false);
      root.hidden = true;
      root.textContent = '';
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
    },
  };
}

const flagHubPanel: Panel = {
  id: 'flag-hub',
  area: 'bottom-left',
  order: 78,
  mount(ctx): PanelInstance {
    ctx.el.hidden = true;
    const handle = mountFlagHubPanel(ctx.el, {
      exitPointerLock: ctx.api.exitPointerLock,
      releaseGameInput: ctx.api.releaseGameInput,
    });
    return {
      render() {
        // Driven on demand by FLAG_HUB_EVENT; 0 per-frame work when dormant or idle.
      },
      destroy() {
        handle.destroy();
      },
    };
  },
};

export default flagHubPanel;
