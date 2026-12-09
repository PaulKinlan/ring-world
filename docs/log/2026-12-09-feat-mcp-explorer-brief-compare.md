# 2026-12-09 — MCP Explorer CLI v6 (`brief` & `compare-live`) + Remote MCP v6 / WebMCP v5 Parity Docs

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-explorer-brief-compare`
**Owned scope:** `tools/mcp-explorer/src/{v6,v6.test,cli}.ts`, `tools/mcp-explorer/README.md`, `docs/ops/mcp.md`, `docs/log/2026-12-09-feat-mcp-explorer-brief-compare.md`

## What Was Done

1. **Added `tools/mcp-explorer/src/v6.ts`** (zero third-party dependencies, native Node 22+):
   - `fetchExpeditionBrief()` / `formatExpeditionBrief()` (`brief --url <endpoint> --ring <name> [--json]`): reads Remote MCP v6's 3rd resource template `arcward://world/{ringKey}/expedition-brief` (`resources/read`), printing the 1-page LLM-ready Markdown field briefing (or structured JSON envelope with `--json`).
   - `fetchLiveGeneratorComparison()` / `formatLiveGeneratorComparison()` (`compare-live --url <endpoint> [--generators a,b,c] [--ring <name>] [--ends rim|caps] [--bands <n>] [--json]`): invokes Remote MCP v6's 16th tool `compare_world_generators` in ONE round-trip, formatting a terminal comparison table of relief, elevation range, land/water fractions, Option B ground-safe `safePos`, and canonical launch URLs.
   - `parseGeneratorsCsv()` validates `1..6` comma-separated generator IDs.
2. **Wired into `tools/mcp-explorer/src/cli.ts`**:
   - Added `'brief' | 'compare-live'` commands, `--generators <csv>`, `CLI_USAGE` help, and `executeCli()` dispatch.
3. **Added Unit Tests (`tools/mcp-explorer/src/v6.test.ts`) & Synced Docs (`tools/mcp-explorer/README.md`, `docs/ops/mcp.md`)**:
   - 4 new zero-network `node:test` suites (`27/27` total across `tools/mcp-explorer/src/*.test.ts`).
   - Updated `docs/ops/mcp.md` parity tables to **Remote Headless MCP v6 (`16` tools, `2` static + `3` URI templates = `5` resources, `4` prompts)** and **In-Browser WebMCP v5 (`15` tools)**.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check tools/mcp-explorer/`: **PASS (13 files, 0 issues)**
- `pnpm exec tsc --noEmit --strict` (`--types node --typeRoots node_modules/@types`, `tools/mcp-explorer/src/*.ts`): **PASS (0 errors)**
- `node --test tools/mcp-explorer/src/{client,expedition,v4,resources-prompts,activity,v6}.test.ts`: **PASS (10 suites, 27/27 tests, 291 ms, zero network)**
