# 2026-12-10 — `feat-2330-thermal-radar` (`?flags=thermal-radar`)

- **Tool / Model:** `[antigravity gemini-3.1-pro]` (`@render-terrain`)
- **Task:** `docs/tasks/feat-ringworld-exploration-pack.md` item 4 (`Refs #2330`)
- **Branch:** `antigravity/feat-2330-thermal-radar`

## What Was Built

Implemented the lazy-loaded **`?flags=thermal-radar`** 2D polar/chord sweep radar HUD of nearby Builder Spires, Waterfall Mist, and Rim-Cascade uplifts, with zero bare-`/` boot or GPU cost:

1. [`apps/web/src/thermal-radar/model.ts`](../../apps/web/src/thermal-radar/model.ts):
   - Pure deterministic sweep snapshot evaluator (`computeThermalRadarSnapshot`) built over `@arcward/sim` (`collectThermalColumns`, `evaluateThermalField`, `wrapThermalDeltaS`, `isThermalPosInOneillWindow`) and `@arcward/detmath` (`clamp`, `datan2`, `dcos`, `dhypot`, `dsin`, `floorMod`).
   - Seam-safe shortest arc deltas (`ts0 = 1e308` and `s = 0` wrap), `-0 -> +0` normalization, malformed/`NaN`/non-positive geometry rejection, heading-up rotation (`yaw = view.look[0]`, matching `waypoints` bearing convention `0° = +s`, `90° = +u`), source filtering (`all | spire | cascade | waterfall`), and range cycling (`1.5 / 3 / 6 km`).
   - Physical honesty for vacuum rings (`airDensity <= 0`) and O'Neill Option B glass skylight bays (`isThermalPosInOneillWindow`).
2. [`apps/web/src/thermal-radar/ui.ts`](../../apps/web/src/thermal-radar/ui.ts):
   - `#5106`-compliant DOM + `createElementNS('http://www.w3.org/2000/svg', ...)` 2D polar sweep SVG (concentric range rings, crosshairs, sweep line, rotating `+S` spinward compass bezel marker, distinct shape+color markers `▲ Spire`, `◆ Cascade`, `● Mist`, nearest highlight ring, and viewer chevron).
   - Zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`, zero `!important`, zero `.aw-ui[hidden]`, all 5 Clean View `.aw-clean` CSS selectors, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `@media (max-width: 600px)`, `role="status"` `aria-live="polite"`, and `WeakMap`-refcounted `<style id="aw-thermal-radar-style">`.
3. [`apps/web/src/thermal-radar/boot.ts`](../../apps/web/src/thermal-radar/boot.ts):
   - Runtime controller (`attachThermalRadar`) sharing `sharedMainRingContext(spec)`, caching thermal columns within `min(spireRefreshDistM, rangeM * 0.25)`, subscribing to `app.sim?.on('view' | 'artificialRepairs')` and `app.onRingChange`, pausing `requestAnimationFrame` on `document.visibilitychange` hidden, and providing idempotent `stop()`.
   - Collision-free `#5106` hotkey **`Alt+Shift+.`** (`Period`; verified `0` collisions across `apps/web/src/` and `packages/ui/src/` — `Shift+T` is owned by `packages/ui/src/mount.ts`, `Alt+Shift+T` by `flight-trials`, `Shift+R` by `craft-ghost`, `Alt+Shift+R` by `crash-replay`), plus scoped `Escape` collapse when focus is inside the widget, IME `229`, Shadow DOM `composedPath()`, editable target, Clean View, and open-modal guards.
4. [`apps/web/src/flags/thermal-radar.ts`](../../apps/web/src/flags/thermal-radar.ts):
   - Lazy `FeatureFlag` using dynamic `import('../thermal-radar/boot.ts')` (`0` heavy workspace imports on bare `/`) with `stopped` guard before and after `import` resolution and `obs.error` capture.
5. [`apps/web/src/thermal-radar/thermal-radar.test.ts`](../../apps/web/src/thermal-radar/thermal-radar.test.ts):
   - 5 Node tests (`--repeats 10`) covering heading-up rotation, `s = 0` & `ts0 = 1e308` seam wrap, Rim-Cascade emission, vacuum/Option B skylight bays, malformed/`NaN`/`-0` rejection, `#5106` CSS/SVG/refcount checks, `Alt+Shift+.` guard matrix + scoped `Escape`, `visibilitychange` rAF pause/resume, `onRingChange`, idempotent `stop()`, lazy flag cancel-while-loading, and `@arcward/perfkit` `measureBudget` (`normalisedMs < 20 ms` across 10 sweeps/round).
6. [`README.md`](../../README.md):
   - Updated generated flags documentation table via `pnpm --filter @arcward/web run flags:doc`.

## Checks & Budgets

- `pnpm exec biome check --write --vcs-enabled=false apps/web/src/flags/thermal-radar.ts apps/web/src/thermal-radar/`: `0` fixes across all `5` files (`918` total files in `@arcward/web:lint`, `0` fixes).
- `pnpm --filter @arcward/web run typecheck`: `tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`) PASS.
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/thermal-radar/thermal-radar.test.ts`: `5 passed (5)` (`83ms`, 10 repeats, incl. `c50b3eeb6` `Escape` IME `229`/Clean View/modal/modifier guard).
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: `2 passed (2)` files / `7 passed (7)` tests (`243 flags, 31 on by default`).
- Merged latest `origin/main` (`d3fb9b0ec`), refreshed `README.md` (`flags:doc`), and ran uncached full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on **`d2978fb4a`** (exact final code + `README.md`):
  - **`pnpm check passed on d2978fb4a in 49 s`**
  - `repo checks`: `17/17` passed in `2.8 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `8.6 s` (`biome` `918` files, `@arcward/web` `tsc --noEmit`, `vite build` `2254` modules, `@arcward/web:test:node` **`254 passed (254)` files / `1468 passed (1468)` tests** in `7.22 s`)
  - `browser tests (@arcward/web)`: passed in `36.2 s` (`chromium-isolated` **`91 passed (91)` files / `240 passed (240)` tests** in `21.27 s`; `chromium` `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests** in `13.17 s`, pre-existing `skeleton-shared.browser.test.ts` copy-fallback skip)
- `0` `#8544` IP hits (`IP_CLEAN=0`), `0` banned `Math.*`/`Date`/`**` calls.
