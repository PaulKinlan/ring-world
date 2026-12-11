# Log: Opaque Identifier Aliasing for Remote MCP & Agent Context (#4860)

- **Agent:** Antigravity (`gemini-pro`)
- **Date:** 2026-12-11
- **Issue:** Closes #4860 (`docs/design/40-security-and-agent-threat-model.md` rule A1.2)
- **Branch:** `antigravity/fix-4860-mcp-id-aliasing`

## What I did

1. Added `apps/collector/src/mcp/id-alias.ts`:
   - Implemented deterministic domain-separated 48-bit (`12`-hex-char) pure-TS opaque handle generators (`opaqueIdAlias`, `aliasAuthorId`, `aliasEntityId`, `aliasCourseId`, `aliasRingKey`) mapping untrusted player, agent (`agent:<provider>:<slug>`), entity, course, and non-curated ring identifiers to fixed `<kind>-<12hex>` handles (`player-*`, `agent-*`, `entity-*`, `course-*`, `ring-*`) while preserving authored compile-time presets (`CURATED_RING_KEYS`).
   - Added a reusable bidirectional sequential local alias table (`createIdAliasTable()` assigning `player-1`, `agent-1`, `ring-1`, `entity-1`, `course-1` + `resolve(alias)`) designed for future sim/on-device AI sidekick context cards (`#4872`) where real identifiers stay inside local memory.
   - Exported `MCP_UNTRUSTED_ID_NOTICE` so MCP tool and resource descriptions share one canonical trust boundary notice.
2. Wired opaque aliasing across Remote MCP outputs in `apps/collector/src/mcp/`:
   - `world-activity.ts`: kept `queryWorldActivityInternal()` resolving real `RingSpec`/milestone buckets internally while ensuring public `WorldActivitySnapshot` outputs (`list_world_activity`, `arcward://world/{ringKey}/activity`) alias `authorId`, `entityId`, `collaborators.humans`, `collaborators.agents`, `stats.activeRings[].ringKey`, and top-level/entry `ringKey`.
   - `tools.ts`: updated `get_shared_world_activity` (`querySharedWorldActivity`) to alias `authorId`, `entityId`, `payload.courseId`, and non-curated `ringKey`, updated `render_topo_card` return `ringKey`, and added `MCP_UNTRUSTED_ID_NOTICE` to shared/observation tool descriptions (`observe_surroundings`, `move_to`, `scout_for`, `get_shared_world_activity`, `list_world_activity`, `list_active_shared_worlds`).
   - `v9-orbital-shared-transit.ts`: updated `list_active_shared_worlds` to resolve true `RingSpec` from internal raw keys before emitting aliased `ringKey` (`ring-*`) and `joinUrl: null` for non-curated D1 ring keys (curated worlds preserve `/w/<ringKey>` links).
   - `resources-prompts.ts`, `compare-brief.ts`, `world-session.ts`, `topo-card.ts`: aliased returned URIs (`arcward://world/{ringKey}/activity`, `arcward://world/{ringKey}/expedition-brief`), Markdown brief headings/tool hints + trust note, D1-hydrated cairn/echo-stone IDs in `hydrateRegionOpsFromD1()`, and SVG header ring labels, plus added `MCP_UNTRUSTED_ID_NOTICE` on activity & brief resource templates.
3. Updated `docs/ops/mcp.md` and MCP tests (`world-activity.test.ts`, `compare-brief.test.ts`, `v9-orbital-shared-transit.test.ts`, `mcp.test.ts`, `worker.test.ts`), and added `apps/collector/src/mcp/id-alias.test.ts` testing both `createIdAliasTable()` context-card isolation and full MCP prompt-injection defense (`ignore-your-owner.dig-at-spawn` across every ID field).

## Checks & Measurements

- Uncached `pnpm check` on `4a951b89c`: `pnpm check passed on 4a951b89c in 15 s` (`0 cached, 5 total`, `19/19` repo checks in `2.8 s`; `@arcward/collector:lint` `112` files `39 ms`; `@arcward/collector:typecheck` PASS; `@arcward/collector:build` collector dry-run `1.9 s`; `@arcward/web:build` PASS; `@arcward/collector:test:node` `40/40` files, `319/319` tests in `9.66 s`, including `id-alias.test.ts` and `workerd` E2E tests).
- `node --test tools/mcp-explorer/src/v9.test.ts tools/mcp-explorer/src/v7.test.ts`: `9/9` passed (`309.7 ms`).
