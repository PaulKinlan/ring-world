# 2026-12-09 — Fix #1682: `apps/web/src/survival/boot.ts` `lightAtInto` `absS` metres unit fix, `clear-overflow` loop bound, respawn hazard reset, and non-finite guards

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1682
- **Branch:** `antigravity/fix-1682-web-survival-boot-guards`

## What changed

1. **`lightAtInto()` unit mismatch (`apps/web/src/survival/boot.ts`):**
   - Replaced double-divided `sNorm = floorMod(pos.ts0 * TILE_BASE_M + pos.s, spec.circumferenceM) / spec.circumferenceM` with `absS(pos)` (metres) when calling `lightAtInto(spec, absS(pos), pos.u, nowTimeS, lightScratch)`, fixing ring-wide survival daylight/night temperature evaluation.
2. **Bounded `'clear-overflow'` loop (`apps/web/src/survival/boot.ts`):**
   - Checked `dropPackSlot(...)` return value and capped loop steps (`4096`) so a failed or zero-weight drop can never hang the main thread.
3. **Complete `'respawn'` hazard cleanup (`apps/web/src/survival/boot.ts`):**
   - Cleared `dehydrated`, `hungry`, `chilled`, `hypoxia`, `overheated`, and `fallImpact` alongside `incapacitated` on `'respawn'` before recomputing `survival.alert`.
4. **Non-finite `pos`, `circumferenceM`, `groundH`, and `intervalMs` guards (`apps/web/src/survival/boot.ts`):**
   - Guarded `isFinitePos(pos)` and `Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0` in `sampleNow()`, sanitized `groundH`, and sanitized non-finite/out-of-range `intervalMs` (preserving `intervalMs === 0` for tests).
5. **Chromium regression tests (`apps/web/src/flags/survival.browser.test.ts`):**
   - Verified distinct daylight vs shadow-night longitude `ambientTempC`, safe fallback on non-finite `intervalMs`, non-poisoning on non-finite `pos`, and complete hazard clearing + `'nominal'` alert on `'respawn'`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json`: PASS.
- `./node_modules/.bin/biome check apps/web/src/survival apps/web/src/flags/survival.browser.test.ts`: PASS (`3` files, `0` issues).
- `./node_modules/.bin/vite build apps/web`: PASS (`1.23 s`).
- Node Vitest `apps/web/src/flags/survival.test.ts`: PASS (`1/1` file, `3/3` tests, `350 ms`).
- Chromium Vitest `apps/web/src/flags/survival.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `1.92 s`).
