# 2026-12-10 — M4 MCP Connect v7: Permanent CI-Flake Fix, Defaulted Option B `3L+3W`, Live `/w/` Context & Hygiene Parity

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`, **#100** century PR!)
**Branch:** `antigravity/feat-mcp-connect-v7-flake-optionb`

## What changed

1. **Permanent CI-Flake Fix (`apps/web/src/mcp-connect/mcp-connect.browser.test.ts`):**
   - Replaced the fixed `await new Promise((r) => setTimeout(r, 20))` waiting on native `dialog.close()` `'close'` event with `await vi.waitFor(..., { timeout: 3000 })` so CI never flakes under heavy load.
   - Added real Chromium `1440×900` `0 px` overlap checks against `Share | Saved` & `PERFORMANCE` landmarks plus `body.aw-clean` hide and zero-`!important` forced-colors assertions.

2. **Defaulted O'Neill Option B `3L+3W` & `>= 24` Generator Context (`apps/web/src/mcp-connect/{model.ts,boot.ts}`):**
   - Updated `describeOptionBBands` & `buildOptionBPreviewHint` to accept optional `generator` and normalize defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` (when `bands` is omitted) to `6` alternating strips (`3L+3W`), while honoring explicit even `6` / odd `3` -> `3L+3W` and keeping explicit `bands: 1` (Option A) non-Option-B.
   - Unified `buildMcpExplorerCliSnippets` through `describeOptionBBands` so defaulted `oneill-banded-v1` and odd `bands: 3` both emit `--ends caps --bands 6 --avoid-windows` cleanly.
   - Updated `MCP_RESOURCE_DIRECTORY` catalog description (`24+`), `liveWorldGeneratorCount()` fallback (`24`), and added live `/w/` `Session Mode: Live Shared /w/ (co-exploration active)` context to `buildExplorerPrompt` when mounted on `/w/<ring>`.

3. **4-Selector Clean View, Isolated Escape & Forced-Colors Parity (`apps/web/src/mcp-connect/{model.ts,boot.ts}`):**
   - Added `doc.body?.classList?.contains('aw-clean')` to `hasCleanModeActive` and `.aw-clean button.aw-mcpc-trigger` to `MCP_CONNECT_CSS` for full 4-selector Clean View parity (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-clean`).
   - Hardened `escapeGuardDoc` with `get body()` and isolated `activeElement` to descendants of `dialog` so a background `<input>` outside the modal never blocks Escape while stacked-modal, IME `229`, modifier, and Clean View guards remain enforced.
   - Added explicit `CanvasText` rules for dialog text/titles/labels/URIs/status inside `@media (forced-colors: active)` with zero `!important`.

## Checks & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/mcp-connect/`: **4 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/mcp-connect/mcp-connect.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 14/14 tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts`: **1/1 real Chromium `1440×900` PASS (`0 px` overlap)**
- `pnpm --filter @arcward/web exec vite build`: **PASS**
