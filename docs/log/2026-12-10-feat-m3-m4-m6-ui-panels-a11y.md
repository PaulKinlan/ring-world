# 2026-12-10 — M3/M4/M6 UI Panels (`fauna-guide`, `transit-ride`, `universe-chart`) Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Polish

- **Author:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/feat-m3-m4-m6-ui-panels-a11y`
- **Scope:** Strictly `packages/ui/src/panels/{fauna-guide,transit-ride,universe-chart}/{panel.ts,*.test.ts,*.browser.test.ts}` + this log (zero edits to `packages/ui/src/{index,mount,style,types}.ts`, `packages/core`, or `pnpm-lock.yaml`).

## What Changed

1. **`packages/ui/src/panels/fauna-guide/panel.ts` (M3 Creature Field Guide):**
   - Fixed `@media (forced-colors: active)` button contrast regression: moved all 4 interactive buttons (`.aw-fguide-open`, `.aw-fguide-close`, `.aw-fguide-action`, `.aw-fguide-card`) off `Canvas`/`CanvasText` onto `ButtonFace`/`ButtonText` with matching `:hover:not(:disabled)` and `[data-fguide-alert="true"]` specificity (both `.aw-ui button...` and unprefixed `button...`), added `:disabled` (`ButtonFace`/`GrayText`/`opacity: 1`), `color: inherit` on `.aw-fguide-card-meta`, `Canvas`/`CanvasText` on dialog/stat/dossier/badge surfaces, and unprefixed `:focus-visible` (`2px solid Highlight`).
   - Added `body.aw-clean` and `body:has(.aw-ui.aw-clean)` Clean View hide selectors and `#3053`/`#3088` unnested `:where(body:has(...))` `max-height` HUD-yield guards on `dialog.aw-fguide-dialog`.
   - Exported additive `FAUNA_GUIDE_CSS` for Node CSS regression tests.
2. **`packages/ui/src/panels/transit-ride/panel.ts` (M4 Transit Network & Compressed Ride):**
   - Upgraded `@media (forced-colors: active)` across all 7 interactive buttons (`open`, `abort`, `close`, `tab`, `station-btn`, `board`, `repair`) to match `:hover:not(:disabled)`, `[aria-pressed="true"]`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`ButtonFace`/`GrayText`), and `:focus-visible` (`2px solid Highlight`) in both `.aw-ui button...` and unprefixed `button...` forms, plus `.aw-transit-gbadge[data-weightless="true"]` and `.aw-transit-station-meta { color: inherit; }`.
   - Added `body.aw-clean` / `body:has(.aw-ui.aw-clean)` Clean View hide selectors and `#3053`/`#3088` `max-height` HUD-yield guards on `dialog.aw-transit-dialog`.
   - Exported additive `TRANSIT_RIDE_CSS`.
3. **`packages/ui/src/panels/universe-chart/panel.ts` (M6 Universe Star Chart & Builders' Gate Jump):**
   - Upgraded `@media (forced-colors: active)` across all 5 interactive buttons (`open`, `close`, `launch`, `sys-btn`, `jump`) to match `:hover:not(:disabled)`, `[aria-pressed="true"]`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`ButtonFace`/`GrayText`), and `:focus-visible` (`2px solid Highlight`) in both `.aw-ui button...` and unprefixed `button...` forms, plus `.aw-uchart-map-pane`/`.aw-uchart-list-pane`/`.aw-uchart-svg` (`Canvas`/`CanvasText`) and `.aw-uchart-sys-meta { color: inherit; }`.
   - Added `body.aw-clean` / `body:has(.aw-ui.aw-clean)` Clean View hide selectors and `#3053`/`#3088` `max-height` HUD-yield guards on `dialog.aw-uchart-dialog`.
   - Exported additive `UNIVERSE_CHART_CSS`.
4. **Tests:** Added Node CSS specificity/HUD-yield tests and live Chromium `CSSMediaRule` (`forced-colors: active`) CSSOM checks across all 3 panels.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check packages/ui/src/panels/fauna-guide packages/ui/src/panels/transit-ride packages/ui/src/panels/universe-chart`: **0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`fauna-guide`, `transit-ride`, `universe-chart`): **3/3 files, 14/14 PASS (`142 ms`)**
