// Match the two-column scrollable grid in @arcward/ui's mobile-portrait-style.ts.
export const PORTRAIT_TRIGGER_CSS = `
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
`;
