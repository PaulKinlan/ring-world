// Accessible styles for the Exploration History drawer (`?flags=exploration-history`, #5983).
// Follows Arcward UI hygiene: zero `!important`, single `.aw-clean` rule, 44px touch targets,
// HUD z-ladder alignment, forced-colors, and reduced-motion guards.
export const EXPLORATION_HISTORY_CSS = `
.aw-eh-host {
  position: fixed;
  left: 14px;
  --aw-eh-fa: 0px;
  --aw-eh-rf: 0px;
  top: calc(368px + var(--aw-eh-fa) + var(--aw-eh-rf));
  z-index: var(--aw-z-hud-pill, 15);
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-eh-host:has(dialog.aw-eh-dialog[open]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-fa-host:not([hidden]), .aw-fa-pill:not([hidden])) .aw-eh-host {
  --aw-eh-fa: 54px;
}
body:has(.aw-rf-dock:not([hidden])) .aw-eh-host {
  --aw-eh-rf: 48px;
}
@media (orientation: portrait) {
  body:has(.aw-ui.aw-phone) .aw-eh-host {
    left: 50%;
    transform: translateX(-50%);
    top: auto;
    bottom: max(12px, calc(env(safe-area-inset-bottom, 0px) + 4px));
  }
}
@media (orientation: landscape) {
  body:has(.aw-ui.aw-phone) .aw-eh-host {
    top: max(62px, calc(env(safe-area-inset-top, 0px) + 52px));
    left: max(12px, env(safe-area-inset-left, 0px));
    bottom: auto;
    transform: none;
  }
}
html.aw-clean .aw-eh-host,
body.aw-clean .aw-eh-host,
.aw-clean .aw-eh-host,
body:has(.aw-ui.aw-clean) .aw-eh-host {
  display: none;
}
.aw-eh-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: rgba(10, 16, 26, 0.86);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(8px);
  cursor: pointer;
}
.aw-eh-trigger:hover,
.aw-eh-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
dialog.aw-eh-dialog {
  box-sizing: border-box;
  width: min(760px, calc(100dvw - 16px));
  max-height: min(88dvh, calc(100dvh - 20px));
  margin: auto;
  padding: 14px 16px;
  z-index: var(--aw-z-hud-popover, 50);
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: #0a1018;
  color: #edf6ff;
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
  font: 500 13px/1.4 system-ui, -apple-system, sans-serif;
}
dialog.aw-eh-dialog::backdrop {
  background: rgba(4, 8, 14, 0.68);
}
.aw-eh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.aw-eh-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-eh-actions-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.aw-eh-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-eh-btn:hover,
.aw-eh-btn:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-eh-btn-primary {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
.aw-eh-btn-primary:hover,
.aw-eh-btn-primary:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
}
.aw-eh-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.aw-eh-pill {
  appearance: none;
  min-height: 44px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: #121c2a;
  color: #cfe3f7;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.aw-eh-pill[aria-pressed="true"] {
  border-color: #8cd2ff;
  background: #223b56;
  color: #ffffff;
}
.aw-eh-pill:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-eh-search {
  width: 100%;
  box-sizing: border-box;
  min-height: 44px;
  padding: 8px 12px;
  margin-bottom: 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
}
.aw-eh-search::placeholder {
  color: #9fb8d4;
}
.aw-eh-search:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-eh-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 54dvh;
  overflow-y: auto;
  padding: 2px;
}
.aw-eh-card {
  width: 100%;
  box-sizing: border-box;
  text-align: left;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: #121b28;
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-eh-card:hover,
.aw-eh-card:focus-visible {
  background: #1a273a;
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-eh-meta {
  color: #a9c3de;
  font-size: 12px;
  margin-top: 2px;
  overflow-wrap: anywhere;
}
.aw-eh-banner {
  padding: 10px 12px;
  margin-bottom: 10px;
  border-radius: 10px;
  border: 1px solid rgba(140, 210, 255, 0.38);
  background: #122133;
}
.aw-eh-warning {
  padding: 8px 10px;
  margin-bottom: 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 196, 108, 0.5);
  background: rgba(66, 44, 14, 0.65);
  color: #ffe3b0;
  font-size: 12px;
}
.aw-eh-confirm {
  padding: 12px;
  margin-top: 10px;
  border-radius: 10px;
  border: 1px solid #7be0c3;
  background: #0e1d26;
}
.aw-eh-thumb {
  display: block;
  max-width: 100%;
  max-height: 120px;
  margin-top: 6px;
  border-radius: 6px;
  border: 1px solid rgba(180, 224, 255, 0.25);
}
@media (max-width: 640px), (pointer: coarse) {
  .aw-eh-trigger {
    min-height: 44px;
    padding: 8px 14px;
    font-size: 13px;
  }
  .aw-eh-card {
    min-height: 44px;
  }
}
@media (max-width: 620px) {
  dialog.aw-eh-dialog {
    width: calc(100dvw - 12px);
    padding: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-eh-dialog,
  .aw-eh-btn,
  .aw-eh-card {
    transition: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-eh-dialog,
  .aw-eh-card,
  .aw-eh-card:hover,
  .aw-eh-btn,
  .aw-eh-btn:hover,
  .aw-eh-pill,
  .aw-eh-pill[aria-pressed="true"] {
    border: 1px solid ButtonText;
    forced-color-adjust: auto;
  }
  .aw-eh-trigger:focus-visible,
  .aw-eh-btn:focus-visible,
  .aw-eh-pill:focus-visible,
  .aw-eh-card:focus-visible,
  .aw-eh-search:focus-visible {
    outline: 2px solid Highlight;
    border: 1px solid Highlight;
  }
}
`;
