# Implementation Log — `?flags=star-compass` Heading Rose (`#2330`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-2330-star-compass`
- **Issue:** `Refs #2330` (`docs/tasks/feat-ringworld-exploration-pack.md`)

## What Was Built

1. **`apps/web/src/star-compass/model.ts` (deterministic `@arcward/detmath` + `@arcward/light` ring compass math):**
   - Evaluates Spinward (`+s`, `000°`), Starboard Rim (`+u`, `090°`), Anti-Spinward (`-s`, `180°`), and Port Rim (`-u`, `270°`) bearings, 8-wind ring cardinals, relative compass angles, overhead Arch alignment & lateral tilt (`archTiltDeg`), Rimwall clearance (`rimClearanceM`), and tangential spin speed (`spinSpeedKms`).
   - Queries `@arcward/light` (`lightAtInto`, `dayFractionAt`) for live solar bearing, elevation, and visibility state across `'squares'`, `'orbital'`, and `'artificial'` light schemes.
   - Uses `@arcward/detmath` (`clamp`, `datan2`, `dcos`, `dhypot`, `dsin`, `dsqrt`, `floorMod`) exclusively (`0` banned `Math.*`, `0` `Date`, `0` `performance.now`, `0` `**`), normalizes `-0 -> +0`, handles degenerate/non-finite inputs, and wraps extreme Float64 `ts0 = 1e308` cleanly modulo `circumferenceM` via `safeModCircumferenceM`.
2. **`apps/web/src/star-compass/ui.ts` (`#5106` accessible SVG rose HUD):**
   - Safe `createElement` + `createElementNS` SVG heading-up rose (`0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, separate `.aw-star-compass` root without mixing `.aw-ui`).
   - Full `html.aw-clean` / `body.aw-clean` / `.aw-clean` / `.aw-ui.aw-clean` / `body:has(.aw-ui.aw-clean)` Clean View hiding, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `role="status"` `aria-live="polite"`, and WeakMap-refcounted `<style id="aw-star-compass-style">` teardown.
3. **`apps/web/src/star-compass/boot.ts` & `apps/web/src/flags/star-compass.ts`:**
   - Lazy `import('../star-compass/boot.ts')` behind `?flags=star-compass` (`0` bare-`/` bytes/DOM/GPU cost, auto-discovered by `ui-flag-hub`, `README.md` updated via `flags:doc`).
   - `#5106`-guarded `Alt+Shift+C` toggle (`shouldIgnoreStarCompassHotkey`: rejects plain `KeyC`, `Shift+C`, extra modifiers, repeats, `defaultPrevented`, IME `229`, editable `composedPath()`/`target`/`activeElement`, Clean View, and open modals), widget-focused `Escape` collapse, `visibilityState` rAF pause/resume, `onRingChange`, and idempotent `stop()` cleanup.
4. **`apps/web/src/star-compass/star-compass.test.ts`:**
   - Covers `+s`/`+u`/`-s`/`-u`/Arch alignment, `ts0 = 1e308` & `s = 0` seam wrap, `-0`/degenerate `NaN` guards, `#5106` CSS & refcounted `<style>` lifecycle, `Alt+Shift+C` guard matrix, `Escape` / visibility / `stop()` cleanup, and lazy `FeatureFlag` immediate-stop safety.

## Verification

- **Off-GPU checks:**
  - `biome check --vcs-enabled=false apps/web/src/star-compass/*.ts apps/web/src/flags/star-compass.ts`: `5/5` pass, `0` fixes
  - `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `-p tsconfig.node.json`: pass
  - `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/star-compass/star-compass.test.ts`: `1/1` file, `5/5` tests x10 repeats pass (`19 ms` test execution)
  - `pnpm --filter @arcward/web test:node`: `249/249` files, `1443/1443` tests pass
  - `node tools/check/src/cli.ts`: `17/17` repo checks pass
  - `pnpm --filter @arcward/web build`: `2240` modules built cleanly (`2.56 s`)
- **`pnpm check` (latest `origin/main` `3bd61b6f6`, refreshed `README.md` `241 flags, 31 on by default` via `flags:doc`):**
  - Uncached prior run on `46c5f1cb6`: `pnpm check passed on 46c5f1cb6 in 43 s` (`@arcward/web:test:node` `251/251` `1454/1454`, `@arcward/web:test:browser` `91/91` `239/239` + `22 passed | 1 skipped (23)` `71 passed | 2 skipped (73)`).
  - Final `3bd61b6f6` merge + `flags:doc`: `@arcward/web:test:browser` `91/91` `240/240` + `22 passed | 1 skipped (23)` `72 passed | 2 skipped (74)` (`27.3 s`); `@arcward/web:test:node` `252/252` `1460/1460` verified cleanly after `flags:doc` update (final `pnpm check` run recorded on PR).
