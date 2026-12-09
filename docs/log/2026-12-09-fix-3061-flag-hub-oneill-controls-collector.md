# 2026-12-09 — Fix #3061 post-merge regressions (`flag-hub`, `oneill-cylinder`, `controls-guide`, `collector/mcp`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/fix-3061-flag-hub-oneill-controls-collector` (`Closes #3061`; Refs `#2905`, `#3003`, `#3009`, `#3013`)
- **Scope:** Strictly owned files inside `apps/web/src/flag-hub/{search,flag-hub-v2.browser.test}.ts`, `apps/web/src/oneill-cylinder/{boot,boot.browser.test}.ts`, `apps/web/src/controls-guide/{boot,controls-guide.browser.test}.ts`, `apps/collector/src/mcp/{compare-brief,compare-brief.test}.ts`, and this log file (`0` edits to `packages/core`, `apps/web/src/flags/`, or unrelated features).

## Fixes implemented

1. **Flag Hub live search (`#2905` — `apps/web/src/flag-hub/search.ts` + `flag-hub-v2.browser.test.ts`):**
   - Added `(0,3,2)` `:hover` and `:focus-visible` rules (`dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:hover/:focus-visible`, `dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:hover/:focus-visible`) inside `@media (forced-colors: active)` setting `background: ButtonFace; color: ButtonText; border-color: ButtonText;` (+ `Highlight` focus outline/border), matching the specificity of custom styling outside `forced-colors`.
   - Added Chromium CSSOM `CSSMediaRule` assertions inspecting the live `@media (forced-colors: active)` stylesheet.

2. **O'Neill Cylinder HUD v2 (`#3003` — `apps/web/src/oneill-cylinder/boot.ts` + `boot.browser.test.ts`):**
   - Updated `@media (forced-colors: active)` to style interactive buttons (`.aw-oneill-btn`, `.aw-oneill-action`, `.aw-oneill-close`) with `ButtonFace` / `ButtonText` / `ButtonBorder`, disabled buttons with `ButtonFace` / `GrayText`, links with `LinkText`, `:focus-visible` rules with `2px solid Highlight`, `(0,2,0)` `.aw-oneill-strip-badge[data-strip-kind]`, and matching `(0,3,0)` / `(0,2,0)` `:hover:not(:disabled)` and `:hover` rules.
   - Added Chromium CSSOM `CSSMediaRule` regression assertions for `:hover:not(:disabled)`, `[data-strip-kind]`, `ButtonFace`/`ButtonText`, and `:focus-visible`.

3. **Controls Guide (`#3009` — `apps/web/src/controls-guide/boot.ts` + `controls-guide.browser.test.ts`):**
   - Matched `:hover` selector specificity inside `@media (forced-colors: active)` across `button.aw-cg-trigger:hover`, `.aw-cg-mode-btn:hover`, `.aw-cg-close:hover`, `dialog.aw-cg-dialog button.aw-cg-search-clear:hover`, `dialog.aw-cg-dialog button.aw-cg-device-filter:hover`, `dialog.aw-cg-dialog button.aw-cg-copy-btn:hover`, and `[aria-pressed="true"]:hover` (`Highlight`/`HighlightText`), added matching `:focus-visible` selectors, and switched `dialog.aw-cg-dialog input.aw-cg-search-input` from `Canvas`/`CanvasText` to `Field`/`FieldText` (`GrayText` placeholder).
   - Added Chromium CSSOM `CSSMediaRule` regression assertions covering all `:hover`, `Field`/`FieldText`, `ButtonFace`/`ButtonText`, and `Highlight` rules.

4. **Remote MCP v6 `expedition-brief` (`#3013` — `apps/collector/src/mcp/compare-brief.ts` + `compare-brief.test.ts`):**
   - Replaced invalid `startPos` property with canonical `pos` in `routeParams` emitted for `plan_route(...)` (matching `tools.ts` `additionalProperties: false` schema).
   - Extended `compare-brief.test.ts` to parse the emitted `plan_route(...)` JSON argument payload, verify all keys against `MCP_TOOLS` `plan_route.inputSchema`, assert `'startPos'` is absent and `'pos'` is present, and execute `handleMcp('tools/call', { name: 'plan_route', arguments })`.

## Verification

- `biome check` across all 8 modified source/test files: **0 issues**.
- `@arcward/collector` `tsc --noEmit`: **0 errors**; Vitest (`src/mcp/compare-brief.test.ts`, `src/mcp/mcp.test.ts`): **2/2 files, 13/13 tests PASS**.
- `@arcward/web` `tsc --noEmit`: **0 errors**; Node Vitest (`src/flag-hub/`, `src/oneill-cylinder/`, `src/controls-guide/`): **5/5 files, 32/32 tests PASS**.
- `@arcward/web` Chromium `chromium-isolated --no-file-parallelism` (`src/flag-hub/flag-hub-v2.browser.test.ts`, `src/oneill-cylinder/boot.browser.test.ts`, `src/controls-guide/controls-guide.browser.test.ts`): **3/3 files, 3/3 tests PASS in 3.59s**.
- `node tools/check/src/cli.ts`: **16/16 repo checks PASS**.
- `pnpm --filter @arcward/web run build`: **1,775 modules built cleanly**.
