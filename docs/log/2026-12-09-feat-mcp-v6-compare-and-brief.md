# 2026-12-09 — Remote MCP v6: 16th Tool `compare_world_generators` & 3rd Resource Template `arcward://world/{ringKey}/expedition-brief`

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-mcp-v6-compare-and-brief`
**Owned scope:** `apps/collector/src/mcp/{compare-brief,compare-brief.test,types,tools,resources-prompts,mcp.test,mcp-v4.test,resources-prompts.test}.ts`, `docs/log/2026-12-09-feat-mcp-v6-compare-and-brief.md`

## What Was Done

1. **Added `apps/collector/src/mcp/compare-brief.ts`:**
   - **16th MCP Tool (`compare_world_generators`):** read-only pure-CPU biome comparator accepting optional `generators?: string[]` (`1..6` IDs validated against live `listWorldGenerators()`, defaulting to a curated 4-biome showcase), `ringKey`, `ends?: 'rim' | 'caps'`, and `bands?: 1..12`. Samples a deterministic 64-point terrain grid per generator and returns elevation range (`minH`, `maxH`, `meanH`, `reliefM`), `landFraction`/`waterFraction`, an Option B ground-safe starting coordinate (`safePos`, `stripStatus !== 'window'`, `optionBSafe: true`), and a canonical `launchUrl` in ONE compact structured JSON response.
   - **3rd MCP 2025-03-26 Resource Template (`arcward://world/{ringKey}/expedition-brief`, `text/markdown`):** synthesizes a 1-page LLM-ready Markdown field briefing for any world combining habitat class (`Ringworld` / `Island Three` / `Rama`), astrophysics, active generator summary, Option B Land Strip coordinates (normalizing both even `bands: 6` and odd `bands: 3` identically to `3` Land + `3` Window strips), recent D1 activity totals (graceful absent-D1 fallback), and copy-ready `observe_surroundings` / `plan_route` JSON snippets.
2. **Wired into `types.ts`, `tools.ts`, and `resources-prompts.ts`:**
   - Preserved 100% backwards compatibility across all 15 existing tools, 2 static resources, 2 existing URI templates, and 4 prompts.
3. **Added Tests (`compare-brief.test.ts`) & updated exact count assertions (`mcp.test.ts`, `mcp-v4.test.ts`, `resources-prompts.test.ts`):**
   - Verified 16 tools + 3 resource templates, side-by-side comparison across 5 generators (including `mesa-buttes-v1` & `basalt-columns-v1`), invalid input `-32602` rejections, Option B even (`6`) & odd (`3`) band normalization, Ringworld / Island Three / Rama classification, and Markdown `expedition-brief` generation for both absent-D1 open rings and live-SQLite banded cylinders.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS (19 files, 0 issues)**
- `pnpm --filter @arcward/collector exec tsc --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/collector exec vitest run src/mcp/compare-brief.test.ts src/mcp/mcp.test.ts src/mcp/mcp-v4.test.ts src/mcp/resources-prompts.test.ts src/mcp/world-activity.test.ts`: **PASS (5/5 files, 24/24 tests, 2.10 s)**
