// Portrait mobile layout and vertical area containment (`<= 640px`, #6781).
// Kept separate from `style.ts` so the legacy CSS file stays well below its LOC cap.
export const MOBILE_PORTRAIT_CSS = `
@media (max-width: 640px) {
  .aw-ui {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, auto);
    grid-template-rows: minmax(0, auto) minmax(0, 1fr) minmax(0, auto) minmax(0, auto);
    grid-template-areas:
      "tl tr"
      ".  ."
      "br br"
      "bl bl";
    gap: 6px 8px;
    max-height: 100%;
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right))
      max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }
  .aw-area {
    position: static;
    gap: 4px;
    max-width: 100%;
    min-width: 0;
    min-height: 0;
  }
  .aw-panel { padding: 0.42em 0.62em; }
  .aw-top-left { grid-area: tl; align-self: start; max-width: calc(50dvw - 12px); }
  .aw-top-right { grid-area: tr; align-self: start; max-width: min(48dvw, calc(50dvw - 12px)); }
  .aw-bottom-left { grid-area: bl; align-self: end; }
  .aw-bottom-right { grid-area: br; align-self: end; align-items: flex-end; }
  .aw-ui .aw-area > .aw-panel,
  .aw-ui .aw-area > * { max-width: 100%; }
  .aw-ui .aw-bottom-right > .aw-panel:has(.aw-privacy-card:not([hidden])) { width: 100%; }
  .aw-ui .aw-p-ring-picker .aw-row { flex-wrap: wrap; }
  .aw-ui .aw-p-ring-picker select { min-width: 6.2em; }
  .aw-ui .aw-link { width: min(24em, 100%); }
  .aw-ui .aw-restore {
    top: max(8px, env(safe-area-inset-top));
    right: max(8px, env(safe-area-inset-right));
  }
  .aw-lock-hint {
    max-width: calc(100dvw - 24px);
    overflow: hidden;
  }
  .aw-ui .aw-hud { width: 100%; }
  /* Narrow grid moves bottom-left below bottom-right, trimming perf-hud's vertical budget (#5225). */
  .aw-ui:not(:has(.aw-menu-btn)):has(.aw-bottom-left > :not([hidden]):not(:empty)) {
    --aw-rh-narrow-bl: 120px;
  }
  .aw-ui .aw-errors { width: 100%; }
}

@media (max-width: 640px) and (min-height: 521px) {
  .aw-ui .aw-area > .aw-panel,
  .aw-ui .aw-area > * {
    flex: 0 0 auto;
  }
  .aw-ui .aw-top-left,
  .aw-ui .aw-top-right,
  .aw-ui .aw-bottom-left,
  .aw-ui .aw-bottom-right {
    max-height: calc(100dvh - 16px);
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .aw-ui:has(.aw-bottom-right > :not([hidden]):not(:empty)) .aw-top-left,
  .aw-ui:has(.aw-bottom-right > :not([hidden]):not(:empty)) .aw-top-right {
    max-height: max(
      120px,
      calc(100dvh - 34px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))))
    );
  }
  .aw-ui:has(.aw-bottom-left > :not([hidden]):not(:empty)) .aw-top-left,
  .aw-ui:has(.aw-bottom-left > :not([hidden]):not(:empty)) .aw-top-right {
    max-height: max(
      120px,
      calc(100dvh - 34px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))) - 180px)
    );
  }
  .aw-ui:has(
      .aw-bottom-left > :not([hidden]):not(:empty):not(.aw-p-audio-captions):not(.aw-p-time)
    )
    .aw-top-left,
  .aw-ui:has(
      .aw-bottom-left > :not([hidden]):not(:empty):not(.aw-p-audio-captions):not(.aw-p-time)
    )
    .aw-top-right,
  .aw-ui:has(
      .aw-bottom-left
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
        ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
    )
    .aw-top-left,
  .aw-ui:has(
      .aw-bottom-left
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
        ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
    )
    .aw-top-right {
    max-height: max(
      120px,
      calc(100dvh - 34px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))) - 260px)
    );
  }
  .aw-ui .aw-bottom-right {
    max-height: min(260px, 34dvh);
  }
  .aw-ui .aw-bottom-left {
    max-height: calc(
      100dvh - 34px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px)))
    );
  }
  .aw-ui:has(
      .aw-top-left > :not([hidden]):not(:empty),
      .aw-top-right > :not([hidden]):not(:empty)
    )
    .aw-bottom-left {
    max-height: min(
      180px,
      max(
        80px,
        calc(100dvh - 154px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))))
      )
    );
  }
  .aw-ui:has(
      .aw-top-left > :not([hidden]):not(:empty),
      .aw-top-right > :not([hidden]):not(:empty)
    ):has(.aw-bottom-left > :not([hidden]):not(:empty):not(.aw-p-audio-captions):not(.aw-p-time))
    .aw-bottom-left,
  .aw-ui:has(
      .aw-top-left > :not([hidden]):not(:empty),
      .aw-top-right > :not([hidden]):not(:empty)
    ):has(
      .aw-bottom-left
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
        ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
    )
    .aw-bottom-left {
    max-height: min(
      260px,
      max(
        140px,
        calc(100dvh - 154px - min(260px, max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))))
      )
    );
  }
}`;
