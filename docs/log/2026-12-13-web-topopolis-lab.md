# Session log: web Topopolis Systems Lab (`?flags=topopolis-sim`)

- Date: 2026-12-13
- Branch: `antigravity/web-topopolis-lab`
- Base: `antigravity/sim-topopolis-runtime` (`2ae0d132`, stacked PR 3)

## What changed
Added the lazy, Clean-View-aware opt-in Topopolis Systems Lab UI under `apps/web/`:
- `apps/web/src/flags/topopolis-sim.ts`: registered `stage: 'opt-in'`, `hub: { label: 'Topopolis Systems Lab', milestone: 'm3-living-ring', ... }`, apply-only (`no configure`) lazy-loading `../topopolis-lab/boot.ts` via `mountLazyFlag`.
- `apps/web/src/topopolis-lab/renderers.ts`: pure 2D canvas renderers (`renderQuadRiverMap` unrolled N-segment counter-flowing 4 rivers, `renderDoubleShellSchematic` 88.66 km inner/outer shells + 4 stays + `R/3` baffle + maglev tracks, `renderTrophicSparklines` multi-series clades + century tool/tech drift).
- `apps/web/src/topopolis-lab/view.ts`: zero-`innerHTML` DOM builder (`createElement`/`textContent`), canonical HUD z-index ladder (`15` pill / `50` drawer), explicit `.aw-clean` Clean View CSS suppression on both pill and drawer, 4 tabs (`Rivers & Segments`, `Double-Shell & Thermal`, `Biosphere & Drift`, `Governor & Scenarios`), live fault/policy scenario presets, 4 control sliders, `+1/+10/+100 yr` time jumps, and 1-click `Switch to Topopolis`.
- `apps/web/src/topopolis-lab/boot.ts`: `Alt+Shift+T` shortcut with editable-target/modal/clean-view guards, synchronized `TopopolisBiosphereState` stepping & rolling history, `app.updateRing` + `arcward:world-lab-apply` fallback switch, and clean teardown.
- `apps/web/src/topopolis-lab/topopolis-lab.test.ts` + regenerated `README.md` via `pnpm --filter @arcward/web flags:doc`.

## Verification
- Targeted `@arcward/web` Node suites (`topopolis-lab.test.ts`, `flags-doc.test.ts`, `flag-hub/catalog.test.ts`, `flag-registry-single-source.test.ts`, `dev/flag-manifest.test.ts`, `initial-preload.test.ts`, `clean-view-coverage.test.ts`): `7` files (`30/30` tests) passed in `12.73 s`.
- `22/22` repo checks (including `bundle-budget`, `ip-hygiene`, `no-innerhtml`, `hud-z-ladder`, `flag-lifecycle`, `dead-code`, `max-loc`), affected `typecheck`/`lint`/`test:node`/`build`, `@arcward/worldgen` & `@arcward/sim` browser suites, `@arcward/collector` CSP browser test (`1/1` in `21.8 s`), and `pnpm check --browser=none` on amended commit head: passed.
- `@arcward/web` `chromium-isolated` browser suite: `128/130` files (`455/457` tests) passed; `src/skeleton/walk-mechanics.browser.test.ts` passed solo (`1/1` in `29.93 s`); `src/mobile/integration.browser.test.ts` passed tests `1-2` in full-file run (`80.11 s`) and passed test `3` (`a laptop is unchanged`) standalone (`32.09 s`), hitting the `20_000 ms` `firstFrame` timeout on the 4th consecutive SwiftShader WebGPU boot when all 3 tests run in one tab (zero errors, `?flags=topopolis-sim` inactive).
- `@arcward/web` copy-fallback browser smoke (`vitest.copy.config.ts`, `src/app.browser.test.ts`): `1` file (`9/9` tests) passed in `39.47 s`. Carries `needs-gpu-check` for full real-GPU `@arcward/web` browser suite once parent stack lands.
