# 2026-12-09 — Standalone MCP Explorer CLI Native `resources` & `prompts` Commands + `docs/ops/mcp.md` Update

- **Agent:** `[antigravity gemini-4-neon]` (`contracts` swarm worker)
- **Branch:** `antigravity/feat-mcp-explorer-resources-prompts`
- **Scope:** Strictly inside `tools/mcp-explorer/**`, `docs/ops/mcp.md`, and this log file (zero edits to `apps/collector/`, `apps/web/`, `packages/transport/`, `packages/core`, or `pnpm-lock.yaml`; zero third-party deps, native Node 22+).

## Summary

Added native MCP 2025-03-26 `resources/*` and `prompts/*` client methods, CLI subcommands, tests, and operator docs pairing with `#2800` (Remote Headless MCP Server native resources & prompts) and `#2775` (`tools/mcp-explorer` v4):

1. **Typed Client Methods (`tools/mcp-explorer/src/client.ts`):**
   - Added `McpResourceDescriptor`, `McpResourceTemplateDescriptor`, `McpResourceContent`, `McpPromptArgument`, `McpPromptDescriptor`, `McpPromptMessage`, and `McpPromptResult` interfaces matching `apps/collector/src/mcp/resources-prompts.ts`.
   - Added `listResources()` (`resources/list`), `listResourceTemplates()` (`resources/templates/list`), `readResource(uri)` (`resources/read`), `listPrompts()` (`prompts/list`), and `getPrompt(name, args)` (`prompts/get`) onto `ArcwardMcpClient`.
2. **CLI Subcommands & Formatting (`tools/mcp-explorer/src/resources-prompts.ts`, `tools/mcp-explorer/src/cli.ts`):**
   - `resources --url <endpoint> [--read <uri>] [--json]`: lists static resources and URI templates, or reads any `arcward://` URI (`arcward://generators`, `arcward://guide/navigation`, `arcward://world/<ring>/profile`) in crisp text/JSON output.
   - `prompts --url <endpoint> [--get <name>] [--ring <name>] [--bands <n>] [--ends rim|caps] [--goal <text>] [--json]`: lists registered prompts or renders mission briefings (`explore-ringworld`, `survey-oneill-cylinder`, `compare-world-biomes`) without injecting spurious `ringKey` args into geometry-only prompts.
   - Preserves 100% compatibility with `explore`, `compare-generators`, `habitat-profile`, and `preview-generator`.
3. **Tests & Documentation (`tools/mcp-explorer/src/resources-prompts.test.ts`, `tools/mcp-explorer/README.md`, `docs/ops/mcp.md`):**
   - Added sandboxed `node --test` unit suite with in-process mock `fetchFn` pinning all 5 JSON-RPC methods, CLI arg parsing, text & JSON formatting, and JSON-RPC error propagation.
   - Updated `tools/mcp-explorer/README.md` and `docs/ops/mcp.md` with native MCP 2025-03-26 `resources/*` & `prompts/*` reference tables and 1-command CLI examples alongside all `14` Remote MCP v4 tools and `11` WebMCP v3 tools.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`)**
- `pnpm exec biome check tools/mcp-explorer/`: **PASS (`9` files, `0` issues)**
- `pnpm exec tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --types node --typeRoots node_modules/@types --skipLibCheck tools/mcp-explorer/src/{client,expedition,v4,resources-prompts,cli,resources-prompts.test}.ts`: **PASS (`0` errors)**
- `node --test tools/mcp-explorer/src/{client,expedition,v4,resources-prompts}.test.ts`: **PASS (`15/15`, `5` suites, `147 ms`)**
