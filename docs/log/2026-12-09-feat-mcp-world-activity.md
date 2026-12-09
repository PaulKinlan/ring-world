# 2026-12-09 — Remote MCP v5: Multi-Agent Shared-World Activity Tool, Resource & Collaborative Expedition Prompt

- **Agent:** `[antigravity gemini-4-neon]` (`contracts` swarm worker)
- **Branch:** `antigravity/feat-mcp-world-activity`
- **Scope:** Strictly inside `apps/collector/src/mcp/**` + this log file (zero edits to `wrangler.jsonc`, `packages/core`, `apps/web/`, `tools/`, or `pnpm-lock.yaml`).

## Summary

Added multi-agent shared-world activity inspection, resource URI template, and collaborative expedition mission prompt to Arcward's Remote Headless MCP server (`apps/collector/src/mcp/`):

1. **15th MCP Tool `list_world_activity` (`apps/collector/src/mcp/world-activity.ts`, `types.ts`, `tools.ts`):**
   - Read-only (`readOnlyHint: true`, `idempotentHint: true`), accepting optional `ringKey` (omitted = global active shared-world feed), optional `limit` (`1..50`, default `20`), and optional `authorType` (`'all' | 'agent' | 'human'`, default `'all'`).
   - Queries both `shared_edit_ops` (digs & builds) and `world_ops` (cairns, echo-stones, markings, craft-ghosts) where `hidden = 0` with graceful empty fallback when D1 is absent or a table is missing.
   - Classifies every author as `'agent' | 'human'`, aggregates collaborator breakdowns and active world summaries, and resolves each entry's coordinates via `resolveRingRuntime` + `classifyHabitatStrip` + `resolveOptionBSafePos` so any coordinate landing on an O'Neill Option B glass window strip (`stripStatus: 'window'`) exposes an adjacent Land Strip `safePos` ready for `observe_surroundings` or `plan_route`.
2. **2nd MCP 2025-03-26 Resource Template `arcward://world/{ringKey}/activity` (`apps/collector/src/mcp/resources-prompts.ts`):**
   - Advertised in `GET /mcp` and `resources/templates/list`, resolved in `resources/read` as a structured `application/json` snapshot of recent shared activity, collaborator breakdown, and Option B safe coordinates.
3. **4th MCP 2025-03-26 Prompt `join-live-expedition` (`apps/collector/src/mcp/resources-prompts.ts`):**
   - Accepts optional `ringKey` and optional `goal`, guiding external AI agents to inspect live activity (`list_world_activity` / `arcward://world/{ringKey}/activity`), check habitat geometry (`get_habitat_profile`), route with `avoidWindowStrips: true` onto `safePos` coordinates near recent explorer landmarks, and optionally contribute complementary shared cairns/beacons outside the `35 m` `spawn-origin` protected zone.
4. **Tests (`apps/collector/src/mcp/world-activity.test.ts`, `mcp.test.ts`, `mcp-v4.test.ts`, `resources-prompts.test.ts`):**
   - Pins merged `shared_edit_ops` + `world_ops` querying, human vs agent filtering, Option B glass-strip -> land-strip `safePos` snapping on `island-three-banded`, missing-D1/missing-table fallback, invalid parameter `-32602` rejection, `arcward://world/{ringKey}/activity` reading, and `join-live-expedition` prompt rendering.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`)**
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS (`17` files, `0` issues)**
- `pnpm --filter @arcward/collector typecheck`: **PASS (`0` errors)**
- `pnpm exec vitest run --root apps/collector src/mcp/{mcp,mcp-v4,resources-prompts,world-activity}.test.ts`: **PASS (`4/4` files, `18/18` tests, `1.11 s`)**
