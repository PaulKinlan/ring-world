# Implementation Log — `?flags=flythrough-tours` Sightseeing Loops (`#2330`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-2330-flythrough-tours`
- **Issue:** `Refs #2330` (`docs/tasks/feat-ringworld-exploration-pack.md`)

## What Was Built

1. **`apps/web/src/flythrough-tours/model.ts` (curated world tour loops & seam math):**
   - Defined 4 deterministic sightseeing loops (`great-arch-dawn`, `small-canyon-sweep`, `bishop-orbital-horizon`, `oneill-banded-glide`) plus `recommendTourIdForSpec` matching any `RingSpec`.
   - Resolves waypoints via `@arcward/core` (`fromAbsS`, `normalisePos`, `deltaPosS`) and `@arcward/detmath` (`clamp`, `datan2`, `dcos`, `dhypot`, `dsin`, `floorMod`, `smoothstep`), `0` banned `Math.*`/`Date`/`performance.now`/`**`, pre-reducing `ts0` modulo circumference tiles before `normalisePos` so `ts0 = 1e308` and `s = 0` seam wrap stay continuous and `-0 -> +0` normalized.
2. **`apps/web/src/flythrough-tours/ui.ts` (`#5106` accessible tour controller & SVG loop):**
   - Pure DOM + `createElementNS` SVG waypoint track (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, separate `.aw-flythrough-tours` root without `.aw-ui`), route selector (`Great`, `Small`, `Bishop`, `O’Neill`), `Play`/`Pause`, `Skip`, speed (`0.5x`, `1x`, `2x`), `role="status"` `aria-live="polite"`, all `5` Clean View selectors, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and WeakMap refcounted `<style id="aw-flythrough-tours-style">`.
3. **`apps/web/src/flythrough-tours/boot.ts` & `apps/web/src/flags/flythrough-tours.ts`:**
   - Lazy `import('../flythrough-tours/boot.ts')` behind `?flags=flythrough-tours` (`0` bare-`/` cost, `obs.error` capture).
   - Collision-free `Shift+Z` toggle (`shouldIgnoreFlythroughHotkey`, never colliding with `KeyZ` `transit`, `Alt+Shift+Z` `ring-atlas`, or `Ctrl/Meta+Z`), scoped `Escape`, instant manual-control yield (`KeyW`/`A`/`S`/`D`/arrows/`Space` + external `pointerdown`), `prefers-reduced-motion` stop-stepping, `/w/` shared-world read-only lock, `visibilitychange` pause, `onRingChange`, and idempotent `stop()`.
4. **`apps/web/src/flythrough-tours/flythrough-tours.test.ts`:**
   - Covers all 4 routes, loop wrap, `s = 0` & `ts0 = 1e308` seam math, `-0`/degenerate guards, Rule-9 `measureBudget`, `#5106` CSS/refcount, `Shift+Z` guard matrix, manual takeover, `/w/` lock, reduced-motion, `stop()` teardown, and lazy flag safety.

## Verification

- **Off-GPU checks:**
  - `biome check --vcs-enabled=false apps/web/src/flythrough-tours/*.ts apps/web/src/flags/flythrough-tours.ts`: `5/5` pass, `0` fixes
  - `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `-p tsconfig.node.json`: pass
  - `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/flythrough-tours/flythrough-tours.test.ts`: `1/1` file, `5/5` tests x10 repeats pass (`[flythrough-tours] stepTourState=0.00024–0.00110 ms/call` vs `0.100 ms` real budget / `1.000 ms` 10x limit)
  - `src/skeleton/bundle-diet.test.ts` & `src/skeleton/flags-doc.test.ts`: `2/2` files, `7/7` tests pass
  - `pnpm --filter @arcward/web test:node`: `252/252` files, `1460/1460` tests pass
  - `node tools/check/src/cli.ts`: `17/17` repo checks pass
  - `pnpm --filter @arcward/web build`: built cleanly (`1.32 s`)
- **`pnpm check` (on `5ef9c1d11`, merged `origin/main` `d3fb9b0ec` + refreshed `README.md` `243 flags, 31 on by default`):**
  - `pnpm check passed on 5ef9c1d11 in 53 s` (`repo checks` `17/17` in `2.6 s`; `4/4` affected tasks in `9.1 s`: `@arcward/web:lint` `918` files `0` fixes, `tsc --noEmit`, `@arcward/web:build` `2.33 s`, `@arcward/web:test:node` `254/254` files `1468/1468` tests; `@arcward/web:test:browser` `chromium-isolated` `91/91` files `240/240` tests + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` files `72 passed | 2 skipped (74)` tests in `39.6 s`).
