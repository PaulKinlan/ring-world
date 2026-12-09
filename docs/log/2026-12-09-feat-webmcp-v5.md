# 2026-12-09 — WebMCP v5 (`?flags=webmcp`): 14th & 15th In-Browser Agent Tools (`arcward_compare_generators` & `arcward_get_expedition_brief`)

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-webmcp-v5`
**Owned scope:** `apps/web/src/webmcp/{boot,compare-brief,types,tools,webmcp.test,webmcp.browser.test}.ts`, `docs/log/2026-12-09-feat-webmcp-v5.md`

## What Was Done

1. **Added `apps/web/src/webmcp/compare-brief.ts`** (pure helper module, zero DOM/WebGPU deps, cold-boot-diet safe):
   - **14th Tool — `arcward_compare_generators`** (read-only & idempotent): compares up to `6` live `@arcward/worldgen` generators (`listWorldGenerators()`) side-by-side in one call, returning deterministic 8×8 terrain stats (`minH`, `maxH`, `meanH`, `reliefM`, `landFraction`/`waterFraction`), Option B ground-safe `safePos` (`stripStatus !== 'window'`, `optionBSafe: true`), and canonical shareable `launchUrl`.
   - **15th Tool — `arcward_get_expedition_brief`** (read-only & idempotent): synthesizes a concise structured JSON + 1-page Markdown field briefing (`briefMarkdown`) of the live active world combining habitat class (`Ringworld` / `Island Three` / `Rama`), active generator summary, live coordinates, normalized even/odd Option B Land Strip status & coordinates (`bands: 6` & `bands: 3` -> `3L+3W`), and suggested next WebMCP exploration calls.
2. **Wired into `apps/web/src/webmcp/types.ts`, `tools.ts`, and `boot.ts`:**
   - Registered `arcward_compare_generators` and `arcward_get_expedition_brief` (`13 -> 15` tools on `navigator.modelContext`) behind existing observe rate-limiting and human Pause / Take Over sovereignty.
   - Added `#5106`-clean top-center HUD overlap guard in `boot.ts` (`body:has(.aw-oneill-pill:not([hidden])) .aw-webmcp-pill, body:has(.aw-first-light:not([hidden])) .aw-webmcp-pill { top: 108px; }`) matching `#2898`/`#2938`/`#2997`, pinned in `webmcp.browser.test.ts` (`60px -> 108px -> 60px`).
3. **Updated Tests (`webmcp.test.ts` & `webmcp.browser.test.ts`):**
   - Synced tool registration & unregistration assertions (`13 -> 15`) and added full coverage for both v5 tools (including odd `bands: 3` Option B normalization, multi-biome comparison, error rejections, and Markdown field briefing).

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check apps/web/src/webmcp/`: **PASS (11 files, 0 issues)**
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec tsc -p tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts`: **PASS (1/1 file, 7/7 tests)**
- `pnpm --filter @arcward/web exec vite build`: **PASS (1,744 modules, 1.32 s)**
