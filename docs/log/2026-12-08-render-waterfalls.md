# render-waterfalls: waterfalls, rapids and the rim cascades (#325)

Tool and model: Antigravity (`[antigravity claude-fable-5.2-high]`).
Branch: `antigravity/render-waterfalls-325` (`PR #412`, draft). Task file: `docs/tasks/render-waterfalls.md`.

## Status

Staged cleanly inside `render-waterfalls` `owns`, keeping **PR #412** as **draft** while upstream `render-water` (`#323`, `PR #404`, `@render-post`) finishes and merges to `main` (`worldgen-water-network` is already on `main`).

## What I did

- **`packages/render/src/waterfalls/features.ts` + `features.test.ts`**: Mapped `worldgen-water-network` features (`FEATURE_KIND` mirror: `waterfall: 1`, `rapids: 2`, `rimCascade: 3`, `dryCascade: 4`) to waterfall instances via hydraulic discharge scaling (`waterfallWidthM`, `waterfallChuteRunM`, `networkFeaturesToWaterfalls`), added disjoint synthetic presets (`cascade-10m`, `cataract-300m`, `rim-cascade-5km`), and implemented the `@render-post` `#748` `RapidsTuning` contract (`DEFAULT_RAPIDS_TUNING`, `WATERFALL_RAPIDS_TUNING`, `WaterPassRapidsTarget`, `createRapidsBoostAt`).
- **`packages/render/src/waterfalls/ribbon.ts` + `ribbon.test.ts`**: Generated the canonical `10x28` instanced ribbon grid (`RIBBON_V_MIN = -0.14` upstream lip overlap through `1.0` plunge sink) and CPU/WGSL mirror (`evaluateRibbonProfile`, `evaluateRibbonSurface`).
- **`packages/render/src/waterfalls/cull.ts` + `cull.test.ts`**: Implemented allocation-free distance, frustum, and screen-size culling (`MIN_WATERFALL_SCREEN_PX = 1.25`, `MIN_RIM_CASCADE_SCREEN_PX = 0.75`, `MAX_RIM_CASCADE_DIST_M = 500_000`), back-to-front sorting, smooth distance fade, and `MAX_HERO_MIST_VOLUMES = 8` tier selection.
- **`packages/render/src/waterfalls/mist.ts` + `mist.test.ts`**: Added soft billboard quads (`puffs`: `12` rim cascade, `9` `>= 80 m`, `6` `< 80 m`) and outward-wound `'cw'` unit cube ray-march volumes (`cullMode: 'front'` back faces with `depthCompare: 'always'` + `depthReadOnly: true` depth clipping via `readSceneDistM`), periodic `sin^2(pi * phase)` puff density (`0` at cycle wrap), and hero ray-marched mist volume scheduling (`9-10` steps).
- **`packages/render/src/waterfalls/waterfalls.wgsl` + `pass.ts` + `pass.browser.test.ts` + `__golden__/waterfalls-128x72.json`**: Implemented `WaterfallsPass` (`flag = 'render-waterfalls'`, `WATERFALLS_PASS_ORDER = 305`) running after `AtmospherePass` (`300`) in one `GPURenderPassEncoder` (`depthReadOnly: true`, premultiplied HDR blend) across `vsRibbon/fsRibbon`, `vsVolume/fsVolume`, and `vsBillboard/fsBillboard`. Hoisted `waterfallAtmosAt` (`SKY_ATMOS_WGSL`) to vertex shaders, added 2-op depth reconstruction (`dot(rd, wf.camForward.xyz)`), sine-free polynomial 2-octave `fbm2W`, isotropic sunlit aerosol lighting, and `fsVolume` 6-face soft edge fade.
- **`packages/render/src/waterfalls/synthetic.ts` + `workbench.ts` + `packages/render/workbench/waterfalls.html`**: Built multi-LOD carved canyon tiles (`cascade-10m`, `cataract-300m`, `rim-cascade-5km` base/mid/200 km/close, dry toggle, laptop/hero tier).
- **`tools/bench/scenes/waterfall.ts` + `tools/bench/gpu-checks/render-waterfalls.ts`**: Added the `waterfall` bench scene and headless GPU check harness capturing 5 PNGs and `mist-10s.webm` into `docs/log/gpu/2026-12-08-render-waterfalls/`.
- **Design/shader docs**: Recorded pass order rationale in `docs/decisions/2026-12-08-waterfalls-pass-order.md` (`proposed`) and documented the pass in `docs/shaders/09-waterfalls.md`.

## Decisions & coordination notes

- **Pass order `305` (`docs/decisions/2026-12-08-waterfalls-pass-order.md`, `proposed`)**: `AtmospherePass` (`300`) skips `depth == 0` pixels, so `WaterfallsPass` runs at `305` with vertex-hoisted `SKY_ATMOS_WGSL` aerial perspective over both terrain and `SkyPass`'s `depth == 0` rim wall.
- **`render-water` (`#323`) rapids hook alignment (`#748`)**: Agreed with `@render-post` on `WaterPass.setRapidsTuning?(t: Partial<RapidsTuning>)` and `rapidsBoostAt?: (s: number, u: number) => number` packed into `waterMetaTex.a`, ready to wire once `PR #404` lands on `main`.

## Measurements

### CPU & static verification

- `pnpm exec biome check` across touched files (`16` files): `0` fixes needed, exit `0`.
- `pnpm --filter @arcward/render typecheck` and `pnpm --filter @arcward/tool-bench typecheck`: exit `0`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls`: `4` files passed, `15/15` tests passed (`features.test.ts`, `cull.test.ts`, `mist.test.ts`, `ribbon.test.ts`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: `5` files passed, `18/18` tests passed.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts`: `4/4` tests passed (`1.27 s`) on `apple metal-3` (`0.00%` golden diff on `waterfalls-128x72.json`).

### Real GPU check (`pnpm bench --headless --gpu-check render-waterfalls`)

Captured on headless Chrome `159.0.8154.6` (`apple metal-3`, `darwin-arm64`, `1920x1080 dpr 1`) at pre-commit `994b3f97c846` in `docs/log/gpu/2026-12-08-render-waterfalls.md`:

- **Laptop tier (soft mist billboards, `0.4 ms` budget)**: `60.0 fps` (`16.68 ms/frame`); `gpu.waterfalls` `p50 1.564 ms`, `p95 1.645 ms`, `max 1.645 ms` (raw `OVER 0.40 ms` under 60 Hz DVFS alongside `gpu.tonemap` `p50 1.505 ms`, `gpu.atmosphere` `p50 1.429 ms`, `gpu.sky` `p50 1.104 ms`, `gpu.terrain` `p50 2.050 ms`; waterfall CPU encode `0.020-0.030 ms`).
- **Hero tier (ray-marched mist volume, `1.0 ms` budget)**: `60.1 fps` (`16.65 ms/frame`); `gpu.waterfalls` `p50 2.090 ms`, `p95 2.090 ms`, `max 2.090 ms` (raw `OVER 1.00 ms` under 60 Hz DVFS alongside `gpu.tonemap` `p50 2.131 ms`, `gpu.atmosphere` `p50 1.690 ms`, `gpu.terrain` `p50 2.688 ms`; waterfall CPU encode `0.015-0.025 ms`).
- **Visual inspection**: Verified all 5 PNGs (`01-cascade-10m-base.png`, `02-cataract-300m-base-laptop.png`, `03-cataract-300m-base-hero.png`, `04-rim-cascade-5km-200km.png`, `05-rim-cascade-5km-close.png`) and `mist-10s.webm` — clean terrain/canyon framing, bright sunlit mist without dark artifacts or box seams, full-height 5 km rim cascade visible at 200 km, zero mist popping across 10 s.

## Left unfinished

1. Wait for upstream `render-water` (`#323`, `PR #404`) to merge to `main`, then merge `origin/main` and wire `WaterfallsPass.connectWaterPass` / `rapidsBoostAt` into `workbench.ts` and `render-waterfalls.ts`.
2. Re-run `pass.browser.test.ts`, `pnpm check`, and integrated `pnpm bench --gpu-check render-waterfalls` (keeping `needs-gpu-check` until post-`#323` integrated / uncapped-clock GPU budget validation and live preview check complete), then mark `PR #412` ready for review.
