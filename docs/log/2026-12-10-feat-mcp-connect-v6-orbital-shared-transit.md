# 2026-12-10 — MCP Connect v6 (`?flags=mcp-connect`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-mcp-connect-v6-orbital-shared-transit`
- **Scope (`owns`):** `apps/web/src/mcp-connect/{model.ts,boot.ts,mcp-connect.test.ts,mcp-connect.browser.test.ts}` + this log file (zero edits to `apps/web/src/flags/mcp-connect.ts`, `packages/core`, or `pnpm-lock.yaml`).

## What Changed

1. **Remote MCP v9 (`20` tools + `7` resources) & WebMCP v8 (`20` browser tools) Parity (`model.ts`, `boot.ts`):**
   - Expanded `REMOTE_MCP_TOOL_NAMES` from 17 to 20 (`find_landmark_vista`, `plan_orbital_launch`, `list_active_shared_worlds`).
   - Expanded `MCP_RESOURCE_DIRECTORY` from 5 to 7 (`arcward://world/{ringKey}/terrain-profile`, `arcward://world/{ringKey}/transit-and-caves`) and added `buildTerrainProfileUri` + `buildTransitCavesUri`.
   - Expanded `WEBMCP_TOOL_NAMES` from 16 to 20 (`arcward_find_landmark_vista`, `arcward_get_terrain_profile`, `arcward_plan_orbital_launch`, `arcward_get_transit_and_caves`).
   - Wired live `listWorldGenerators().length` (`>= 22`, future-proof) inside the lazy-loaded `boot.ts` modal chunk (cold-boot bundle diet stays clean).
2. **MCP Explorer CLI v9 Snippets (`9 -> 14` commands) & 1-Click Actions (`model.ts`, `boot.ts`):**
   - Added habitat-aware CLI snippets for `vista`, `profile`, `launch`, `worlds`, and `transit-caves`.
   - Added 1-click `Copy Transit & Caves URI` (`data-action="copy-transit-caves-uri"`) and `Copy Launch Command` (`data-action="copy-launch-cmd"`) actions.
3. **Live `/w/` Shared-World Join URLs & O'Neill Option B `3L+3W` Preview Hints (`model.ts`, `boot.ts`):**
   - Updated `WEBMCP_SHARED_FLAGS` and `SHARED_WORLD_CORE_FLAGS` so `/w/<ring>` join URLs always include `shared-edits,live-presence` (plus `webmcp,explorer-avatars` when `enableWebMcpSuite !== false`).
   - Added `describeOptionBBands` + `buildOptionBPreviewHint` handling both even `6` and odd `3` (`3L+3W`) Option B bands, rendering a live WCAG 2.2 AA hint banner (`[data-option-b-hint]`) in the Connect modal and including Option B guidance in the generated Explorer prompt.
4. **CSS & Accessibility Polish (`boot.ts`):**
   - Zero `!important`, zero `.aw-ui[hidden]`, added `body.aw-clean` alongside `html.aw-clean` / `body:has(.aw-ui.aw-clean)`, and enforced full `:hover:not(:disabled)` + `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`) + `:focus-visible` (`2px solid Highlight`) specificity parity inside `@media (forced-colors: active)`.

## Verification

- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/mcp-connect/`: 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`mcp-connect.test.ts`, `bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium `1440×900` (`mcp-connect.browser.test.ts`): PASS
- `@arcward/web` `vite build`: PASS
