# MCP Explorer CLI v10 — Option B `3L+3W` Normalization, `24+`/`26` Catalog & M3–M6 Activity Parity

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-mcp-explorer-v10-optionb-activity`
- **Scope:** `tools/mcp-explorer/**` and this log file only (`0` edits to `packages/core`, `apps/collector/`, `apps/web/`, or `pnpm-lock.yaml`; preserves 100% of existing 17 CLI commands & JSON schemas).

## What Changed

1. **Shared O'Neill Option B `3L+3W` Normalization (`tools/mcp-explorer/src/option-b.ts`, `activity.ts`, `expedition.ts`, `v4.ts`, `v7.ts`, `v9.ts`):**
   - Added zero-dependency `resolveCliOptionBBands`, `resolveCliOptionBPairCount`, and `formatCliOptionBStripLabel` aligning 1:1 with Remote MCP v10 (`#3637`), WebMCP v9 (`#3601`), and MCP Connect v7 (`#3579`).
   - Normalizes even `bands: 6`, odd `bands: 3`, and defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` (omitted `bands`) -> `6` strips (`3L+3W`, `3` pairs), while preserving explicit `bands: 1` (Option A continuous cylinders) and open rings (`ends: 'rim'`).
   - Wired across `activity` (`join` auto-enables `avoidWindowStrips` on defaulted `oneill-banded-v1` / odd `3` while keeping explicit `bands: 1` off), `compare-generators` presets, `habitat-profile`, `preview-generator`, `circuit`, and `launch`.
2. **`24+`/`26` Generator Catalog Display (`tools/mcp-explorer/src/expedition.ts`):**
   - Extended `GeneratorSummaryRow` additively with `supportsCaps` and `defaultBands` (parsing Remote MCP v10 fields directly with graceful fallback for older servers).
   - Updated `formatGeneratorComparison` to show live generator count (`Arcward World Generators (N)`) and `defB` (`defaultBands`) column.
3. **M3–M6 Activity Breakdown & Habitat Formatting (`tools/mcp-explorer/src/activity.ts`):**
   - Extended `WorldActivityReport` additively with `habitat` (`ends`, `bands`, `generator`, `isCylinder`, `optionBPairCount`, `stripLabel`, or `null` when global) and `stats.milestoneBreakdown` (`m3World`, `m4Multiplayer`, `m5Survival`, `m6Orbital`, `other`).
   - Updated `formatWorldActivity` and `formatCollaborativeJoin` to render crisp `Habitat:` and `Milestones: M3=... · M4=... · M5=... · M6=...` summaries when present.
4. **Tests (`tools/mcp-explorer/src/option-b.test.ts`):**
   - Added unit tests covering Option B normalization (`oneill-banded-v1` omitted `bands`, even `6`, odd `3`, explicit `1`, open ring), Remote MCP v10 `activity` JSON & text formatting (`habitat` + `milestoneBreakdown`), `join` `avoidWindowStrips` parity, and `26`-generator `compare-generators` `supportsCaps`/`defaultBands` parity.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check tools/mcp-explorer/`: **21 files, 0 issues**
- `tsc --noEmit --strict --types node` across `tools/mcp-explorer/src/{option-b,option-b.test,activity,expedition,v4,v7,v9,cli}.ts`: **0 errors**
- `node --test tools/mcp-explorer/src/*.test.ts`: **17 suites, 44/44 PASS (`638 ms`)**
