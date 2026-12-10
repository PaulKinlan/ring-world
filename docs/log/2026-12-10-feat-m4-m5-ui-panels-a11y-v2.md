# 2026-12-10 — M4/M5 UI Panels (`cairns`, `echo-stones`, `script-decoder`, `craft`) Zero-`!important`, Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Polish

- **Author:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/feat-m4-m5-ui-panels-a11y-v2`
- **Scope:** Strictly `packages/ui/src/panels/{cairns,echo-stones,script-decoder,craft}/**` + this log (zero edits to shared `packages/ui/src/{index,mount,style,types}.ts`, `packages/core`, or `pnpm-lock.yaml`).

## What Changed

1. **`packages/ui/src/panels/cairns/panel.ts` (M4 Signal Cairns):**
   - Removed legacy `display: none !important;` and expanded Clean View hide across `html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, and `.aw-ui.aw-clean`.
   - Fixed `@media (forced-colors: active)` button contrast regression: moved interactive `.aw-cairn-marker` (including `:hover:not(:disabled)` and `[data-kind="beacon"]`) and `.aw-cairn-open-btn` / `.aw-cairn-inspector button` onto `ButtonFace`/`ButtonText`, added `Field`/`FieldText` for `.aw-cairn-field select`, `color: inherit` on inner button text spans, and unprefixed `:focus-visible`.
   - Added `#3053`/`#3088` unnested `:where(body:has(...))` `max-height` yields on `dialog.aw-cairn-dialog` and exported additive `CAIRNS_CSS`.
2. **`packages/ui/src/panels/echo-stones/panel.ts` (M4 Resonance Echo-Stones):**
   - Removed legacy `display: none !important;` and expanded Clean View hide across `html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, and `.aw-ui.aw-clean`.
   - Fixed `@media (forced-colors: active)` button contrast regression: moved interactive `.aw-echo-marker` and `.aw-echo-open-btn` onto `ButtonFace`/`ButtonText` (both prefixed & unprefixed), added `Field`/`FieldText` for `.aw-echo-field select`, `color: inherit` on marker labels/distances, and unprefixed `:focus-visible`.
   - Added `#3053`/`#3088` unnested `:where(body:has(...))` `max-height` yields on `dialog.aw-echo-dialog` and exported additive `ECHO_STONES_CSS`.
3. **`packages/ui/src/panels/script-decoder/panel.ts` (M4 Builders' Script Decoder):**
   - Matched `:hover:not(:disabled)`, `[data-decoded="true"]`, `[aria-pressed="true"]`, `[aria-pressed="true"]:hover:not(:disabled)`, and `:focus-visible` (`2px solid Highlight`) in both `.aw-ui button.*` and unprefixed `button.*` forms inside `@media (forced-colors: active)`.
   - Added Clean View hide (`body.aw-clean`/`body:has(.aw-ui.aw-clean)`), `#3053`/`#3088` `max-height` yields on `dialog.aw-decoder-dialog`, and exported additive `SCRIPT_DECODER_CSS`.
4. **`packages/ui/src/panels/craft/panel.ts` (M2/M5 Craft Tier Telemetry):**
   - Added Clean View hide, `.aw-p-craft button:focus-visible`, and `@media (forced-colors: active)` rules covering `.aw-craft-fill[data-boost="true"]`, `.aw-craft-fill[data-low="true"]`, `.aw-p-craft button` + `:hover:not(:disabled)` (`ButtonFace`/`ButtonText`), `[aria-pressed="true"]` (`Highlight`/`HighlightText`), and `:focus-visible` (`2px solid Highlight`); exported additive `CRAFT_CSS`.
5. **Tests:** Added Node CSS regression coverage across all 4 suites.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check`: **20 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`cairns`, `echo-stones`, `script-decoder`, `craft`): **4/4 files, 25/25 PASS (`185 ms`)**
