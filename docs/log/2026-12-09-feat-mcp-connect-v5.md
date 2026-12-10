# MCP Connect v5 (`?flags=mcp-connect`: Remote MCP v7 `17` Tools / `5` Prompts + WebMCP v6 `16` Tools + Live `circuit` & `party` CLI Snippets)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-mcp-connect-v5`

## What Changed
Strictly inside `apps/web/src/mcp-connect/{model,boot,mcp-connect.test,mcp-connect.browser.test}.ts` and this log file (zero edits to `apps/web/src/flags/mcp-connect.ts`, `apps/collector/`, `tools/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills; `.aw-mcpc-trigger` `top: 12px; right: 176px;` preserved byte-for-byte):

1. **Remote MCP v7 & WebMCP v6 Directory Parity (`model.ts`):**
   - Updated `REMOTE_MCP_TOOL_NAMES` (`16 -> 17`, added `plan_scenic_circuit`).
   - Updated `WEBMCP_TOOL_NAMES` (`15 -> 16`, added `arcward_plan_scenic_circuit`).
   - Updated `MCP_PROMPT_DIRECTORY` (`4 -> 5`, added `plan_multi_agent_expedition`).
   - Kept `MCP_RESOURCE_DIRECTORY` at `5` (2 static + 3 URI templates).
2. **Live World-Aware `circuit` & `party` CLI Snippets + 1-Click Copy Circuit Command (`model.ts`, `boot.ts`):**
   - Expanded `buildMcpExplorerCliSnippets` from `7 -> 9` snippets, adding `circuit` (`node tools/mcp-explorer/src/cli.ts circuit --url ... --ring ... [--generator <gen>] [--ends caps --bands <n>]` across all 20 live generators + O'Neill Option B cylinders) and `party` (`node tools/mcp-explorer/src/cli.ts party --url ... --ring ... --party-size 3`).
   - Added 1-click **Copy Circuit Command** button (`data-action="copy-circuit-cmd"`) in Section 1 actions with `aria-live="polite"` status announcement and `opts.copyText` -> Clipboard API -> `execCommand('copy')` textarea fallback (with `finally` cleanup).
   - Updated Section 1 (`External MCP v7`) & Section 2 (`Live WebMCP v6`) headers and badge text cleanly.
3. **Node & Real Chromium Tests (`mcp-connect.test.ts`, `mcp-connect.browser.test.ts`):**
   - Verified `17` Remote MCP v7 tools, `16` WebMCP v6 tools, `5` resources, `5` prompts, `9` CLI snippets (Open Ring, O'Neill Option B, and `badlands-hoodoos-v1`), `await page.viewport(1440, 900)`, exact `top: 12px; right: 176px;` trigger pill position, WCAG 2.2 AA contrast (`>= 4.5:1`), 1-click `Copy Circuit Command`, and clean `stop()` teardown.

## Verification
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `pnpm exec biome check apps/web/src/mcp-connect/`: **PASS (4 files, 0 issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`mcp-connect.test.ts`, `skeleton/flags.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts`): **PASS**
- `vite build apps/web`: **PASS**
