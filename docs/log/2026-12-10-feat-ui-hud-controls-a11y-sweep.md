# 2026-12-10 — Core HUD & Controls UI Panels (`tool-dock`, `survey-readout`, `mobile-menu`, `mode`) Zero-`!important`, Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Sweep

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ui-hud-controls-a11y-sweep`
- **Scope:** `packages/ui/src/panels/{tool-dock,survey-readout,mobile-menu,mode}/{panel.ts,panel.test.ts}` + `docs/log/2026-12-10-feat-ui-hud-controls-a11y-sweep.md` (`9` files; zero edits to `packages/core`, `packages/ui/src/{index,mount,style,types,mobile-layout}.ts`, or `pnpm-lock.yaml`).

## What Changed

1. **`tool-dock/panel.ts` (`TOOL_DOCK_CSS`):**
   - Removed all 3 `!important` rules in `@media (prefers-reduced-motion: reduce)`.
   - Completed all 4 Clean View selectors (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`) across both `.aw-panel.aw-p-tool-dock` and `dialog.aw-tooldock-dialog`.
   - Added all 6 equal-specificity `:where(body:has(...))` `#3053`/`#3088` progressive `max-height` tiers (`100dvh - 140px` .. `100dvh - 328px`) on `dialog.aw-tooldock-dialog`.
   - Hardened `@media (forced-colors: active)` with `:hover:not(:disabled)`, `[data-selected="true"]:hover:not(:disabled)`, `:disabled` (`GrayText`, `opacity: 1`), `color: inherit` inner item text, `.aw-tooldock-search::placeholder`, `.aw-tooldock-empty`, and `:focus-visible` (`outline: 2px solid Highlight`).
2. **`survey-readout/panel.ts` (`SURVEY_READOUT_CSS`):**
   - Removed all 3 `!important` rules in `@media (prefers-reduced-motion: reduce)`.
   - Added complete 4-selector Clean View hide and all 6 progressive `#3053`/`#3088` `max-height` tiers + `overflow-y: auto` on `.aw-panel.aw-p-survey-readout`.
   - Hardened `@media (forced-colors: active)` with `Field`/`FieldText` + `::placeholder` on `input.aw-survey-link`, `.aw-panel.aw-p-survey-readout` surface tokens, `:hover:not(:disabled)` / `[aria-pressed='true']:hover:not(:disabled)` / `:disabled` (`GrayText`), and `color: inherit` on inner pin spans.
3. **`mobile-menu/panel.ts` (`MOBILE_MENU_CSS`):**
   - Removed all 3 `!important` rules in `@media (prefers-reduced-motion: reduce)`.
   - Added 4-selector Clean View hide for `.aw-panel.aw-p-mobile-menu` & `.aw-ui.aw-phone dialog.aw-sheet`, plus all 6 progressive `#3053`/`#3088` `max-height` tiers on `dialog.aw-sheet`.
   - Hardened `@media (forced-colors: active)` with `:hover:not(:disabled)`, `:disabled` (`GrayText`), `.aw-sheet button`, and `Field`/`FieldText` on `.aw-sheet input`/`select`.
4. **`mode/panel.ts` (`MODE_CSS`):**
   - Removed all 3 `!important` rules in `@media (prefers-reduced-motion: reduce)`.
   - Added 4-selector Clean View hide and all 6 progressive `#3053`/`#3088` `max-height` tiers + `overflow-y: auto` on `.aw-panel.aw-p-mode`.
   - Hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-mode` container parity and `:hover:not(:disabled)` / `[aria-pressed="true"]:hover:not(:disabled)` / `:disabled` (`GrayText`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/ui/src/panels/{tool-dock,survey-readout,mobile-menu,mode}`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`tool-dock`, `survey-readout`, `mobile-menu`, `mode`): **7/7 files, 25/25 PASS (`284 ms`)**
- `@arcward/ui` real Chromium (`--project chromium-isolated` across `tool-dock`, `survey-readout`, `mode`, and `mobile-layout`): **4/4 files, 35/35 PASS (`2.12 s` + `1.61 s`)**
