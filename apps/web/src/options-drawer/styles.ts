// Extracted stylesheet for the Unified In-Game Options & Flag Graduation Drawer (`boot.ts`).
// `.aw-opt-trigger` rules exclude `#arcward-ui *` via zero-specificity `:where(...)` so the base
// `@arcward/ui` Options button keeps its own layout (preserving `#aw-hud-dock > *` specificity)
// and is hidden cleanly whenever `options-drawer` mounts its own trigger (#6030).
export const OPTIONS_DRAWER_CSS = `
.aw-opt-trigger:where(:not(#arcward-ui *)) {
  position: fixed;
  top: max(14px, env(safe-area-inset-top, 0px));
  left: calc(50% + 172px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 11px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.55);
  background: #101724;
  background-color: #101724;
  color: #f4f7fc;
  font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  pointer-events: auto;
}
html:not(:has(.aw-cg-trigger)) .aw-opt-trigger:where(:not(#arcward-ui *)) {
  left: calc(50% + 132px);
}
@media (max-width: 980px) {
  .aw-opt-trigger:where(:not(#arcward-ui *)),
  html:not(:has(.aw-cg-trigger)) .aw-opt-trigger:where(:not(#arcward-ui *)) {
    --aw-opt-o: 0px;
    --aw-opt-f: 0px;
    --aw-opt-s: 0px;
    --aw-opt-l: 0px;
    --aw-opt-c: 0px;
    top: max(
      calc(82px + var(--aw-opt-o) + var(--aw-opt-f) + var(--aw-opt-s) + var(--aw-opt-l) + var(--aw-opt-c)),
      calc(env(safe-area-inset-top, 0px) + 70px + var(--aw-opt-o) + var(--aw-opt-f) + var(--aw-opt-s) + var(--aw-opt-l) + var(--aw-opt-c))
    );
    left: 50%;
    right: auto;
    bottom: auto;
    transform: translateX(-50%);
  }
  body:has(.aw-oneill-pill:not([hidden])) .aw-opt-trigger:where(:not(#arcward-ui *)) { --aw-opt-o: 44px; }
  body:has(.aw-first-light:not([hidden])) .aw-opt-trigger:where(:not(#arcward-ui *)) { --aw-opt-f: 44px; }
  body:has(.aw-sg-wrap:not([hidden])) .aw-opt-trigger:where(:not(#arcward-ui *)) { --aw-opt-s: 44px; }
  body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-opt-trigger:where(:not(#arcward-ui *)) { --aw-opt-l: 44px; }
}
@media (max-width: 720px) {
  html:has(.aw-cg-trigger:not([hidden])) .aw-opt-trigger:where(:not(#arcward-ui *)) {
    --aw-opt-c: 40px;
  }
}
@media (max-width: 640px) and (min-height: 521px) {
  /* The two HUD columns have no free center lane (#6823). Reserve a 44px target
     plus the grid's 4px gap outside the scrolling panels. Phone Menu owns its own row. */
  html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]:not([hidden]))
    #arcward-ui .aw-ui:not(.aw-phone) .aw-top-right {
    border-top: 48px solid transparent;
  }
  html:has(#arcward-ui .aw-ui:not(.aw-phone) .aw-top-right) .aw-opt-trigger:where(:not(#arcward-ui *)) {
    top: max(8px, env(safe-area-inset-top));
    right: max(8px, env(safe-area-inset-right));
    left: auto;
    transform: none;
  }
}
.aw-opt-trigger:where(:not(#arcward-ui *)):hover:not(:disabled) {
  background: #1b2840;
  background-color: #1b2840;
  border-color: #baefff;
}
.aw-opt-trigger:where(:not(#arcward-ui *)):focus-visible,
dialog.aw-opt-dialog button:focus-visible,
dialog.aw-opt-dialog input:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
.aw-opt-trigger:where(:not(#arcward-ui *))[hidden],
dialog.aw-opt-dialog [hidden] {
  display: none;
}
html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]) #arcward-ui .aw-panel.aw-p-options {
  display: none;
  pointer-events: none;
}
html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]) .aw-ui {
  --aw-rh-options: 0px;
}
html.aw-clean .aw-opt-trigger,
body.aw-clean .aw-opt-trigger,
body:has(.aw-ui.aw-clean) .aw-opt-trigger,
html.aw-clean dialog.aw-opt-dialog,
body.aw-clean dialog.aw-opt-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-opt-dialog {
  display: none;
}
dialog.aw-opt-dialog {
  box-sizing: border-box;
  width: min(44rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 120px);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #75b4de;
  background: #0e1420;
  color: #f4f7fc;
  font: 500 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 22px 48px rgba(0, 0, 0, 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
}
dialog.aw-opt-dialog::backdrop {
  background: rgba(5, 9, 16, 0.68);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-opt-dialog {
  max-height: calc(100dvh - 180px);
}
.aw-opt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-opt-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-opt-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.aw-opt-btn,
.aw-opt-tab,
.aw-opt-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.36);
  background: #172336;
  color: #f4f7fc;
  font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  white-space: nowrap;
  cursor: pointer;
}
.aw-opt-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5em;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(147, 229, 255, 0.16);
  color: #d8f2ff;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}
.aw-opt-tab[aria-selected="true"] .aw-opt-badge,
.aw-opt-btn[aria-pressed="true"] .aw-opt-badge {
  background: rgba(248, 250, 252, 0.22);
  color: #f8fafc;
}
.aw-opt-btn:hover:not(:disabled),
.aw-opt-tab:hover:not(:disabled),
.aw-opt-close:hover:not(:disabled) {
  background: #23344f;
  border-color: #9be6ff;
}
.aw-opt-btn[aria-pressed="true"],
.aw-opt-tab[aria-selected="true"] {
  background: #0d5478;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-opt-btn:disabled,
.aw-opt-tab:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-opt-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.aw-opt-search {
  width: 100%;
  box-sizing: border-box;
  min-height: 32px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.4);
  background: #121c2c;
  color: #f4f7fc;
  font: inherit;
}
.aw-opt-select {
  min-height: 30px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.4);
  background: #121c2c;
  color: #f4f7fc;
  font: inherit;
  font-size: 12px;
}
.aw-opt-select:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-opt-slider-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.aw-opt-fov-reset {
  min-height: 24px;
  padding: 2px 8px;
  font-size: 11px;
}
.aw-opt-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-opt-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(13, 84, 120, 0.35);
  margin-bottom: 10px;
}
.aw-opt-section {
  border-top: 1px solid rgba(147, 229, 255, 0.22);
  padding-top: 10px;
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-opt-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #9be6ff;
}
.aw-opt-quick-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-opt-slider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.aw-opt-slider-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(20, 31, 48, 0.72);
  border: 1px solid rgba(147, 229, 255, 0.2);
}
.aw-opt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.aw-opt-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(20, 31, 48, 0.78);
  border: 1px solid rgba(147, 229, 255, 0.2);
}
.aw-opt-item-copy {
  display: flex;
  flex: 1 1 16rem;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-opt-item-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-opt-item-name {
  font-weight: 600;
  color: #f4f7fc;
}
.aw-opt-item-desc {
  font-size: 12px;
  color: #bfd6ea;
}
.aw-opt-item-consequence { font-size: 12px; color: #dbeafe; }
.aw-opt-item-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.aw-opt-cost-badge,
.aw-opt-source-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
}
.aw-opt-cost-badge {
  background: rgba(148, 163, 184, 0.16);
  border: 1px solid rgba(148, 163, 184, 0.34);
  color: #e2e8f0;
}
.aw-opt-cost-badge[data-cost-rank="low"] {
  background: rgba(34, 197, 94, 0.16);
  border-color: rgba(134, 239, 172, 0.42);
  color: #dcfce7;
}
.aw-opt-cost-badge[data-cost-rank="low-moderate"],
.aw-opt-cost-badge[data-cost-rank="moderate-cave"] {
  background: rgba(251, 191, 36, 0.16);
  border-color: rgba(253, 224, 71, 0.45);
  color: #fef3c7;
}
.aw-opt-cost-badge[data-cost-rank="high"] {
  background: rgba(248, 113, 113, 0.16);
  border-color: rgba(252, 165, 165, 0.48);
  color: #fee2e2;
}
.aw-opt-source-badge {
  background: rgba(125, 211, 252, 0.14);
  border: 1px solid rgba(125, 211, 252, 0.36);
  color: #e0f2fe;
}
.aw-opt-forced-note { font-size: 11.5px; color: #fde68a; }
.aw-opt-density-wrap { display: flex; flex-direction: column; gap: 5px; }
.aw-opt-density-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
  font-size: 12px;
  color: #bfd6ea;
}
.aw-opt-quality-note { margin: 0; font-size: 11.5px; color: #bfd6ea; }
.aw-opt-details,
.aw-opt-guide {
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.24);
  background: rgba(13, 21, 34, 0.72);
  padding: 4px 8px;
}
.aw-opt-details-summary,
.aw-opt-guide-summary {
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 600;
  color: #9be6ff;
  min-height: 24px;
  display: flex;
  align-items: center;
}
.aw-opt-details-body,
.aw-opt-guide-tip,
.aw-opt-guide-card-line,
.aw-opt-guide-card-meta {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: #cbd5e1;
}
.aw-opt-guide-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 8px;
  margin-top: 8px;
}
.aw-opt-guide-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px;
  border-radius: 8px;
  background: rgba(20, 31, 48, 0.86);
  border: 1px solid rgba(147, 229, 255, 0.2);
}
.aw-opt-guide-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
.aw-opt-guide-card-title { font-size: 12px; color: #f4f7fc; }
@media (pointer: coarse), (max-width: 640px) {
  .aw-opt-trigger.aw-opt-trigger:where(:not(#arcward-ui *)),
  .aw-opt-btn.aw-opt-btn,
  .aw-opt-tab.aw-opt-tab,
  .aw-opt-close.aw-opt-close,
  .aw-opt-select.aw-opt-select,
  .aw-opt-search.aw-opt-search,
  .aw-opt-details-summary.aw-opt-details-summary,
  .aw-opt-guide-summary.aw-opt-guide-summary,
  .aw-opt-fov-reset.aw-opt-fov-reset {
    min-height: 44px;
  }
  .aw-opt-close.aw-opt-close {
    min-width: 44px;
  }
}
.aw-opt-empty {
  padding: 12px 10px;
  border-radius: 10px;
  background: rgba(20, 31, 48, 0.56);
  border: 1px dashed rgba(147, 229, 255, 0.28);
  color: #bfd6ea;
  font-size: 12px;
  text-align: center;
}
.aw-opt-status {
  margin-top: 10px;
  font-size: 12px;
  color: #bfd6ea;
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-opt-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-opt-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-opt-item {
    content-visibility: auto;
    contain-intrinsic-size: auto 60px;
  }
}
@supports (reading-flow: flex-visual) {
  .aw-opt-head-actions,
  .aw-opt-tabs,
  .aw-opt-quick-row {
    reading-flow: flex-visual;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-opt-slider-grid {
    reading-flow: grid-rows;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-opt-trigger:where(:not(#arcward-ui *)),
  .aw-opt-btn,
  .aw-opt-tab,
  .aw-opt-close,
  .aw-opt-badge {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-opt-btn[aria-pressed="true"],
  .aw-opt-tab[aria-selected="true"] {
    color: contrast-color(#0d5478);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-opt-trigger:where(:not(#arcward-ui *)),
  dialog.aw-opt-dialog,
  dialog.aw-opt-dialog * {
    transition: none;
    animation: none;
    translate: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-opt-dialog,
  .aw-opt-item,
  .aw-opt-slider-item,
  .aw-opt-banner,
  .aw-opt-empty {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
  .aw-opt-title,
  .aw-opt-section-title,
  .aw-opt-item-name,
  .aw-opt-item-desc,
  .aw-opt-item-consequence,
  .aw-opt-forced-note,
  .aw-opt-quality-note,
  .aw-opt-details-summary,
  .aw-opt-guide-summary,
  .aw-opt-details-body,
  .aw-opt-guide-tip,
  .aw-opt-guide-card-title,
  .aw-opt-guide-card-line,
  .aw-opt-guide-card-meta,
  .aw-opt-density-meta,
  .aw-opt-status {
    forced-color-adjust: auto;
    color: CanvasText;
  }
  .aw-opt-details,
  .aw-opt-guide,
  .aw-opt-guide-card,
  .aw-opt-cost-badge,
  .aw-opt-source-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-opt-badge {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-opt-tab[aria-selected="true"] .aw-opt-badge,
  .aw-opt-btn[aria-pressed="true"] .aw-opt-badge {
    background: HighlightText;
    color: Highlight;
    border-color: HighlightText;
  }
  .aw-opt-select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid ButtonText;
  }
  .aw-opt-select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-opt-trigger:where(:not(#arcward-ui *)),
  .aw-opt-trigger:where(:not(#arcward-ui *)):hover:not(:disabled),
  .aw-opt-btn,
  .aw-opt-tab,
  .aw-opt-close,
  .aw-opt-btn:hover:not(:disabled),
  .aw-opt-tab:hover:not(:disabled),
  .aw-opt-close:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
    box-shadow: none;
  }
  .aw-opt-trigger:where(:not(#arcward-ui *))[aria-expanded="true"],
  .aw-opt-trigger:where(:not(#arcward-ui *))[aria-expanded="true"]:hover:not(:disabled),
  .aw-opt-btn[aria-pressed="true"],
  .aw-opt-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-opt-tab[aria-selected="true"],
  .aw-opt-tab[aria-selected="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border: 2px solid Highlight;
  }
  .aw-opt-trigger:where(:not(#arcward-ui *)):disabled,
  .aw-opt-btn:disabled,
  .aw-opt-tab:disabled,
  .aw-opt-close:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-opt-search {
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-opt-trigger:where(:not(#arcward-ui *)):focus-visible,
  dialog.aw-opt-dialog button:focus-visible,
  dialog.aw-opt-dialog input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
