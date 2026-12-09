# 2026-12-09 — MCP Connect v3 (`?flags=mcp-connect`): Native MCP 2025-03-26 Resources & Prompts Directory, Live CLI Snippets & 1-Click MCP Client Config JSON

- **Agent:** `[antigravity gemini-4-neon]` (`contracts` swarm worker)
- **Branch:** `antigravity/feat-mcp-connect-v3`
- **Scope:** Strictly inside `apps/web/src/mcp-connect/**` + this log file (zero edits to `apps/web/src/flags/mcp-connect.ts`, `apps/collector/`, `tools/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills; preserves exact `.aw-mcpc-trigger` placement `top: 12px; right: 176px;` byte-for-byte).

## Summary

Upgraded `?flags=mcp-connect` ("Invite an AI Agent", `Alt+Shift+N`) to full **Remote MCP v5 + WebMCP v4 + MCP 2025-03-26 Resources & Prompts** parity:

1. **Updated Tool & Native MCP 2025-03-26 Resources / Prompts Directories (`model.ts`, `boot.ts`):**
   - Expanded `REMOTE_MCP_TOOL_NAMES` (`14 -> 15`, adding `list_world_activity`) and `WEBMCP_TOOL_NAMES` (`11 -> 13`, adding `arcward_get_world_catalog` & `arcward_navigate_habitat`).
   - Added `MCP_RESOURCE_DIRECTORY` (`arcward://generators`, `arcward://guide/navigation`, `arcward://world/{ringKey}/profile`, `arcward://world/{ringKey}/activity`) and `MCP_PROMPT_DIRECTORY` (`explore-ringworld`, `survey-oneill-cylinder`, `compare-world-biomes`, `join-live-expedition`) rendered in a dedicated WCAG 2.2 AA section (`[data-section="mcp-resources-prompts"]`) inside the existing `<dialog>`.
2. **Live World-Aware `tools/mcp-explorer` CLI Snippets & 1-Click MCP Client Config JSON (`model.ts`, `boot.ts`):**
   - Expanded `buildMcpExplorerCliSnippets()` from `3` to `5` world-aware commands by adding `resources --read arcward://world/<ring>/profile` and habitat-aware `prompts --get` (`survey-oneill-cylinder --ring <ring> --bands <n>` on closed O'Neill cylinders vs `explore-ringworld --ring <ring> --goal overlook` on open rings).
   - Added `"type": "streamable-http"` to `buildMcpServerConfigJson()` (`mcpServers.arcward`) and labelled the 1-click copy CTA **Copy MCP Client JSON** (`data-action="copy-config"`) with `aria-live="polite"` feedback.
3. **Hygiene & Tests (`mcp-connect.test.ts`, `mcp-connect.browser.test.ts`):**
   - Zero `innerHTML`, WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `#5106`-clean CSS, capture-phase `Escape`, full idempotent `stop()`.
   - Pinned all 15 Remote MCP tools, 13 WebMCP tools, 4 resources, 4 prompts, 5 live CLI snippets (open ring + O'Neill Option B cylinder), and Chromium WCAG AA contrast on resource/prompt cards.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`)**
- `pnpm exec biome check apps/web/src/mcp-connect/`: **PASS (`4` files, `0` issues)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `pnpm exec vitest run --root apps/web --project node src/mcp-connect/mcp-connect.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (`4/4` files, `19/19` tests, `1.74 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`1,679` modules, `1.31 s`)**
