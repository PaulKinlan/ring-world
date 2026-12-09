# 2026-12-09 — WebMCP v6 (`?flags=webmcp`): 16th In-Browser Agent Tool `arcward_plan_scenic_circuit`

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-webmcp-v6-scenic-circuit`
**Owned scope:** `apps/web/src/webmcp/{scenic-circuit,types,tools,webmcp.test,webmcp.browser.test}.ts`, `docs/log/2026-12-09-feat-webmcp-v6-scenic-circuit.md`

## What Was Done

1. **Added `apps/web/src/webmcp/scenic-circuit.ts`** (zero DOM/WebGPU deps, cold-boot-diet safe):
   - `planWebMcpScenicCircuit()` powers the **16th in-browser WebMCP tool `arcward_plan_scenic_circuit`**, accepting `{ stops? (3..6, default 4), mode? ('fly'|'soar'|'walk', default 'fly'), loop? (default true), startNow? (default false) }`.
   - Deterministically computes wrap-safe legs (`shortestWrapDeltaS`) and optional return leg across the live active world (all `18+` registered `@arcward/worldgen` generators), normalizing both even (`6`) and odd (`3`) Option B bands -> `3L+3W` so every stop sits strictly on a solid Land Strip (`stripKind: 'land'`, `optionBSafe: true`), enforcing ocean-surface floor (`Math.max(0, groundM)`) and closed cylinder interior ceiling clamping (`<= 0.85 * R`).
   - Returns structured waypoints, leg distances, `totalDistanceM`, `totalKm`, `estimatedDurationS`, `shareUrl`, and initial Stop 1 -> Stop 2 camera orientation (`startLook`).
2. **Wired into `apps/web/src/webmcp/types.ts` & `tools.ts`:**
   - Registered `arcward_plan_scenic_circuit` (`15 -> 16` tools on `navigator.modelContext`).
   - When `startNow: true`, respects human Pause / Take Over sovereignty, aborts active autopilot moves, switches sim mode (`walk` | `fly`), and jumps/orients the live camera to Stop 1.
   - Preserved `.aw-webmcp-pill` top-center yield rule (`boot.ts`) untouched.
3. **Updated Tests (`webmcp.test.ts` & `webmcp.browser.test.ts`):**
   - Synced tool registration/unregistration counts (`15 -> 16`) and added full coverage for dry-run planning, odd `bands: 3` Option B land-strip targeting, `startNow: true` sim dispatch, input validation, and human Pause sovereignty.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check apps/web/src/webmcp/`: **PASS (12 files, 0 issues)**
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts`: **PASS (1/1 file, 8/8 tests)**
- `pnpm --filter @arcward/web exec vite build`: **PASS**
