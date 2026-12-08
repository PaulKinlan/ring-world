# render-waterfalls: waterfalls, rapids and the rim cascades (#325)

Tool and model: Antigravity (`[antigravity claude-fable-5.2-high]` staged; `[antigravity]` finalized after `PR #404` merged).
Branch: `antigravity/render-waterfalls-325` (`PR #412`, ready for review, `needs-gpu-check`). Task file: `docs/tasks/render-waterfalls.md`.

## Status

Ready for review after `PR #404` (`#323` `render-water`, `826fad8`) merged to `main`. Carries `needs-gpu-check` for manual non-headless 1080p 60 Hz / uncapped clock verification (`AGENTS.md` / decision `2026-12-08-rr4-real-gpu-checks`).

## What I did

- **`packages/render/src/waterfalls/features.ts` + `features.test.ts`**: Mapped `worldgen-water-network` features (`FEATURE_KIND` mirror: `waterfall: 1`, `rapids: 2`, `rimCascade: 3`, `dryCascade: 4`) to waterfall instances via hydraulic discharge scaling (`waterfallWidthM`, `waterfallChuteRunM`, `networkFeaturesToWaterfalls`), added disjoint synthetic presets (`cascade-10m`, `cataract-300m`, `rim-cascade-5km`), imported & re-exported `RapidsTuning` / `DEFAULT_RAPIDS_TUNING` directly from `../water/pass.ts` once `PR #404` landed, and implemented `WATERFALL_RAPIDS_TUNING` + `createRapidsBoostAt`.
- **`packages/render/src/waterfalls/ribbon.ts` + `ribbon.test.ts`**: Generated the canonical `10x28` instanced ribbon grid (`RIBBON_V_MIN = -0.14` upstream lip overlap through `1.0` plunge sink) and CPU/WGSL mirror (`evaluateRibbonProfile`, `evaluateRibbonSurface`).
- **`packages/render/src/waterfalls/cull.ts` + `cull.test.ts`**: Implemented allocation-free distance, frustum, and screen-size culling (`MIN_WATERFALL_SCREEN_PX = 1.25`, `MIN_RIM_CASCADE_SCREEN_PX = 0.75`, `MAX_RIM_CASCADE_DIST_M = 500_000`), back-to-front sorting, smooth distance fade, and `MAX_HERO_MIST_VOLUMES = 8` tier selection.
- **`packages/render/src/waterfalls/mist.ts` + `mist.test.ts`**: Added soft billboard quads (`puffs`: `12` rim cascade, `9` `>= 80 m`, `6` `< 80 m`) and outward-wound `'cw'` unit cube ray-march volumes (`cullMode: 'front'` back faces with `depthCompare: 'always'` + `depthReadOnly: true` depth clipping via `readSceneDistM`), periodic `sin^2(pi * phase)` puff density (`0` at cycle wrap), and hero ray-marched mist volume scheduling (`9-10` steps).
- **`packages/render/src/waterfalls/waterfalls.wgsl` + `pass.ts` + `pass.browser.test.ts` + `__golden__/waterfalls-128x72.json`**: Implemented `WaterfallsPass` (`flag = 'render-waterfalls'`, `WATERFALLS_PASS_ORDER = 305`) running after `AtmospherePass` (`300`) in one `GPURenderPassEncoder` (`depthReadOnly: true`, premultiplied HDR blend) across `vsRibbon/fsRibbon`, `vsVolume/fsVolume`, and `vsBillboard/fsBillboard`. Hoisted `waterfallAtmosAt` (`SKY_ATMOS_WGSL`) to vertex shaders, added 2-op depth reconstruction (`dot(rd, wf.camForward.xyz)`), sine-free polynomial 2-octave `fbm2W`, isotropic sunlit aerosol lighting, and `fsVolume` 6-face soft edge fade. Added live WebGPU `WaterPass` + `SceneCopyPass` rapids-hook integration test (`5/5 PASS`).
- **`packages/render/src/waterfalls/synthetic.ts` + `workbench.ts` + `packages/render/workbench/waterfalls.html`**: Built multi-LOD carved canyon tiles (`cascade-10m` with downstream channel carve, `cataract-300m`, `rim-cascade-5km` base/mid/200 km/close, dry toggle, laptop/hero tier), wired `SceneCopyPass` + `WaterPass` (`connectWaterPass`, `setLook`, single-LOD-level `upsertTile` with `rapidsBoostAt`) and `terrainPass.setSuppressFlatWaterBeforeM(3600)` so foreground plunge pools and rapids render seamlessly through `WaterPass` without multi-LOD Z-fighting.
- **`tools/bench/scenes/waterfall.ts` + `tools/bench/gpu-checks/render-waterfalls.ts`**: Added the `waterfall` bench scene and headless GPU check harness capturing 5 PNGs and `mist-10s.webm` into `docs/log/gpu/2026-12-08-render-waterfalls/`.
- **Design/shader docs**: Recorded pass order rationale in `docs/decisions/2026-12-08-waterfalls-pass-order.md` (`proposed`) and documented the pass in `docs/shaders/09-waterfalls.md`.

## Decisions & coordination notes

- **Pass order `305` (`docs/decisions/2026-12-08-waterfalls-pass-order.md`, `proposed`)**: `AtmospherePass` (`300`) skips `depth == 0` pixels, so `WaterfallsPass` runs at `305` with vertex-hoisted `SKY_ATMOS_WGSL` aerial perspective over both terrain and `SkyPass`'s `depth == 0` rim wall.
- **`render-water` (`#323`) rapids hook alignment (`#748`)**: Agreed with `@render-post` on `WaterPass.setRapidsTuning?(t: Partial<RapidsTuning>)` and `rapidsBoostAt?: (s: number, u: number) => number` packed into `waterMetaTex.a`, ready to wire once `PR #404` lands on `main`.

## Measurements

### CPU & static verification

- `pnpm --filter @arcward/render exec biome check src/waterfalls/`: `0` errors (`13` files).
- `pnpm --filter @arcward/render typecheck` and `pnpm --filter @arcward/tool-bench typecheck`: exit `0`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/`: `4` files passed, `15/15` tests passed (`features.test.ts`, `cull.test.ts`, `mist.test.ts`, `ribbon.test.ts` in `223 ms`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts`: `4/4` tests passed (`337 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts`: `5/5` tests passed (`504 ms` / `1.46 s` total) on `apple · metal-3` (`0.14%` golden diff on `waterfalls-128x72.json`, live `WaterPass` + `SceneCopyPass` rapids test PASS).
- `pnpm check`: `9/9` Turbo tasks passed in `53.29 s` (`@arcward/tool-bench`: `8/8` `43/43`, `@arcward/render`: `106/106` `579/579`, `@arcward/web`: `44/44` `264/264` + `15/15` `81/81`).

### Real GPU check (`node tools/bench/gpu-checks/render-waterfalls.ts --headless --seconds=10`)

Captured post-`PR #404` on headless Chrome `159.0.8154.6` (`apple metal-3`, `darwin-arm64`, `1920x1080 dpr 1`) with `WaterPass` + `SceneCopyPass` active in `docs/log/gpu/2026-12-08-render-waterfalls.md`:

- **Laptop tier (soft mist billboards, `0.4 ms` budget)**: `60.0 fps` (`16.68 ms/frame`); `gpu.waterfalls` `p50 1.668 ms`, `p95 1.721 ms` (`gpu.water` `p50 1.802 ms`, `gpu.tonemap` `p50 1.802 ms`, `gpu.atmosphere` `p50 1.505 ms`, `gpu.sky` `p50 1.448 ms`, `gpu.terrain` `p50 2.478 ms` — raw idle-DVFS headless; waterfall CPU encode `0.010-0.025 ms`).
- **Hero tier (ray-marched mist volume, `1.0 ms` budget)**: `60.0 fps` (`16.67 ms/frame`); `gpu.waterfalls` `p50 1.935 ms`, `p95 1.937 ms` (`gpu.water` `p50 2.131 ms`, `gpu.tonemap` `p50 1.973 ms`, `gpu.atmosphere` `p50 1.534 ms`, `gpu.terrain` `p50 2.904 ms` — raw idle-DVFS headless; waterfall CPU encode `0.010-0.020 ms`).
- **Visual inspection**: Verified all 5 PNGs (`01-cascade-10m-base.png`, `02-cataract-300m-base-laptop.png`, `03-cataract-300m-base-hero.png`, `04-rim-cascade-5km-200km.png`, `05-rim-cascade-5km-close.png`) and `mist-10s.webm` — clean terrain/canyon framing, translucent `WaterPass` downstream river feeding white plunge-pool rapids foam without multi-LOD diagonal Z-fighting, ray-marched mist volume, full-height 5 km rim cascade visible at 200 km, `0` console/WebGPU errors.

## Left unfinished

1. Non-headless real-GPU verification (`pnpm bench --gpu-check render-waterfalls` on Paul's machine under full clock, tracked via `needs-gpu-check`).
2. `apps/web` runtime hook-up to feed `worldgen-water-network` province features into `WaterfallsPass` + `WaterPass` (follow-up integration wave).
