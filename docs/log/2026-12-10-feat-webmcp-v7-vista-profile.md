# Log: WebMCP v7 — In-Browser Landmark Vista Finder & Terrain Profile Digest (`16 -> 18` Tools)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-webmcp-v7-vista-profile`
- **Scope:** Strictly `apps/web/src/webmcp/**` + this log file (zero edits to `apps/web/src/flags/webmcp.ts`, `apps/collector/`, `apps/web/src/live-presence/`, `packages/core`, or `pnpm-lock.yaml`; zero new HUD pills; cold-boot-diet safe).

## What changed

1. **`apps/web/src/webmcp/vista-profile.ts`** (new):
   - Pure-CPU deterministic heightfield sweeper (`findWebMcpLandmarkVista`) across the live loaded ring's `@arcward/worldgen` generator (all `20+` built-in generators, future-proof via `listWorldGenerators()`).
   - Supports features `'peak' | 'shoreline' | 'valley' | 'ridge' | 'option-b-seam'`, `count: 1..5` (default `3`), and optional `jumpToRank: 1..count`.
   - Normalizes O'Neill Option B even (`6`) and odd (`3`) bands identically to `3L + 3W` alternating strips (`normalizedBandPairs = 3`) so every recommended viewpoint perches safely inside a solid Land Strip with altitude clamped `<= 0.85 * R` and end-cap clearance respected.
   - `buildWebMcpTerrainProfile` computes a compact 12-slice geographic cross-section digest (active generator, habitat class, elevation min/max/mean/relief, ocean %, highest sampled land peak, Option B strip geometry, share URL, and curated live render flags).
2. **`apps/web/src/webmcp/types.ts`**:
   - Added `WebMcpLandmarkVistaFeature`, `WebMcpLandmarkVistaPoint`, `WebMcpLandmarkVistaResponse`, `WebMcpTerrainProfileSlice`, `WebMcpTerrainProfileResponse`, and extended `WebMcpToolOutcomeMap` (`16 -> 18` tools).
3. **`apps/web/src/webmcp/tools.ts`**:
   - Registered 17th tool `arcward_find_landmark_vista` (strict input validation, `guardObserveRate` for read-only calls, and `abortActiveMove()` + `sim.send('setMode', 'fly')` + `sim.send('teleport', ...)` when `jumpToRank` is set, respecting Human Pause / Take Over sovereignty via `runTool`).
   - Registered 18th tool `arcward_get_terrain_profile` (`readOnlyHint: true, idempotentHint: true`).
4. **`apps/web/src/webmcp/webmcp.test.ts` & `apps/web/src/webmcp/webmcp.browser.test.ts`**:
   - Updated tool count assertions (`16 -> 18`), kept generator assertions future-proof (`>= 20`), pinned `await page.viewport(1440, 900)` in Chromium, and added unit + real Chromium integration tests covering `arcward_find_landmark_vista` (all 5 features, odd `3` & even `6` Option B normalization, `<= 0.85 * R` ceiling, `jumpToRank` teleport, Pause sovereignty block, invalid argument rejection) and `arcward_get_terrain_profile`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (17/17 repo checks, including `pr-quality-guards`)**
- `pnpm exec biome check apps/web/src/webmcp/`: **PASS (13 files, 0 issues)**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **PASS (3/3 files, 17/17 tests, `1.08 s`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/webmcp/webmcp.browser.test.ts`: **PASS (1/1 file, 1/1 test at `1440×900`, `54 ms`)**
- `pnpm --filter @arcward/web exec vite build`: **PASS (1,880 modules, `1.17 s`)**
