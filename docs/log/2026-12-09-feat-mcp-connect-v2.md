# 2026-12-09 — MCP Connect v2: WebMCP v3 (11 tools), Remote MCP v4 (14 tools) & Live Habitat-Aware CLI Snippets (`?flags=mcp-connect`)

- **Author:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-mcp-connect-v2`
- **Scope:** Strictly inside `apps/web/src/mcp-connect/{model,boot,mcp-connect.test,mcp-connect.browser.test}.ts` + this log file. Zero edits to `apps/web/src/flags/mcp-connect.ts`, `webmcp/`, `agent-explorer/`, `scenic-tour/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`. Zero new HUD pills; cold-boot-diet safe.

## What Changed

1. **Full WebMCP v3 (`11` tools) & Remote MCP v4 (`14` tools) Tool Directories (`model.ts`, `boot.ts`):**
   - Expanded `WEBMCP_TOOL_NAMES` from 7 to all **11 WebMCP v3 tools** (`arcward_observe_surroundings`, `arcward_sample_local_grid`, `arcward_scout_for`, `arcward_move_to`, `arcward_set_locomotion`, `arcward_capture_view`, `arcward_probe_reticle`, `arcward_list_world_generators`, `arcward_plan_route`, `arcward_get_environment_telemetry`, `arcward_preview_world_generator`).
   - Added `REMOTE_MCP_TOOL_NAMES` exposing all **14 Remote Headless MCP v4 tools** (`observe_surroundings`, `sample_local_grid`, `move_to`, `scout_for`, `place_cairn`, `place_echo_stone`, `render_topo_card`, `list_nearby_landmarks`, `plan_route`, `get_shared_world_activity`, `list_world_generators`, `submit_shared_edit`, `preview_world_generator`, `get_habitat_profile`).
   - Rendered both directories (`[data-tool-dir="remote-mcp"]` and `[data-tool-dir="webmcp"]`) inside the existing Connect AI Agent (`Alt+Shift+N`) modal alongside the live `navigator.modelContext` status badge (`WebMCP v3 Active (11 tools)` / `navigator.modelContext Ready` / `Browser WebMCP Unavailable`).

2. **Context-Aware Standalone CLI Snippets (`tools/mcp-explorer`) (`model.ts`, `boot.ts`):**
   - Added `buildMcpExplorerCliSnippets({ origin, ringName, spec })` generating 3 ready-to-run CLI commands pre-filled dynamically from the active world (`explore` with `--leave-beacon`, `habitat-profile`, and `compare-generators`):
     - Sanitizes origin (falling back to `https://arcward.app`) and ring slug, and includes `--generator <id>` on `explore` when non-default (`!== 'ring-v1'`).
     - Automatically appends `--ends caps --bands <n>` on closed O'Neill cylinders and `--avoid-windows` on `explore` when viewing Option B banded habitats (`bands >= 2`).
   - Added a **Standalone CLI Snippets (`tools/mcp-explorer`)** section inside the modal with 3 cards (`data-cli-snippet="explore|habitat-profile|compare-generators"`), 1-click Copy buttons (`data-action="copy-cli-..."`) announcing via the `aria-live="polite"` status line, live updates on `app.onRingChange`, `getCliSnippets()` on `McpConnectHandle`, and full `cliCodeEls.clear()` cleanup inside `stop()`.
   - Preserved WCAG 2.2 AA contrast (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `#5106`-compliant CSS, zero `innerHTML`, and zero new HUD pills.

3. **Tests (`mcp-connect.test.ts`, `mcp-connect.browser.test.ts`):**
   - Updated unit tests to pin all 11 WebMCP v3 tools, all 14 Remote MCP v4 tools, `buildMcpExplorerCliSnippets` across Open Ring, O'Neill Option B (`--ends caps --bands 6 --avoid-windows`), and solid cylinder (`bands = 1`, no `--avoid-windows`) habitats, plus `handle.getCliSnippets()`.
   - Updated Chromium browser tests to verify all 14 Remote MCP v4 + 11 WebMCP v3 chips render in the modal, habitat-aware CLI snippets populate with `--generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows` at WCAG AA `>= 4.5:1` contrast, and clicking `copy-cli-explore` / `copy-cli-habitat-profile` copies the exact commands and announces via `.aw-mcpc-status`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15`, incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)**
- `biome check apps/web/src/mcp-connect/`: **PASS (`4` files, `0` issues)**
- `tsc --noEmit` (`apps/web/tsconfig.json` & `apps/web/tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/mcp-connect/mcp-connect.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`, `src/skeleton/bundle-diet.test.ts`): **4/4 files, 18/18 PASS (`1.15 s`)**
- `vite build apps/web`: **PASS (`1,557` modules, `1.59 s`)**
- Real Chromium (`--project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts`): verified during independent pre-verification + CI.
