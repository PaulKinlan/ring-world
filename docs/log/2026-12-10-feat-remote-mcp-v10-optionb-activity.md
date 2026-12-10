# Remote MCP Server v10 — Defaulted Option B `3L+3W`, `24+` Catalog Parity & M3–M6 Activity Breakdown

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-remote-mcp-v10-optionb-activity`
- **Scope:** `apps/collector/src/mcp/**` and this log file only (`0` edits to `packages/core`, `apps/web/`, or `apps/collector/src/routes/admin-*`).

## What Changed

1. **Defaulted O'Neill Option B `3L+3W` Normalization (`habitat.ts`, `compare-brief.ts`, `profile.ts`, `v9-orbital-shared-transit.ts`):**
   - Added pure `resolveHabitatBands(spec)` and `resolveOptionBPairCount(spec)` in `apps/collector/src/mcp/habitat.ts`.
   - When `ends === 'caps'` and `generator === 'oneill-banded-v1'` with `bands` omitted, Remote MCP now consistently resolves `bands: 6` and `windowPairCount: 3` (`3L+3W`), matching `ring-spec.ts`, WebMCP v9, and MCP Connect v7, while preserving explicit `bands: 1` (Option A continuous cylinders), explicit odd `bands: 3` -> `3L+3W`, even `bands: 6` -> `3L+3W`, and open rings (`ends: 'rim'`).
   - Delegated `normalizeOptionBBandPairs` (`compare-brief.ts`), `classifyHabitatStrip`, `describeHabitatGeometry`, `buildHabitatProfile`, and `v9-orbital-shared-transit.ts` to the shared helpers.
2. **Generator Catalog & Description Parity (`catalog.ts`, `resources-prompts.ts`, `tools.ts`):**
   - Added additive `supportsCaps` and `defaultBands` fields to `WorldGeneratorCatalogEntry` in `apps/collector/src/mcp/catalog.ts` (parity with WebMCP v9).
   - Updated stale `"20+"` / `"22+"` generator counts in MCP tool and resource template descriptions to `"24+"` (currently 26 registered in `@arcward/worldgen`).
   - Preserved 100% of existing 20 MCP tool names, 7 resources/templates (`2` static + `5` templates), and `5` prompts.
3. **Additive M3–M6 Shared-World Activity Breakdown & Habitat Summary (`world-activity.ts`):**
   - Added pure `classifyWorldActivityMilestone(source, kind, action, entityId)` and `summarizeActivityHabitat(spec)` in `apps/collector/src/mcp/world-activity.ts`.
   - Extended `WorldActivitySnapshot` additively with `stats.milestoneBreakdown` (`m3World`, `m4Multiplayer`, `m5Survival`, `m6Orbital`, `other`) and `habitat` summary (`ends`, `bands`, `generator`, `isCylinder`, `optionBPairCount`, `stripLabel`, or `null` when `scope === 'global'`).
4. **Tests (`world-activity.test.ts`):**
   - Added unit tests pinning defaulted `oneill-banded-v1`, odd `bands: 3`, explicit `bands: 1`, and open rings; `>= 24` catalog `supportsCaps`/`defaultBands`; `milestoneBreakdown` & ring `habitat` summary; and exact 20 tools / 5 templates preservation with zero stale `"20+"`/`"22+"` text.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/collector/src/mcp/`: **25 files, 0 issues**
- `pnpm exec tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/collector exec vitest run src/mcp/` (all 8 unit test suites + `mcp-v3.test.ts` live `workerd` + D1 E2E): **9/9 files, 45/45 PASS** (`3.65 s` unit + `6.96 s` workerd D1 E2E)
