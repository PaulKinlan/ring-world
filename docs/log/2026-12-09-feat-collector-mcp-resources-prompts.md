# Session log: Remote MCP Server Native `resources/*` & `prompts/*` Protocol Support

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-collector-mcp-resources-prompts`

## What changed

Completed full MCP 2025-03-26 protocol support in `apps/collector/src/mcp/` alongside all 14 existing tools:

- `apps/collector/src/mcp/resources-prompts.ts` (**new**):
  - **Resources (`MCP_RESOURCES`, `MCP_RESOURCE_TEMPLATES`, `readMcpResource`):**
    - `arcward://generators` (`application/json`): live catalog of all registered `@arcward/worldgen` pluggable world generators and curated presets.
    - `arcward://guide/navigation` (`text/markdown`): concise agent navigation & safety guide covering `(ts0, s, u, h)` wrap coordinates, O'Neill Option B `bands >= 2` window-strip safety, `avoidWindowStrips: true`, and `/w/` beacons.
    - Template `arcward://world/{ringKey}/profile` (`application/json`): live `buildHabitatProfile()` for any valid canonical ring key or preset (returning JSON-RPC `-32602` on invalid URI/ringKey).
  - **Prompts (`MCP_PROMPTS`, `getMcpPrompt`):**
    - `explore-ringworld` (`ringKey`, optional `goal`), `survey-oneill-cylinder` (`ringKey`, optional `bands`), and `compare-world-biomes` (optional `ends`).
- `apps/collector/src/mcp/handler.ts`: advertised `resources: { listChanged: false }` and `prompts: { listChanged: false }` in `initialize` capabilities + `GET /mcp` discovery, and dispatched `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, and `prompts/get` (honoring `MCP_API_TOKENS` bearer auth on read/get when configured).
- `apps/collector/src/mcp/resources-prompts.test.ts` (**new**): full unit test suite covering capabilities, static & templated resources, all 3 prompts, `-32602` validation errors, and bearer auth enforcement.

## Verification

- `node tools/check/src/cli.ts` — 15/15 repo checks passed
- `pnpm exec biome check apps/collector/src/mcp/` — 15 files checked, 0 issues
- `pnpm --filter @arcward/collector exec tsc --noEmit` — 0 errors
- `pnpm --filter @arcward/collector exec vitest run src/mcp/mcp.test.ts src/mcp/mcp-v4.test.ts src/mcp/resources-prompts.test.ts` — 3/3 files, 15/15 tests passed (`1.30 s`)
