# 2026-12-10 — Bundled Cockpit HUDs Hardening (`apps/web/src/{rim-scanner,boost-router,spin-horizon}/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-cockpit-huds-hardening`
- **Scope:** `apps/web/src/rim-scanner/{profiler,ui,boot,scanner.test}.ts`, `apps/web/src/boost-router/{model,ui,boot,model.test}.ts`, `apps/web/src/spin-horizon/{telemetry,ui,boot,telemetry.test}.ts` + this log.

## Real Bugs Fixed & Hardening
### 1. `apps/web/src/rim-scanner/**`
- Fixed prototype-key preset lookup (`Object.hasOwn(PRESETS, presetId)`), non-bigint `liveSpec.seed` crash (`TypeError`), and `ts0 = 1e305` / `s = 1e308` Float64 overflow via exported `wrapRimScannerAbsS` (`TILE_BASE_M`).
- Isolated throwing `heightAt`, rejected nullish/array inputs, and capped `localStorage` prefs at `MAX_RIM_SCANNER_PREFS_BYTES = 4096`.
- Added `visibilitychange` rAF pause/resume, `body.aw-clean`/`.aw-clean` Clean View parity, full `composedPath()` walk, Escape IME/editable guards, `WeakMap` ref-counted stylesheet lifecycle, and mobile `100dvw`/`100dvh`/`36px` CSS before `forced-colors` (zero `!important`).

### 2. `apps/web/src/boost-router/**`
- Fixed prototype-key profile/pip/channel access (`Object.hasOwn(BOOST_PROFILES, profileId)`, own-property `sanitizePips`, validated `adjustPip` channel/delta), guarded nullish/array inputs & craft telemetry, and capped `localStorage` prefs at `MAX_BOOST_ROUTER_PREFS_BYTES = 4096`.
- Added `visibilitychange` rAF pause/resume, `body.aw-clean`/`.aw-clean` Clean View parity, full `composedPath()` walk, Escape IME/editable guards, `WeakMap` ref-counted stylesheet lifecycle, `forced-color-adjust: none` on `.aw-br-pip-seg[data-on='true']`, and mobile `100dvw`/`100dvh`/`36px` CSS before `forced-colors` (zero `!important`).

### 3. `apps/web/src/spin-horizon/**`
- Fixed negative stall-margin display bug (`+-45%` -> `-45%`) and `999.6 Pa -> 1.0 kPa` rounding boundary in `ui.ts`.
- Fixed prototype-key preset lookup (`Object.hasOwn(PRESETS, presetId)`), `velS = 1e200` `velS * velS` Float64 overflow via `dhypot` and pre-divided centrifuge ratio, nullish/array input & craft guards, and `MAX_SPIN_HORIZON_PREFS_BYTES = 4096` prefs cap.
- Added `visibilitychange` rAF pause/resume, `body.aw-clean`/`.aw-clean` Clean View parity, full `composedPath()` walk, Escape IME/editable guards, `WeakMap` ref-counted stylesheet lifecycle, and mobile `100dvw`/`100dvh`/`36px` CSS before `forced-colors` (zero `!important`).

## Verification
- `pnpm exec biome check apps/web/src/rim-scanner/ apps/web/src/boost-router/ apps/web/src/spin-horizon/`: **12 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root apps/web --project node src/rim-scanner/ src/boost-router/ src/spin-horizon/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 24/24 PASS (`844 ms`; `sampleRimProfile(48) = 0.01672 ms/call` vs `0.150 ms`, `evaluateBoostRouter = 0.00036 ms/call` vs `0.050 ms`, `sampleSpinHorizon = 0.00046 ms/call` vs `0.050 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,185` modules, `1.24 s`)**
