# 2026-12-09 — MCP Explorer CLI v7 (`circuit` & `party`) + Remote MCP v7 / WebMCP v6 Docs

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-explorer-cli-v7`
**Owned scope:** `tools/mcp-explorer/src/{v7,v7.test,cli}.ts`, `tools/mcp-explorer/README.md`, `docs/ops/mcp.md`, `docs/log/2026-12-09-feat-mcp-explorer-cli-v7.md`

## What Was Done

1. **Added `tools/mcp-explorer/src/v7.ts`** (zero third-party dependencies, native Node 22+):
   - `fetchScenicCircuit()` / `formatScenicCircuit()` (`circuit --url <endpoint> [--ring <name>] [--generator <id>] [--stops 3..6] [--mode fly|soar|walk] [--loop|--no-loop] [--ends open|rim|caps] [--bands <n>] [--json]`): invokes Remote MCP v7's 17th tool `plan_scenic_circuit` (`#3085`) and renders a multi-stop waypoint table (coordinates, ground/target altitude, leg km, Option B strip badge, share URL) or raw JSON.
   - `fetchPartyExpedition()` / `formatPartyExpedition()` (`party --url <endpoint> [--ring <name>] [--party-size 1..8] [--goal <text>] [--json]`): fetches `list_world_activity` + Remote MCP v7's 5th prompt `plan_multi_agent_expedition` (`prompts/get`) in 1 command to bootstrap a shared human + AI expedition, plus a ready-to-run `circuit` follow-up command.
2. **Wired `circuit` & `party` into `tools/mcp-explorer/src/cli.ts`**:
   - Added `'circuit' | 'party'` subcommands, `--stops 3..6`, `--mode fly|soar|walk` (for `circuit`), `--loop` / `--no-loop`, `--ends open|rim|caps`, `--party-size 1..8`, `CLI_USAGE` help, and `executeCli()` dispatch.
3. **Added Unit Tests (`tools/mcp-explorer/src/v7.test.ts`) & Synced Docs (`tools/mcp-explorer/README.md`, `docs/ops/mcp.md`)**:
   - 4 zero-network `node:test` suites (`31/31` total across `tools/mcp-explorer/src/*.test.ts`).
   - Updated `docs/ops/mcp.md` parity tables to **Remote Headless MCP v7 (`17` tools, `5` resources/templates, `5` prompts, `18+` generators)** and **In-Browser WebMCP v6 (`16` tools)** (note: `docs/design/22-agent-mcp-and-multiplayer.md` does not exist in the repo; `docs/ops/mcp.md` is the live parity guide).

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check tools/mcp-explorer/`: **PASS (15 files, 0 issues)**
- `pnpm exec tsc --noEmit --strict` (`--types node --typeRoots node_modules/@types`, `tools/mcp-explorer/src/*.ts`): **PASS (0 errors)**
- `node --test tools/mcp-explorer/src/{client,expedition,v4,resources-prompts,activity,v6,v7}.test.ts`: **PASS (12 suites, 31/31 tests, zero network)**
