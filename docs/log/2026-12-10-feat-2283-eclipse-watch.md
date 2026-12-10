# 2026-12-10 — `feat-2283-eclipse-watch` (`?flags=eclipse-watch`)

- **Tool / Model:** Antigravity (`render-sky`, `hydrogen-l-tf-high`)
- **Issue:** Closes `#2283` (`?flags=eclipse-watch` Shadow-Plate eclipse & solar-day predictor HUD + SVG ring-orbit mini-diagram)
- **Branch:** `antigravity/feat-2283-eclipse-watch`

## What Changed

1. **`apps/web/src/eclipse-watch/model.ts`:**
   - Deterministic predictor built on `@arcward/light` (`lightAtInto`, `dayLengthS`, `dayFractionAt`, `duskDurationS`, `nextSpectacle`, `spectacleLabel`) and `@arcward/detmath` (`clamp`, `dcos`, `dsin`, `0` banned `Math.*`/`Date.now`/`performance.now`/`**`).
   - Overflow-safe `wrapEclipseAbsS` (`ts0 = 1e308` / `-0 -> 0` safe), `formatCountdownS` (`T-mm:ss` / `T-hh:mm:ss`), and `evaluateEclipseWatch` returning phase (`DAYLIGHT`, `PRE-PENUMBRA`, `PENUMBRA`, `TOTALITY`, `DAWN-EMERGENCE`, `ARCHLIGHT`, `NIGHTFALL`), arch illumination %, solar noon countdown, `Dawn`/`Dusk`/`Eclipse` countdowns, and orbital shadow-plate geometry markers (`occultsStar`).
2. **`apps/web/src/eclipse-watch/ui.ts`:**
   - `#5106`-compliant floating card (`.aw-eclipse-watch` at `top: 64px; right: 16px`, mobile bottom sheet), `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, Clean View rules, `prefers-reduced-motion`, `forced-colors: active` with explicit `:hover`/`[aria-expanded]`/`:focus-visible` `Highlight`, `role="status"` `aria-live="polite"` status line, safe `createElementNS` SVG ring-orbit mini-diagram, and refcounted `<style>` removal.
3. **`apps/web/src/eclipse-watch/boot.ts` & `apps/web/src/flags/eclipse-watch.ts`:**
   - Lazy-loaded `?flags=eclipse-watch` flag (`0` bytes on bare `/`, `0` edits to `packages/core` / `registry.ts` / `pnpm-lock.yaml`).
   - Collision-free `Shift+E` hotkey (`shiftKey && !altKey && !ctrlKey && !metaKey`, so `Alt+Shift+E` flags are ignored) with IME `229`, modal, Clean View, and editable-target guards (`../keyboard-guards.ts`), `visibilitychange` rAF pause, and idempotent `stop()`.
4. **`apps/web/src/eclipse-watch/eclipse-watch.test.ts` & `README.md`:**
   - Node unit tests covering `squares`, `orbital`, and `artificial` light schemes, `ts0 = 1e308` / `NaN` guards, `measureBudget` (`< 0.50 ms` 10x CI cap), SVG `createElementNS` diagram construction, `Shift+E` hotkey & Clean View / modal guards, and `stop()` teardown. Regenerated `README.md` (`flags:doc`).

## Verification

- **Off-GPU Checks:**
  - `#8544` IP scan (`apps/web/src/eclipse-watch`, `apps/web/src/flags/eclipse-watch.ts`, `docs/log/2026-12-10-feat-2283-eclipse-watch.md`): `0` hits.
  - `biome check`: `0` issues (`5/5` `.ts` files).
  - `tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`): `0` errors.
  - `vitest run --project node --repeats 25 src/eclipse-watch/eclipse-watch.test.ts`: `1/1` file, `3/3` tests x25 PASS (`475 ms`).
  - `flags-doc.test.ts` (`4/4`) & `bundle-diet.test.ts` (`3/3`): PASS (`7/7` in `1.37 s`).
  - `node tools/check/src/cli.ts`: `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build`: `2213` modules transformed, built in `1.33 s`.
- **Full `pnpm check` (`#4566`, merged `origin/main` `49ea8c031`, `README.md` `flags:doc` refreshed):**
  - Uncached full run on `b7b1404f7`: **`pnpm check passed on b7b1404f7 in 44 s`** (`repo checks` `17/17` in `2.9 s`; `@arcward/web` `lint` `892` files, `typecheck`, `vite build`, `test:node` **`248/248` files `1436/1436` tests PASS**; `@arcward/web:test:browser` `chromium-isolated` **`90/90` files `238/238` tests PASS** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files `71 passed | 2 skipped (73)` tests PASS** [`skeleton-shared` skipped when `!crossOriginIsolated`]).
  - Cached re-run on final log commit executed right after this update.
