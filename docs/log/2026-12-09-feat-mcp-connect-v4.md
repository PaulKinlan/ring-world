# 2026-12-09 — MCP Connect v4 (`?flags=mcp-connect`): Remote MCP v6 (`16` Tools, `5` Resources) & WebMCP v5 (`15` Tools) Parity + `brief` / `compare-live` Snippets

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-connect-v4`
**Owned scope:** `apps/web/src/mcp-connect/{model,boot,mcp-connect.test,mcp-connect.browser.test}.ts`, `docs/log/2026-12-09-feat-mcp-connect-v4.md`

## What Was Done

1. **Synced live tool & resource directories (`apps/web/src/mcp-connect/model.ts`):**
   - `REMOTE_MCP_TOOL_NAMES`: `15 -> 16` (`+ compare_world_generators`).
   - `WEBMCP_TOOL_NAMES`: `13 -> 15` (`+ arcward_compare_generators`, `arcward_get_expedition_brief`).
   - `MCP_RESOURCE_DIRECTORY`: `4 -> 5` (`+ arcward://world/{ringKey}/expedition-brief`).
   - Added `buildExpeditionBriefUri(ringName)` returning `arcward://world/<slug>/expedition-brief`.
   - Extended `buildMcpExplorerCliSnippets()` (`5 -> 7` world-aware CLI snippets) adding `brief` (`cli.ts brief --url <origin>/mcp --ring <slug>`) and `compare-live` (`cli.ts compare-live --url <origin>/mcp --ring <slug> [--ends caps --bands <n>]`).
2. **Wired 1-click Copy Brief URI & updated headings (`apps/web/src/mcp-connect/boot.ts`):**
   - Added 1-click **`Copy Brief URI`** button (`data-action="copy-brief-uri"`) alongside `Copy MCP Client JSON` and `Copy Explorer Prompt`, announcing copy status via `aria-live="polite"`.
   - Updated section titles to Remote MCP v6 (`16 tools`) and WebMCP v5 (`15 tools`).
   - Preserved `.aw-mcpc-trigger` (`top: 12px; right: 176px;`), `Alt+Shift+N`, capture-phase `Escape`, `#5106`-clean CSS, zero `innerHTML`, and full `stop()` teardown byte-for-byte.
3. **Updated Tests (`mcp-connect.test.ts` & `mcp-connect.browser.test.ts`):**
   - Verified all `16` Remote MCP v6 tools, `15` WebMCP v5 tools, `5` resources, `4` prompts, `7` CLI snippets, and 1-click `Copy Brief URI` / `brief` / `compare-live` copy actions.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check apps/web/src/mcp-connect/`: **PASS (4 files, 0 issues)**
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/mcp-connect/mcp-connect.test.ts`: **PASS (1/1 file, 7/7 tests)**
- `pnpm --filter @arcward/web exec vite build`: **PASS**
