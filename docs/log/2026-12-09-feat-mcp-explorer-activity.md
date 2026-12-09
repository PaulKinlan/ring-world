# 2026-12-09 — MCP Explorer CLI v5 (`activity` & `join` Collaborative Commands) + `docs/ops/mcp.md` Parity

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-explorer-activity`
**Owned scope:** `tools/mcp-explorer/**`, `docs/ops/mcp.md`, `docs/log/2026-12-09-feat-mcp-explorer-activity.md`

## What Was Done

1. **Added `tools/mcp-explorer/src/activity.ts`** (zero third-party dependencies, native Node 22+):
   - `fetchWorldActivity()` & `formatWorldActivity()` — invokes Remote Headless MCP v5 `list_world_activity` (`#2886`) globally or for a specific `--ring`, supporting `--author all|agent|human`, `--limit 1..50`, and `--json`, printing Human vs AI Agent breakdowns, collaborators, active shared worlds, and Option B ground-safe `safePos` coordinates (flagging glass-window-snapped coordinates as `[WINDOW->SAFE]`).
   - `runCollaborativeJoin()` & `formatCollaborativeJoin()` — orchestrates a live collaborative expedition plan: calls `list_world_activity` (auto-selecting the busiest active world when `--ring` is omitted), renders the native MCP `join-live-expedition` prompt (`prompts/get`), fetches `get_habitat_profile` (auto-enabling `avoidWindowStrips: true` on Option B banded cylinders), and runs `plan_route` targeting the newest community entry's Option B `safePos` (with graceful outward-bearing fallback on quiet worlds) plus an actionable follow-up `explore` command.
2. **Wired `activity` and `join` into `tools/mcp-explorer/src/cli.ts`**:
   - Added `'activity' | 'join'` subcommands, `--author <all|agent|human>` validation, `--limit <1..50>` validation, `CLI_USAGE` documentation, and `executeCli()` dispatch (preserving `explicitRing` so omitted `--ring` performs global shared-world discovery).
3. **Added comprehensive sandboxed unit tests in `tools/mcp-explorer/src/activity.test.ts`**:
   - 8 new unit tests (23/23 total across `tools/mcp-explorer/src/*.test.ts`) using an in-process mock `fetchFn` (zero external network calls).
4. **Updated documentation (`tools/mcp-explorer/README.md` & `docs/ops/mcp.md`)**:
   - Documented `activity` and `join` quick-start CLI commands.
   - Upgraded `docs/ops/mcp.md` parity tables to **Remote Headless MCP v5 (`15` tools, `2` static resources + `2` dynamic URI templates, `4` prompts)** and **In-Browser WebMCP v4 (`13` tools)**.

## Checks Run

- `node tools/check/src/cli.ts` — **PASS (16/16 checks)**
- `pnpm exec biome check tools/mcp-explorer/` — **PASS (11 files, 0 errors, 0 warnings)**
- `pnpm exec tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --types node --typeRoots node_modules/@types --skipLibCheck tools/mcp-explorer/src/*.ts` — **PASS (0 errors)**
- `node --test tools/mcp-explorer/src/client.test.ts tools/mcp-explorer/src/expedition.test.ts tools/mcp-explorer/src/v4.test.ts tools/mcp-explorer/src/resources-prompts.test.ts tools/mcp-explorer/src/activity.test.ts` — **PASS (23/23 tests, 0 failures, 236 ms)**
