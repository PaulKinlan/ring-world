# 2026-12-09 — Remote MCP v7: 17th Tool `plan_scenic_circuit`, 5th Prompt `plan_multi_agent_expedition` & 18-Generator Parity

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-v7-scenic-circuit`
**Owned scope:** `apps/collector/src/mcp/{scenic-circuit,scenic-circuit.test,types,tools,resources-prompts,mcp.test,mcp-v4.test,compare-brief.test,resources-prompts.test}.ts`, `docs/log/2026-12-09-feat-mcp-v7-scenic-circuit.md`

## What Was Done

1. **Added 17th MCP Tool `plan_scenic_circuit` (`apps/collector/src/mcp/scenic-circuit.ts`, wired in `types.ts` & `tools.ts`):**
   - Read-only & idempotent pure-CPU multi-waypoint expedition circuit planner accepting `{ ringKey?, generatorId?, stops? (3..6, default 4), mode? ('fly'|'soar'|'walk', default 'fly'), loop? (default true), ends? ('open'|'rim'|'caps'), bands? (1..12) }`.
   - Deterministically computes wrap-safe waypoints (`index`, `label`, `feature`, `pos`, `sM`, `wM`, `groundM`, `targetAltM`, `legDistanceM`, `stripKind`), `totalDistanceM`, `estimatedDurationS`, and canonical `shareUrl`.
   - Normalizes both even (`6`) and odd (`3`) O'Neill Option B bands identically to `3L+3W`, guaranteeing every waypoint sits on a solid Land Strip (`stripKind: 'land'`, `optionBSafe: true`) and clamps altitude safely `<= 0.85 * R`.
2. **Added 5th MCP Prompt `plan_multi_agent_expedition` (`apps/collector/src/mcp/resources-prompts.ts`):**
   - Coordinates a human + AI explorer party (`ringKey?`, `partySize? 1..8`, `goal?`) to inspect `list_world_activity` & `arcward://world/{ringKey}/expedition-brief`, call `plan_scenic_circuit`, survey landmarks safely on Option B land strips, and publish structured findings to `/w/<ring>`.
3. **18-Generator Parity & Full Protocol Tests (`scenic-circuit.test.ts` + existing count updates):**
   - Verified `list_world_generators` exposes all `18+` built-in `@arcward/worldgen` generators (including newly merged `salt-flats-v1` & `cloud-forest-v1` `#3010`), deterministic open-ring & Option B banded (`bands: 6` & `bands: 3`, `fly` & `walk`) circuits, `-32602` input validation, and `plan_multi_agent_expedition` prompt rendering.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS (21 files, 0 issues)**
- `pnpm --filter @arcward/collector exec tsc --noEmit`: **PASS (0 errors)**
- `@arcward/collector` MCP Vitest (`scenic-circuit`, `compare-brief`, `mcp`, `mcp-v4`, `resources-prompts`, `world-activity`): **PASS (6/6 files, 29/29 tests)**
