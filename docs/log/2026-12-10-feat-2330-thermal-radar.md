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

## Checks & Budgets (Off-GPU Pre-Queue)

- `pnpm exec biome check --write --vcs-enabled=false apps/web/src/flags/thermal-radar.ts apps/web/src/thermal-radar/`: `Checked 5 files in 11ms. No fixes applied.`
- `pnpm --filter @arcward/web run typecheck`: `tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`) PASS.
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/thermal-radar/thermal-radar.test.ts`: `5 passed (5)` (`683ms`, 10 repeats).
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: `2 passed (2)` files / `7 passed (7)` tests (`1.06s`).
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks passed.
- `pnpm --filter @arcward/web run test:node`: `250 passed (250)` files / `1449 passed (1449)` tests (`3.98s`).
- `pnpm --filter @arcward/web run build`: Vite build succeeded (`1.32s`).
- Browser / full `pnpm check`: queued for `[gpu-lock]` FIFO after merging latest `origin/main` and refreshing `flags:doc`.
