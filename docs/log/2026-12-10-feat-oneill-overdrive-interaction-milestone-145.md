# 2026-12-10 — Milestone `#145`: Bundled O'Neill Cylinder, Boost Overdrive & Interaction v2 Hardening (`apps/web/src/{oneill-cylinder,boost-overdrive,interaction-v2}/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-oneill-overdrive-interaction-milestone-145`
- **Scope:** `apps/web/src/oneill-cylinder/{model,boot,boot.test}.ts`, `apps/web/src/boost-overdrive/{boot,boot.test}.ts` (brand-new test suite), `apps/web/src/interaction-v2/{boot,boot.test}.ts` + this log.

## Real Bugs Fixed & Hardening
### 1. `apps/web/src/oneill-cylinder/**`
- Fixed explicit Option A bug in `resolveOneillHudBandPairs` (`bands: 1` + `generator: 'oneill-banded-v1'` now returns `0` instead of `3`), normalized trimmed lowercase generator IDs, and rejected array specs.
- Fixed Float64 overflow at `ts0 = 1e305` / `s = 1e308` in both `buildOneillHudReadout` and `buildAxisVistaWarpPose` via exported `wrapOneillHudAbsS` (`TILE_BASE_M`).
- Fixed `formatDistanceKmOrM(999.6)` -> `'1.00 km'` and `9999.6` -> `'10.0 km'` rounding boundaries, and blocked protocol-relative `//`/`/\` and control-char paths in `buildOneillPresetUrl`.
- Added `.unref?.()` + `visibilitychange` pause/resume on the inspector refresh timer, `.catch` isolation on `app.started`, prototype-safe `applySelection` validation, 5 Clean View CSS selectors + `body.aw-clean`/`.aw-clean` JS parity, and mobile `100dvw`/`100dvh`/`36px` CSS before `forced-colors` (zero `!important`).

### 2. `apps/web/src/boost-overdrive/**`
- Added brand-new `apps/web/src/boost-overdrive/boot.test.ts` closing a real test gap.
- Guarded nullish/array `opts` and non-finite `overrideDtS`, and isolated `readCurrentView`, `obs.event`, `subscribeCraftTelemetry`, `readLatestCraftTelemetry`, `onRingChange`, DOM/media listeners, and `stop()` teardown in `try/catch`.

### 3. `apps/web/src/interaction-v2/**`
- Removed `#5106`-violating `!important` declarations from `@media (prefers-reduced-motion: reduce)` and added complete 5-selector Clean View CSS rules for `.aw-iv2-reticle` and `.aw-iv2-pill`, plus `@media (max-width: 680px)` (`36px` touch targets) before `forced-colors` (zero `!important`).
- Upgraded stylesheet lifecycle from single-owner removal to `WeakMap<Document, number>` ref-counting.
- Added IME `keyCode === 229`, full `composedPath()` walk in `try/catch`, `body.aw-clean`/`.aw-clean` checks in `isCleanView`, `try/catch` isolation in `hasOpenModal` and runtime hooks (`obs.event`, `sim.send`, pointer lock, synthetic `KeyW`), and nullish/array `opts`/`app.flags` guards.

## Verification
- `pnpm exec biome check apps/web/src/oneill-cylinder/ apps/web/src/boost-overdrive/ apps/web/src/interaction-v2/`: **9 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root apps/web --project node src/oneill-cylinder/ src/boost-overdrive/ src/interaction-v2/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 18/18 PASS (`2.65 s`)**
- Real Chromium (`--project chromium-isolated src/oneill-cylinder/boot.browser.test.ts src/interaction-v2/boot.browser.test.ts`): **2/2 files, 2/2 PASS (`51 ms` + `9 ms`, `1.50 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.18 s`)**
