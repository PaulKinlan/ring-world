// Coordinate body-level arrivals with the four HUD areas. Keep standalone triggers
// when Tools is disabled, and never hide a dialog's host or an open drawer.
export const ARRIVAL_CSS = `
body:has(.aw-ui .aw-p-tool-dock:not([hidden])) :is(.aw-eh-trigger, .aw-sd-pill),
.aw-ui:not(.aw-phone):has(.aw-p-tool-dock:not([hidden]))
  .aw-p-craft:has(.aw-craft-instruments[hidden]):has(.aw-craft-body[hidden]) {
  display: none;
}
/* No timers or persisted dismissals: the next cue can resume when the player
   finishes the higher-priority interaction. Never take away a focused button. */
body:has(.aw-ui :is(.aw-water-house, [data-role="site-prompt"]):not([hidden]),
         .aw-ui .aw-lock-hint.aw-show, .aw-sw-entry[data-mode="shared"])
  :is(.aw-first-light, .aw-p-controls-hint):not(:focus-within),
body:has(.aw-ui :is(.aw-water-house, [data-role="site-prompt"]):not([hidden]),
         .aw-first-light:not([hidden]), .aw-ui.aw-locked)
  .aw-sw-entry[data-mode="solo"][data-open="false"]:not(:focus-within),
body:has(.aw-ui :is(.aw-water-house, .aw-p-audio-captions, .aw-privacy-card):not([hidden]),
         .aw-first-light:not([hidden])) :is(.aw-exp-whisper, .aw-lore-whisper):not(:focus-within) {
  display: none;
}
@media (min-width: 641px) {
  body:has(.aw-ui:not(.aw-phone)) .aw-first-light { top: 74px; }
  body:has(.aw-ui:not(.aw-phone)) .aw-sw-entry[data-mode="shared"] { top: 74px; }
  body:has(.aw-ui:not(.aw-phone)) .aw-report-trigger { top: 74px; bottom: auto; }
  /* Shared edits remain in Tools and via their shortcut. Keep the return-to-solo
     and Report controls in sight, even before a player opens Tools. */
  body:has(.aw-ui .aw-p-tool-dock:not([hidden])):has(.aw-sw-entry[data-mode="shared"])
    .aw-se-root:not(:has(.aw-se-drawer:not([hidden]))) .aw-se-pill { display: none; }
}
@media (min-width: 641px) and (max-width: 1139px) {
  body:has(.aw-ui:not(.aw-phone)) .aw-first-light,
  .aw-ui:not(.aw-phone) .aw-lock-hint.aw-show {
    top: 74px;
    left: 12px;
    transform: none;
    max-width: calc(50dvw - 24px);
  }
  .aw-first-light .aw-fl-text { white-space: normal; }
  .aw-ui .aw-p-help .aw-help-trigger > span:not(.aw-help-glyph) { display: none; }
}
@media (min-width: 641px) and (max-height: 900px) {
  /* Share already spans a row; let Help, Options and Tools share the next.
     The lower rail reserves space for both rows and the mode switch. */
  .aw-ui:not(.aw-phone):has(.aw-p-tool-dock:not([hidden])) .aw-top-right {
    display: grid;
    grid-template-columns: 1fr max-content max-content;
    justify-items: end;
    align-items: start;
    align-content: start;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  .aw-ui:not(.aw-phone) .aw-top-right > :not(.aw-p-help, .aw-p-options, .aw-p-tool-dock) {
    grid-column: 1 / -1;
  }
  .aw-ui:not(.aw-phone) .aw-bottom-right {
    max-height: max(130px, calc(100% - 180px));
  }
  .aw-ui:not(.aw-phone) .aw-bottom-right > :is(.aw-p-craft, .aw-p-telemetry-notice) {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .aw-ui:not(.aw-phone) .aw-bottom-right > .aw-p-craft { flex-shrink: 3; min-height: 64px; }
  .aw-ui:not(.aw-phone) .aw-p-telemetry-notice:has(.aw-privacy-card:not([hidden])) {
    position: relative;
    padding: 0.5em 0.7em;
  }
  .aw-ui:not(.aw-phone) .aw-privacy-trigger[aria-expanded="true"] {
    position: absolute;
    top: 4px;
    right: 6px;
  }
  .aw-ui:not(.aw-phone) .aw-privacy-card > :is(p,h2) { line-height: 1.3; margin: 0 0 0.3em; }
  .aw-ui:not(.aw-phone) .aw-bottom-left:has(.aw-water-house:not([hidden])) {
    max-height: calc(100dvh - 90px);
  }
}
`;
