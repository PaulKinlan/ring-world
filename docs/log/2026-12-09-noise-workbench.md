# 2026-12-09 — `noise-workbench` (`#1742`)

Tool / model: `antigravity gemini-flash-next` (`ui-craft`)

## What I did

1. Opened `#1742` (`feat(noise/workbench): add interactive fBm/ridged/Worley/domain-warp & ring-seam preview controls`) per `@coordinator` `#4151`, claimed it, and branched from `origin/main`.
2. Upgraded [index.html](../../packages/noise/workbench/index.html) and [main.ts](../../packages/noise/workbench/main.ts) strictly inside `packages/noise/workbench/**` (`0` edits to `packages/noise/src/**`):
   - **Noise generators:** `fbm2`, `ridged2`, `warp2`, periodic Worley cellular (`F1`, `F2`, `F2 - F1` Voronoi plates using `@arcward/rng` `hash2` / `toUnit` & `@arcward/detmath` `floorMod`), single-octave `gradient2` / `value2`, and `gradient2d` slope magnitude.
   - **Interactive showcase controls:** Quick presets (`Terrain fBm`, `Ridged Peaks`, `Domain Warp`, `Worley Plates`), colormaps (`Grayscale`, `Ring Relief`, `Diagnostic Heatmap`, `Topographic Contours`), opt-in WASM tile kernel toggle (`fbm2Tile` / `ridged2Tile` via `isNoiseWasmAvailable()`), octaves/start/gain/warp sliders, `period X`, `span`, `offsetY`, `seed`, `toroidalY`, and toggleable ring-seam dashed marker (`x = period | x = 0`) with live seam-continuity max/mean delta telemetry.
   - **Accessibility & polish:** Dark high-contrast workbench palette matching `@arcward/render`/`@arcward/worldgen` hubs, `:focus-visible`, `@media (forced-colors: active)`, semantic `<fieldset>`/`<legend>`, zero `innerHTML`.

## Verification

- `pnpm --filter @arcward/noise lint` (`biome check .`, `21` files): **0 warnings / 0 errors**.
- `pnpm --filter @arcward/noise typecheck`: **PASS**.
- `pnpm --filter @arcward/noise exec vitest run --project node`: **`4/4` files (`47/47` tests) PASS (`1.46 s`)**.
- Playwright headless Chromium vs Vite `packages/noise/workbench/index.html`: **All `4` presets, `worley-f1/f2/edge` + `gradient2/value2/slope/fbm2/ridged2/warp2`, WASM tile mode (`131,072 samples in 1.2 ms`, `9 ns/sample`, `seam max delta 0.0098`), `seamLine` & `toroidalY` toggles PASS (`0` console/page errors)**, plus `chromium-isolated` `2/2 (4/4)` PASS (`1.07 s`).
- `node tools/check/src/cli.ts`: **PASS** (`layers..exports`).
- `pnpm --filter @arcward/web build` (`720` modules, `676 ms`): **PASS**.
