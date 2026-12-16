// The overlay's CSS, kept with the code so the package has no asset pipeline. Every rule
// is under `.aw-ui`, so nothing leaks into the page.
export const UI_CSS = `
.aw-ui {
  --aw-scale: 1;
  --aw-sc: clamp(0.75, var(--aw-scale, 1), 2);
  --aw-bg: rgb(10 13 20 / var(--aw-bg-alpha, 0.78));
  --aw-bg-strong: rgb(10 13 20 / 0.94);
  --aw-surface-hi: rgb(255 255 255 / 0.06);
  --aw-line: rgb(255 255 255 / 0.18);
  --aw-control-line: rgb(255 255 255 / 0.28);
  --aw-control-bg: rgb(255 255 255 / 0.09);
  --aw-control-hover: rgb(255 255 255 / 0.18);
  --aw-text: #f3f6fb;
  --aw-dim: #c3ccdc;
  --aw-accent: #ffc872;
  --aw-accent-bg: rgb(255 200 114 / 0.24);
  --aw-good: #86e0a2;
  --aw-warn: #ffb866;
  --aw-bad: #ff8f8f;
  --aw-radius: 0.8em;
  --aw-control-radius: 0.48em;
  position: absolute;
  inset: 0;
  pointer-events: none;
  color-scheme: dark;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: calc(0.875rem * var(--aw-sc));
  line-height: 1.45;
  color: var(--aw-text);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
  /* HUD ladder (#4734): above resting launcher pills (15), and above open body drawers (50)
     while a flyout is shown. Hosts that wrap .aw-ui in their own fixed root mirror this. */
  z-index: 30;
}
.aw-ui:has(.aw-presence-flyout:not([hidden]), .aw-p-atlas.aw-atlas-open:not([hidden])) { z-index: 60; }
.aw-ui *, .aw-ui *::before, .aw-ui *::after { box-sizing: border-box; }
.aw-ui .aw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.aw-area {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(27.5em, calc(100dvw - 24px));
}
.aw-area[hidden] { display: none; }
.aw-top-left { top: 12px; left: 12px; }
.aw-top-right { top: 12px; right: 12px; align-items: flex-end; }
.aw-bottom-left { bottom: 12px; left: 12px; }
.aw-bottom-right { bottom: 12px; right: 12px; align-items: flex-end; }
@media (min-width: 641px) {
  /* Play controls together on the right (#4827): Tools, then Walk / Fly / Craft, then the
     open tool's panel. The column stops above whatever sits in the bottom right corner
     (--aw-br-h, kept by mount.ts) and the tool panel scrolls inside itself. */
  .aw-ui .aw-top-right {
    max-height: calc(100% - 24px - var(--aw-br-h, 0px));
  }
  .aw-ui .aw-top-right > * { flex: 0 0 auto; }
  .aw-ui .aw-top-right > .aw-p-building,
  .aw-ui .aw-top-right > .aw-digging-hud {
    flex: 0 1 auto;
    min-height: 120px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  /* Walk / Fly / Craft can grow tall in Fly with Craft and Autopilot open. When the column is
     full it gives way together with the tool panels and scrolls inside itself (it has
     overflow-y: auto) instead of pushing into the bottom right corner or crushing the
     Performance HUD's quality buttons out of view (#5225). */
  .aw-ui .aw-top-right > .aw-p-mode {
    flex: 0 1 auto;
    min-height: 52px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .aw-ui .aw-top-right > .aw-p-mode:has(.aw-fly-tools:not([hidden])) {
    flex: 0 8 auto;
    min-height: 92px;
  }
  /* The dev-only Performance HUD yields before Building / Digging, while preserving room for
     Copy JSON and High / Low quality buttons when tall Fly controls share the rail. */
  .aw-ui .aw-top-right > .aw-p-perf-hud {
    flex: 0 2 auto;
    min-height: 0;
  }
}
@media (min-width: 641px) and (max-height: 760px) {
  /* On a short window with Craft instruments and the privacy notice both up there is no room
     left under Walk / Fly / Craft, so the dev-only Performance HUD steps aside. */
  .aw-ui:has(.aw-top-right > .aw-p-mode:not([hidden])):has(.aw-craft-instruments:not([hidden])):has(.aw-privacy-card:not([hidden]))
    .aw-top-right > .aw-p-perf-hud {
    display: none;
  }
}
.aw-panel {
  pointer-events: auto;
  background: linear-gradient(180deg, var(--aw-surface-hi), transparent 45%), var(--aw-bg);
  backdrop-filter: blur(14px) saturate(1.25);
  border: 1px solid var(--aw-line);
  border-radius: var(--aw-radius);
  padding: 0.78em 0.92em;
  box-shadow:
    0 1px 0 inset rgb(255 255 255 / 0.14),
    0 10px 28px rgb(0 0 0 / 0.42),
    0 1px 3px rgb(0 0 0 / 0.35);
}
.aw-panel[hidden] { display: none; }
.aw-panel:empty { display: none; }
.aw-panel h2 {
  margin: 0 0 0.5em;
  font-size: 0.85em;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-panel:has(> .aw-body[hidden]) > .aw-head { margin-bottom: 0; }
.aw-head { display: flex; }
.aw-ui .aw-collapse {
  display: flex;
  align-items: center;
  gap: 0.65em;
  width: calc(100% + 0.5em);
  min-height: max(24px, 1.85em);
  padding: 0.15em 0.25em;
  margin-inline: -0.25em;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--aw-control-radius);
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  text-align: start;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.aw-ui .aw-collapse:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.10);
  border-color: var(--aw-line);
}
.aw-head-label { flex: 0 0 auto; white-space: nowrap; }
.aw-head-summary {
  flex: 1 1 auto;
  max-width: 16em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-transform: none;
  letter-spacing: 0.01em;
  font-weight: 500;
  color: var(--aw-text);
  text-align: end;
}
.aw-collapse[aria-expanded="true"] .aw-head-summary { display: none; }
.aw-chev {
  flex: 0 0 auto;
  margin-inline-start: auto;
  width: 0.55em;
  height: 0.55em;
  border-right: 1.75px solid currentColor;
  border-bottom: 1.75px solid currentColor;
  transform: translateY(-0.1em) rotate(45deg);
  transition: transform 0.16s ease;
}
.aw-collapse[aria-expanded="false"] .aw-chev {
  margin-inline-start: 0.15em;
  transform: translateY(0) rotate(-45deg);
}
.aw-body[hidden] { display: none; }
.aw-row { display: flex; align-items: center; gap: 0.6em; }
.aw-row + .aw-row { margin-top: 0.48em; }
.aw-grow { flex: 1; min-width: 0; }
.aw-ui button, .aw-ui select {
  font: inherit;
  color: var(--aw-text);
  background: var(--aw-control-bg);
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  line-height: 1.25; padding: 0.3em 0.78em;
  min-height: max(28px, 2.15em);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.aw-ui select { padding-inline-end: 0.55em; }
.aw-ui select option { background: #141824; color: #f3f6fb; }
.aw-ui button:hover:not(:disabled),
.aw-ui select:hover:not(:disabled) {
  background: var(--aw-control-hover);
  border-color: rgb(255 255 255 / 0.42);
}
.aw-ui button:is([aria-pressed="true"], [aria-checked="true"]) {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 600;
}
.aw-ui :focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
/* Two kinds of pressed button, told apart by a mark before the label so the player can see
   how a control behaves before clicking it (#4828, #4843). Colour says only "on / selected",
   and it is the same amber everywhere.
   - choice: one of a set (Walk / Fly, quality, UI scale), wired as role="radio" + aria-checked.
   - toggle: independent on / off (Craft, Captions, Diagnostics), carrying aria-pressed.
   Options chips and the caption pills are covered here by their existing attributes. */
button[data-aw-kind="choice"]:is([aria-checked], [aria-pressed])::before,
button.aw-opt-chip:is([aria-checked], [aria-pressed]):not([data-opt-toggle])::before {
  content: "";
  display: inline-block;
  box-sizing: border-box;
  width: 0.78em;
  height: 0.78em;
  margin-inline-end: 0.45em;
  vertical-align: -0.06em;
  border: 0.13em solid currentColor;
  border-radius: 50%;
  opacity: 0.8;
}
button[data-aw-kind="choice"]:is([aria-checked="true"], [aria-pressed="true"])::before,
button.aw-opt-chip:is([aria-checked="true"], [aria-pressed="true"]):not([data-opt-toggle])::before {
  background: radial-gradient(circle, currentColor 0 38%, transparent 44%);
  opacity: 1;
}
button[data-aw-kind="toggle"][aria-pressed]::before,
button.aw-opt-chip[data-opt-toggle][aria-pressed]::before,
.aw-ui button.aw-cap-toggle[aria-pressed]::before,
.aw-ui button.aw-cap-mute[aria-pressed]::before {
  content: "";
  display: inline-block;
  box-sizing: border-box;
  width: 1.7em;
  height: 0.95em;
  margin-inline-end: 0.5em;
  vertical-align: -0.14em;
  border: 0.11em solid currentColor;
  border-radius: 999px;
  background: radial-gradient(circle at 0.38em 50%, currentColor 0 0.23em, transparent 0.27em);
  opacity: 0.8;
}
button[data-aw-kind="toggle"][aria-pressed="true"]::before,
button.aw-opt-chip[data-opt-toggle][aria-pressed="true"]::before,
.aw-ui button.aw-cap-toggle[aria-pressed="true"]::before,
.aw-ui button.aw-cap-mute[aria-pressed="true"]::before {
  background:
    radial-gradient(circle at calc(100% - 0.38em) 50%, var(--aw-kind-knob, #0b1220) 0 0.23em, transparent 0.27em),
    currentColor;
  opacity: 1;
}
/* On a solid amber chip the text is dark, so the knob is the light one. */
button.aw-opt-chip:is([aria-pressed="true"], [aria-checked="true"]) { --aw-kind-knob: #f8d288; }
.aw-ui input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  width: 100%;
  margin: 0;
  min-height: max(24px, 1.85em);
  cursor: pointer;
}
.aw-ui input[type="range"]::-webkit-slider-runnable-track {
  height: 5px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.24);
  border: 1px solid rgb(255 255 255 / 0.18);
}
.aw-ui input[type="range"]::-moz-range-track {
  height: 5px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.24);
  border: 1px solid rgb(255 255 255 / 0.18);
}
.aw-ui input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 15px;
  height: 15px;
  margin-top: -6px;
  border-radius: 50%;
  background: var(--aw-accent);
  border: 2px solid #0d111a;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.55);
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.aw-ui input[type="range"]::-moz-range-thumb {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--aw-accent);
  border: 2px solid #0d111a;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.55);
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.aw-ui input[type="range"]:hover::-webkit-slider-thumb,
.aw-ui input[type="range"]:active::-webkit-slider-thumb {
  transform: scale(1.12);
  box-shadow: 0 0 0 3px rgb(255 200 114 / 0.28), 0 2px 6px rgb(0 0 0 / 0.55);
}
.aw-ui input[type="range"]:hover::-moz-range-thumb,
.aw-ui input[type="range"]:active::-moz-range-thumb {
  transform: scale(1.12);
  box-shadow: 0 0 0 3px rgb(255 200 114 / 0.28), 0 2px 6px rgb(0 0 0 / 0.55);
}
.aw-ui label { color: var(--aw-dim); white-space: nowrap; }
.aw-label { min-width: 6.4em; }
.aw-title {
  font-size: 1.25em;
  font-weight: 600;
  letter-spacing: 0.01em;
  margin-bottom: 0.35em;
}
.aw-facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.2em 1em;
  margin: 0.65em 0 0;
}
.aw-facts[hidden] { display: none; }
.aw-facts dt { color: var(--aw-dim); }
.aw-facts dd { margin: 0; text-align: end; }
.aw-value { min-width: 4.6em; text-align: end; }
.aw-panel.aw-p-share {
  padding: 0;
  border-radius: 999px;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) {
  padding: 0.65em 0.8em;
  border-radius: var(--aw-radius);
}
.aw-ui .aw-share-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.42em 0.95em;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font-weight: 500;
}
.aw-ui .aw-share-btn:hover:not(:disabled) {
  background: var(--aw-control-hover);
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-btn {
  padding: 0.25em 0.65em;
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  background: var(--aw-control-bg);
}
.aw-ui .aw-restore {
  position: absolute;
  top: 12px;
  right: 12px;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.5em;
  padding: 0.42em 0.9em;
  border-radius: 999px;
  border: 1px solid var(--aw-line);
  background: linear-gradient(180deg, var(--aw-surface-hi), transparent 45%), var(--aw-bg);
  backdrop-filter: blur(14px) saturate(1.25);
  box-shadow: 0 1px 0 inset rgb(255 255 255 / 0.14), 0 8px 22px rgb(0 0 0 / 0.42);
  font-weight: 500;
}
.aw-ui .aw-restore[hidden] { display: none; }
.aw-ui .aw-restore kbd {
  display: inline-block;
  padding: 0.1em 0.42em;
  font: 600 0.85em/1.2 inherit;
  color: var(--aw-dim);
  background: rgb(255 255 255 / 0.10);
  border: 1px solid var(--aw-control-line);
  border-radius: 4px;
}
.aw-toast {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translate(-50%, 8px);
  background: var(--aw-bg-strong);
  border: 1px solid var(--aw-control-line);
  border-radius: 999px;
  padding: 0.48em 1.1em;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
  opacity: 0;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.aw-toast.aw-show { opacity: 1; transform: translate(-50%, 0); }
:where(.aw-ui:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-toast { bottom: 72px; }
:where(.aw-ui:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-toast { bottom: 126px; }
:where(.aw-ui:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-toast { bottom: 164px; }
.aw-ui.aw-locked .aw-panel {
  pointer-events: none;
  opacity: 0.78;
}
.aw-lock-hint {
  /* Below the centre of the view, well clear of the browser's own "press Esc" banner at
     the top of the page and of the tool reticles at the centre (#4831). */
  position: absolute;
  top: 62%;
  left: 50%;
  transform: translate(-50%, 6px);
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.25em;
  color: var(--aw-text);
  background: var(--aw-bg-strong);
  border: 1px solid var(--aw-line);
  border-radius: 14px;
  padding: 0.6em 1.2em;
  box-shadow: 0 6px 18px rgb(0 0 0 / 0.38);
  opacity: 0;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.aw-lock-hint-main { font-size: 1.3em; font-weight: 650; display: flex; align-items: center; gap: 0.5em; }
.aw-lock-hint-main kbd {
  font: inherit;
  font-size: 0.85em;
  padding: 0.12em 0.55em;
  border-radius: 6px;
  border: 1px solid currentColor;
  border-bottom-width: 3px;
  background: rgb(255 255 255 / 0.1);
}
.aw-lock-hint-sub { font-size: 0.88em; color: var(--aw-dim); }
.aw-lock-hint.aw-show { opacity: 1; transform: translate(-50%, 0); }
.aw-lock-hint[hidden] { display: none; }
.aw-ui {
  --aw-rh-help: 0px;
  --aw-rh-options: 0px;
  --aw-rh-tool-dock: 0px;
  --aw-rh-mode: 0px;
  --aw-rh-saved: 0px;
  --aw-rh-craft: 0px;
  --aw-rh-atlas: 0px;
  --aw-rh-iv2: 0px;
  --aw-rh-privacy: 0px;
  --aw-rh-presence: 0px;
  --aw-rh-narrow-bl: 0px;
  --aw-lh-ring: 0px;
  --aw-lh-tour: 0px;
  --aw-lh-orrery: 0px;
  --aw-lh-controls: 0px;
  --aw-lh-presence: 0px;
  --aw-lh-rotd: 0px;
}
.aw-ui:has(.aw-p-help:not([hidden])) { --aw-rh-help: 48px; }
.aw-ui:has(.aw-p-options:not([hidden])) { --aw-rh-options: 48px; }
.aw-ui:has(.aw-p-tool-dock:not([hidden])) { --aw-rh-tool-dock: 50px; }
.aw-ui:has(.aw-top-right > .aw-p-mode:not([hidden])) { --aw-rh-mode: 64px; }
.aw-ui:has(.aw-top-right > .aw-p-mode:not([hidden]) .aw-fly-tools:not([hidden])) { --aw-rh-mode: 224px; }
.aw-ui:has(.aw-top-right > .aw-p-mode:not([hidden]) .aw-bare-craft-bar:not([hidden])) { --aw-rh-mode: 128px; }
.aw-ui:has(.aw-top-right > .aw-p-mode:not([hidden]) .aw-fly-tools:not([hidden])):has(.aw-bare-craft-bar:not([hidden])) { --aw-rh-mode: 288px; }
.aw-ui:has(.aw-p-share:not([hidden]) .aw-bm-drawer:not([hidden])) { --aw-rh-saved: 165px; }
.aw-ui:has(.aw-p-share:not([hidden]) .aw-bm-drawer:not([hidden]) .aw-bm-item ~ .aw-bm-item) { --aw-rh-saved: 244px; }
.aw-ui:has(.aw-p-craft:not([hidden])) { --aw-rh-craft: 120px; }
.aw-ui:has(.aw-p-craft:not([hidden]) .aw-craft-instruments:not([hidden])) { --aw-rh-craft: 306px; }
.aw-ui:has(.aw-p-atlas:not([hidden])) { --aw-rh-atlas: 64px; }
.aw-ui:has(.aw-iv2-pill:not([hidden])) { --aw-rh-iv2: 58px; }
.aw-ui:has(.aw-privacy-card:not([hidden])) { --aw-rh-privacy: 246px; }
.aw-ui:has(.aw-p-presence:not([hidden])) { --aw-rh-presence: 56px; }
.aw-ui:has(.aw-p-ring-picker:not([hidden])) { --aw-lh-ring: 58px; }
.aw-ui:has(.aw-p-ring-picker:not([hidden]) > .aw-body:not([hidden])) { --aw-lh-ring: 262px; }
.aw-ui:has(.aw-p-ring-picker:not([hidden]) [data-tour="bar"]:not([hidden])) { --aw-lh-tour: 120px; }
.aw-ui:has(.aw-p-ring-picker:not([hidden]) [data-orrery="panel"]:not([hidden])) { --aw-lh-orrery: 118px; }
.aw-ui:has(.aw-p-controls-hint:not([hidden])) { --aw-lh-controls: 124px; }
.aw-ui:has(.aw-top-left > .aw-p-presence:not([hidden])) { --aw-lh-presence: 52px; }
.aw-ui:has(.aw-top-left > .aw-rotd:not([hidden])) { --aw-lh-rotd: 112px; }
@media (min-width: 641px) {
  /* Share left-column vertical budget (#4980): cap .aw-top-left when bottom-left is
     active, and cap .aw-bottom-left using the ResizeObserver-measured --aw-tl-h with a
     CSS fallback sum for synchronous first paint. */
  .aw-ui .aw-top-left {
    max-height: calc(100% - 24px);
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-block: 6px;
    scrollbar-width: thin;
    scrollbar-color: rgb(255 255 255 / 0.36) transparent;
  }
  .aw-ui:has(.aw-bottom-left > :not([hidden]):not(:empty)) .aw-top-left {
    max-height: max(64px, calc(100% - 174px));
  }
  .aw-ui .aw-top-left > .aw-panel,
  .aw-ui .aw-top-left > * {
    flex: 0 0 auto;
  }
  .aw-ui .aw-bottom-left {
    max-height: max(
      120px,
      calc(
        100% - 24px - min(
          calc(100% - 160px),
          max(
            var(--aw-tl-h, 0px),
            calc(
              var(--aw-lh-ring) + var(--aw-lh-tour) + var(--aw-lh-orrery) + var(--aw-lh-controls) +
                var(--aw-lh-presence) + var(--aw-lh-rotd) + 14px
            )
          )
        )
      )
    );
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-block: 6px;
    scrollbar-width: thin;
    scrollbar-color: rgb(255 255 255 / 0.36) transparent;
  }
  :where(.aw-ui .aw-bottom-left:has(> :not([hidden]):not(:empty):not(.aw-p-audio-captions))) {
    pointer-events: auto;
  }
  .aw-ui.aw-locked .aw-bottom-left {
    pointer-events: none;
  }
  .aw-ui .aw-bottom-left > .aw-panel,
  .aw-ui .aw-bottom-left > * {
    flex: 0 0 auto;
  }
  .aw-ui
    .aw-bottom-left:where(
      :has(
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
      )
    ) {
    gap: 5px;
  }
  .aw-ui
    .aw-bottom-left:where(
      :has(
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
      )
    )
    > :not(.aw-p-audio-captions) {
    padding: 0.5em 0.78em;
  }
  .aw-ui
    .aw-bottom-left:where(
      :has(
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
      )
    )
    > :not(.aw-p-audio-captions)
    h2 {
    margin-bottom: 0.32em;
  }
  .aw-ui
    .aw-bottom-left:where(
      :has(
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
      )
    )
    .aw-row
    + .aw-row {
    margin-top: 0.28em;
  }
  .aw-ui
    .aw-bottom-left:where(
      :has(
        > :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
          ~ :not([hidden]):not(:empty):not(.aw-p-audio-captions)
      )
    )
    > :not(.aw-p-audio-captions)
    button {
    min-height: max(24px, 1.85em);
    padding: 0.2em 0.62em;
  }
}
/* When the Tools dock is active (without a phone .aw-menu-btn), these five modal launchers live
   inside Tools (/) and their hotkeys (Z, Shift+L, Shift+G, Shift+U) instead of stacking collapsed
   pills in the bottom-left HUD column across both desktop and <=640px windows (#5006, #5225).
   Standalone tests without tool-dock, ?flags=no-ui-tool-dock, phone menu sheets, active transit
   rides, and open <dialog open> modals stay unaffected. */
.aw-ui:not(:has(.aw-menu-btn)):has(.aw-top-right > .aw-p-tool-dock:not([hidden]))
  .aw-bottom-left
  > :is(.aw-p-a11y-settings, .aw-p-gear, .aw-p-script-decoder, .aw-p-universe-chart):not(
    :has(dialog[open])
  ),
.aw-ui:not(:has(.aw-menu-btn)):has(.aw-top-right > .aw-p-tool-dock:not([hidden]))
  .aw-bottom-left
  > .aw-p-transit-ride:not(:has(dialog[open], .aw-transit-ride-card:not([hidden]))) {
  display: none;
}
.aw-ui:not(:has(.aw-menu-btn)):has(.aw-top-right > .aw-p-tool-dock:not([hidden]))
  .aw-bottom-left
  > :is(.aw-p-a11y-settings, .aw-p-gear, .aw-p-script-decoder, .aw-p-universe-chart):has(
    dialog[open]
  ),
.aw-ui:not(:has(.aw-menu-btn)):has(.aw-top-right > .aw-p-tool-dock:not([hidden]))
  .aw-bottom-left
  > .aw-p-transit-ride:has(dialog[open]):not(:has(.aw-transit-ride-card:not([hidden]))) {
  display: contents;
}
.aw-ui:not(:has(.aw-menu-btn)):has(.aw-top-right > .aw-p-tool-dock:not([hidden]))
  .aw-bottom-left
  > :is(
    .aw-p-a11y-settings,
    .aw-p-gear,
    .aw-p-script-decoder,
    .aw-p-transit-ride,
    .aw-p-universe-chart
  )
  > :is(.aw-a11y-open, .aw-gear-open, .aw-decoder-open, .aw-transit-open, .aw-uchart-open) {
  display: none;
}
@media (min-width: 641px) and (max-height: 800px) {
  /* On shorter desktop windows (1280x720, #4980), tighten left-column card rhythm and
     wrap single-button launcher pills onto compact horizontal rows so Time + all pills
     fit cleanly below controls-hint and Today's Ring without clipping. */
  .aw-ui:has(.aw-p-controls-hint:not([hidden])) { --aw-lh-controls: 112px; }
  .aw-ui .aw-top-left { gap: 6px; }
  .aw-ui .aw-top-left > .aw-panel { padding: 0.58em 0.8em; }
  .aw-ui
    .aw-bottom-left:has(
      > :is(
          .aw-p-cairns,
          .aw-p-artifacts,
          .aw-p-echo-stones,
          .aw-p-fauna-guide,
          .aw-p-field-journal,
          .aw-p-flag-hub,
          .aw-p-universe-chart
        ):not([hidden]):not(:empty)
    ) {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    align-content: safe flex-end;
    gap: 4px 6px;
    max-width: min(31em, calc(50dvw - 24px));
  }
  .aw-ui
    .aw-bottom-left:has(
      > :is(
          .aw-p-cairns,
          .aw-p-artifacts,
          .aw-p-echo-stones,
          .aw-p-fauna-guide,
          .aw-p-field-journal,
          .aw-p-flag-hub,
          .aw-p-universe-chart
        ):not([hidden]):not(:empty)
    )
    > * {
    flex: 1 0 100%;
    max-width: 100%;
  }
  .aw-ui
    .aw-bottom-left
    > :is(
      .aw-p-cairns,
      .aw-p-artifacts,
      .aw-p-echo-stones,
      .aw-p-fauna-guide,
      .aw-p-field-journal,
      .aw-p-flag-hub,
      .aw-p-universe-chart
    ):not(:has(> :not(style):not(dialog):not([hidden]) ~ :not(style):not(dialog):not([hidden]))) {
    flex: 0 0 auto;
    width: auto;
    max-width: 100%;
  }
  .aw-ui
    .aw-bottom-left
    > :is(.aw-p-cairns, .aw-p-artifacts, .aw-p-echo-stones):not(
      :has(> :not(style):not(dialog):not([hidden]) ~ :not(style):not(dialog):not([hidden]))
    ) {
    padding: 0.14em 0.28em;
  }
  .aw-ui
    .aw-bottom-left
    > :is(
      .aw-p-cairns,
      .aw-p-artifacts,
      .aw-p-echo-stones,
      .aw-p-fauna-guide,
      .aw-p-field-journal,
      .aw-p-flag-hub,
      .aw-p-universe-chart
    ):not(:has(> :not(style):not(dialog):not([hidden]) ~ :not(style):not(dialog):not([hidden])))
    button {
    min-height: 24px;
    padding: 0.14em 0.44em;
  }
  .aw-ui .aw-bottom-left > .aw-panel.aw-p-time {
    padding: 0.36em 0.64em;
  }
  .aw-ui .aw-bottom-left > .aw-panel.aw-p-time h2 {
    margin-bottom: 0.2em;
  }
  .aw-ui .aw-bottom-left > .aw-panel.aw-p-time .aw-row + .aw-row {
    margin-top: 0.2em;
  }
  .aw-ui .aw-bottom-left > .aw-panel.aw-p-time button {
    min-height: 24px;
    padding: 0.14em 0.48em;
  }
}
.aw-panel.aw-p-perf-hud {
  max-height: max(
    92px,
    calc(
      100dvh - 124px - var(--aw-rh-help) - var(--aw-rh-options) - var(--aw-rh-tool-dock) - var(--aw-rh-mode) -
        var(--aw-rh-saved) - var(--aw-rh-craft) - var(--aw-rh-atlas) - var(--aw-rh-iv2) -
        var(--aw-rh-privacy) - var(--aw-rh-presence) - var(--aw-rh-narrow-bl)
    )
  );
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-hud { width: min(26.5em, calc(100dvw - 24px)); font-size: 0.92em; }
.aw-hud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.45em;
}
.aw-hud-head h2 { margin: 0; }
.aw-ui .aw-hud-copy {
  font-size: 0.82em;
  padding: 0.16em 0.58em;
  min-height: max(24px, 1.8em);
  white-space: nowrap;
}
.aw-hud-quality {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.4em;
}
.aw-hud-res {
  font-variant-numeric: tabular-nums;
  font-size: 0.86em;
  color: var(--aw-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-hud-tier {
  display: inline-flex;
  gap: 0.25em;
  flex-shrink: 0;
}
.aw-ui .aw-hud-tier button {
  font-size: 0.8em;
  padding: 0.14em 0.52em;
  min-height: max(24px, 1.75em);
}
.aw-hud canvas { display: block; width: 100%; height: 54px; }
.aw-hud-summary { margin-top: 0.28em; color: var(--aw-text); }
.aw-hud-inspect { margin-top: 0.2em; color: var(--aw-dim); font-size: 0.86em; }
.aw-hud-inspect[hidden] { display: none; }
.aw-bars { display: flex; flex-direction: column; gap: 0.28em; margin-top: 0.35em; }
.aw-bar-row {
  display: grid;
  grid-template-columns: 6.2em 1fr 4.4em 4.6em;
  gap: 0.45em;
  align-items: center;
  cursor: pointer;
  border-radius: var(--aw-control-radius);
}
.aw-bar-row.aw-selected { background: rgb(255 255 255 / 0.06); }
.aw-ui .aw-bar-row .aw-name {
  background: transparent;
  border-color: transparent;
  padding: 0.14em 0.35em;
  min-height: max(24px, 1.75em);
  min-width: 24px;
  font-weight: 400;
  text-align: start;
  color: var(--aw-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-ui .aw-bar-row .aw-name:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.10);
  border-color: var(--aw-line);
  color: var(--aw-text);
}
.aw-ui .aw-bar-row .aw-name[aria-pressed="true"] {
  color: var(--aw-text);
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 600;
}
.aw-bar-val { text-align: end; white-space: nowrap; }
.aw-bar {
  position: relative;
  height: 9px;
  background: rgb(255 255 255 / 0.10);
  border: 1px solid rgb(255 255 255 / 0.16);
  border-radius: 3px;
  overflow: hidden;
}
.aw-bar > i { position: absolute; inset: 0 auto 0 0; background: var(--aw-good); }
.aw-bar > b { position: absolute; top: 0; bottom: 0; width: 2px; background: #ffffff; opacity: 0.9; }
.aw-bar.aw-over > i { background: var(--aw-bad); }
.aw-bar.aw-near > i { background: var(--aw-warn); }
.aw-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25em;
  font-size: max(0.82em, 0.6875rem);
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1.1;
  padding: 0.18em 0.38em;
  border-radius: 4px;
  border: 1px solid var(--aw-line);
  white-space: nowrap;
}
.aw-badge[data-status="ok"] {
  color: #c8f5d6;
  border-color: rgb(134 224 162 / 0.55);
  background: rgb(20 42 28 / 0.48);
}
.aw-badge[data-status="warn"] {
  color: #ffe3ba;
  border-color: rgb(255 184 102 / 0.72);
  border-style: dashed;
  background: rgb(255 184 102 / 0.18);
}
.aw-badge[data-status="over"] {
  color: #ffe0e0;
  border-color: var(--aw-bad);
  border-width: 1.5px;
  background: rgb(255 111 111 / 0.30);
}
.aw-sub {
  margin-top: 0.65em;
  color: var(--aw-dim);
  font-size: 0.88em;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.aw-link {
  display: block;
  width: min(24em, calc(100dvw - 44px));
  max-width: 100%;
  margin-top: 0.5em;
  font: inherit;
  color: var(--aw-text);
  background: rgb(0 0 0 / 0.45);
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  padding: 0.35em 0.6em;
}
.aw-link[hidden] { display: none; }
.aw-errors { width: min(25.5em, calc(100dvw - 24px)); }
.aw-errors ol { margin: 0; padding: 0; list-style: none; max-height: 160px; overflow: auto; }
.aw-errors li {
  padding: 0.28em 0;
  border-top: 1px solid var(--aw-line);
  color: #ffd9d9;
  overflow-wrap: anywhere;
}
.aw-errors li small { color: var(--aw-dim); margin-inline-end: 0.45em; }
.aw-errors .aw-row { margin-top: 0.45em; }
.aw-fly-tools {
  display: flex;
  flex-direction: column;
  gap: 0.4em;
  margin-top: 0.55em;
  padding-top: 0.5em;
  border-top: 1px solid var(--aw-line);
}
.aw-fly-tools[hidden] { display: none; }
.aw-fly-group {
  display: flex;
  align-items: baseline;
  gap: 0.5em;
}
.aw-fly-label {
  flex: 0 0 3.3em;
  font-size: 0.8em;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-radio-row {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45em;
  min-width: 0;
}
.aw-fly-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3em;
  min-width: 0;
}
.aw-ui .aw-fly-chips button {
  font-size: 0.86em;
  padding: 0.16em 0.5em;
  min-height: max(24px, 1.75em);
}
.aw-mode-readout {
  font-size: 0.84em;
  font-variant-numeric: tabular-nums;
  color: var(--aw-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 18rem;
  margin-inline-start: 0.25em;
}
.aw-mode-readout[hidden] { display: none; }
@media (max-width: 520px) {
  .aw-mode-readout[data-mode="walk"] { display: none; }
  .aw-mode-readout { max-width: 11rem; }
}

@media (max-width: 820px) {
  .aw-top-left { top: 8px; left: 8px; }
  .aw-top-right { top: 8px; right: 8px; }
  .aw-bottom-left { bottom: 8px; left: 8px; }
  .aw-bottom-right { bottom: 8px; right: 8px; }
  .aw-ui .aw-restore { top: 8px; right: 8px; }
  .aw-area { gap: 6px; max-width: min(22em, calc(50dvw - 12px)); }
  .aw-ui .aw-area > .aw-panel,
  .aw-ui .aw-area > * { max-width: 100%; }
  .aw-panel { padding: 0.58em 0.72em; }
  .aw-ui .aw-link { width: min(24em, 100%); }
  .aw-hud { width: min(25em, calc(50dvw - 12px)); font-size: 0.86em; }
  .aw-hud canvas { height: 42px; }
  .aw-bar-row { grid-template-columns: 6.2em 1fr 4em 4.4em; gap: 0.35em; }
  .aw-label { min-width: 5.4em; }
  .aw-errors { width: min(23em, calc(50dvw - 12px)); }
}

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
  .aw-top-left { grid-area: tl; align-self: start; }
  .aw-top-right { grid-area: tr; align-self: start; max-width: 48dvw; }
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
      calc(100dvh - 28px - max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px)))
    );
  }
  .aw-ui:has(.aw-bottom-left > :not([hidden]):not(:empty):not(.aw-p-audio-captions)) .aw-top-left,
  .aw-ui:has(.aw-bottom-left > :not([hidden]):not(:empty):not(.aw-p-audio-captions)) .aw-top-right {
    max-height: max(
      120px,
      calc(100dvh - 28px - max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px)) - 100px)
    );
  }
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
      calc(100dvh - 28px - max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px)) - 260px)
    );
  }
  .aw-ui .aw-bottom-right {
    max-height: min(260px, 34dvh);
  }
  .aw-ui .aw-bottom-left {
    max-height: max(
      140px,
      calc(100dvh - 148px - max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px)))
    );
  }
}

@media (max-width: 640px) and (max-height: 520px) {
  .aw-ui {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
    grid-template-areas:
      "tl tr"
      "bl br";
  }
  .aw-top-right { max-width: 100%; }
  .aw-area {
    max-height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    pointer-events: auto;
  }
  .aw-area:empty { pointer-events: none; }
  .aw-ui .aw-area > .aw-panel,
  .aw-ui .aw-area > * { flex: 0 0 auto; }
}

@media (pointer: coarse) {
  .aw-ui button,
  .aw-ui .aw-fly-chips button,
  .aw-ui select,
  .aw-ui [role="button"],
  .aw-ui [role="radio"],
  .aw-ui input[type="range"],
  .aw-ui input[type="search"],
  .aw-ui input[type="text"] {
    min-height: 44px;
  }
  .aw-ui input[type="range"]::-webkit-slider-thumb { width: 24px; height: 24px; margin-top: -8px; }
  .aw-ui input[type="range"]::-moz-range-thumb { width: 24px; height: 24px; }
}

@media (prefers-reduced-motion: no-preference) {
  @starting-style {
    .aw-toast.aw-show,
    .aw-lock-hint.aw-show {
      opacity: 0;
    }
  }
}

@supports (content-visibility: auto) {
  .aw-errors li {
    content-visibility: auto;
    contain-intrinsic-size: auto 26px;
  }
  .aw-bar-row {
    content-visibility: auto;
    contain-intrinsic-size: auto 24px;
  }
}

@supports (reading-flow: grid-rows) {
  @media (max-width: 640px) {
    .aw-ui {
      reading-flow: grid-rows;
    }
  }
}

@supports (reading-flow: flex-visual) {
  .aw-fly-chips,
  .aw-ui .aw-bottom-left {
    reading-flow: flex-visual;
  }
}

@supports (text-box: trim-both cap alphabetic) {
  .aw-ui .aw-badge,
  .aw-ui .aw-restore,
  .aw-ui .aw-restore kbd,
  .aw-toast,
  .aw-lock-hint,
  .aw-ui .aw-share-btn {
    text-box: trim-both cap alphabetic;
  }
}

@media (prefers-reduced-motion: reduce) {
  .aw-toast,
  .aw-lock-hint,
  .aw-chev,
  .aw-ui button,
  .aw-ui select {
    transition: none;
  }
  .aw-ui input[type="range"]::-webkit-slider-thumb {
    transition: none;
  }
  .aw-ui input[type="range"]::-moz-range-thumb {
    transition: none;
  }
}

@media (prefers-reduced-transparency: reduce) {
  .aw-panel,
  .aw-ui .aw-restore {
    background: var(--aw-bg-strong);
    backdrop-filter: none;
  }
}

@media (prefers-contrast: more) {
  .aw-ui {
    --aw-bg: rgb(6 8 12 / 0.96);
    --aw-bg-strong: #06080c;
    --aw-surface-hi: transparent;
    --aw-line: rgb(255 255 255 / 0.65);
    --aw-control-line: rgb(255 255 255 / 0.85);
    --aw-control-bg: rgb(255 255 255 / 0.14);
    --aw-control-hover: rgb(255 255 255 / 0.28);
    --aw-text: #ffffff;
    --aw-dim: #e4eaf5;
    --aw-accent: #ffd98a;
  }
  .aw-panel,
  .aw-ui .aw-restore {
    background: var(--aw-bg);
    backdrop-filter: none;
    border-width: 2px;
  }
  .aw-ui.aw-locked .aw-panel { opacity: 1; }
  .aw-ui button,
  .aw-ui select,
  .aw-bar,
  .aw-badge {
    border-width: 1.5px;
  }
  .aw-ui :focus-visible {
    outline-width: 3px;
    outline-offset: 2px;
  }
}

@media (forced-colors: active) {
  .aw-ui {
    --aw-bg: Canvas;
    --aw-bg-strong: Canvas;
    --aw-surface-hi: transparent;
    --aw-line: CanvasText;
    --aw-control-line: ButtonText;
    --aw-control-bg: ButtonFace;
    --aw-control-hover: ButtonFace;
    --aw-text: CanvasText;
    --aw-dim: CanvasText;
    --aw-accent: Highlight;
    --aw-accent-bg: Highlight;
    --aw-good: Highlight;
    --aw-warn: Highlight;
    --aw-bad: Highlight;
  }
  .aw-panel,
  .aw-ui .aw-restore,
  .aw-toast,
  .aw-lock-hint {
    background: Canvas;
    color: CanvasText;
    backdrop-filter: none;
    box-shadow: none;
    border: 1px solid CanvasText;
  }
  .aw-ui button,
  .aw-ui select {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  button:is([aria-pressed], [aria-checked])::before { forced-color-adjust: auto; }
  button:is([aria-pressed="true"], [aria-checked="true"]) { --aw-kind-knob: Highlight; }
  .aw-ui button:is([aria-pressed="true"], [aria-checked="true"]) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-bar {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-bar > i {
    background: Highlight;
  }
  .aw-bar > b {
    background: CanvasText;
    opacity: 1;
  }
  .aw-badge,
  .aw-badge[data-status="ok"],
  .aw-badge[data-status="warn"],
  .aw-badge[data-status="over"] {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui input[type="range"]::-webkit-slider-runnable-track {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-ui input[type="range"]::-moz-range-track {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-ui input[type="range"]::-webkit-slider-thumb {
    background: Highlight;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
  .aw-ui input[type="range"]::-moz-range-thumb {
    background: Highlight;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
}
`;
