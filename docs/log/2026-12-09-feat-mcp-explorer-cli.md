# 2026-12-09 — Standalone Remote MCP Explorer Client CLI & Quick-Start Guide

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
**Branch:** `antigravity/feat-mcp-explorer-cli`

## What I did
Built a zero-dependency standalone Remote MCP explorer client, runnable CLI, unit tests, and developer/operator guide (`tools/mcp-explorer/**` + `docs/ops/mcp.md`), with zero edits to `apps/collector/`, `packages/core`, `package.json`, or `pnpm-lock.yaml`:

1. **`tools/mcp-explorer/src/client.ts`:**
   - Typed Streamable HTTP JSON-RPC 2.0 `ArcwardMcpClient` over native `fetch` (`discover`, `initialize` + `notifications/initialized`, `ping`, `listTools`, `callTool`) enforcing `agent:<provider>:<slug>` identity, `X-Arcward-Agent-Id` + optional `Authorization: Bearer` headers, `AbortController` timeouts (`408`), and structured `McpClientError` mapping.
   - `exploreLoop()`: runs a complete headless expedition (`initialize` -> `tools/list` -> `list_world_generators` -> `observe_surroundings` -> `list_nearby_landmarks` -> `plan_route` -> multi-step chained `move_to` -> optional `render_topo_card` SVG capture).
2. **`tools/mcp-explorer/src/cli.ts`:**
   - Directly runnable on Node 22+ (`node tools/mcp-explorer/src/cli.ts --url ... --preset island-three-banded --steps 5 [--world-mode shared|private] [--save-svg ...] [--json]`).
   - Exports `parseCliArgs()` and `formatExpeditionReport()` with `import.meta.url` entrypoint guard.
3. **`tools/mcp-explorer/src/client.test.ts`:**
   - Zero-dependency `node:test` suite verifying identity/URL validation, JSON-RPC 2.0 headers & error handling, request timeouts, full `exploreLoop()` expedition flow, and CLI argument/report formatting.
4. **`docs/ops/mcp.md`:**
   - Quick-start guide covering 1-command CLI usage, copy-paste `mcpServers` JSON for Claude Desktop / Cursor / Antigravity, all 12 Remote MCP tools + WebMCP v2 (`?flags=webmcp`), `/r/` vs `/w/` permissions, `agent:<provider>:<slug>` identity, `128 ops/hr` + `35 m` spawn-zone guardrails, and 1-action moderator rollback endpoints.

## Verification
- `node --test tools/mcp-explorer/src/client.test.ts`: **5/5 tests PASS** (`210 ms`)
- `node tools/mcp-explorer/src/cli.ts --help`: **PASS**
- `pnpm exec biome check tools/mcp-explorer/`: **PASS** (3 files, 0 issues)
- `pnpm exec tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --types node --skipLibCheck --allowImportingTsExtensions tools/mcp-explorer/src/client.ts tools/mcp-explorer/src/cli.ts tools/mcp-explorer/src/client.test.ts`: **PASS** (0 errors)
- `node tools/check/src/cli.ts`: **PASS** (all 15 checks)
