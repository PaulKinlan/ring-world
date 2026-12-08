# 2026-12-08 — Quarter-res 4×4 Karis bloom (`Refs #736`, `gpu.post`)

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Branch / issue:** `antigravity/perf-736-bloom-quarter`, `Refs #736`

## What changed

Isolated `gpu.post` on Apple Metal 3 (`workbench/post.html` via `profile_post.mjs`, isolating `full_post` vs `no_bloom` (`bloom=0`)):

- On `origin/main`, half-res 6-level bloom accounted for `0.589 ms` (`53%`) at `1080p` (`1.120` vs `0.531 ms`) and `0.712 ms` (`44%`) at `1440p` (`1.635` vs `0.923 ms`), with level-0 (`1280×720` / `960×540`) dominating `~78%` of all pyramid texels.
- Tested a `bloom (8, 4, 1)` workgroup layout experiment and abandoned it after measuring a regression (`1080p` `1.120 -> 1.220 ms`, `1440p` `1.635 -> 1.978 ms` due to 2D texture cache locality loss).
- Updated `packages/render/src/post/bloom.ts` (`computePyramidSizes`, `QUARTER_BLOOM_MIN_DIM = 512`) and `packages/render/src/post/bloom.wgsl` (`csDownFirst` `isQuarterBox` path via `dimsAndWeights.w > 0.5`):
  - For full-size inputs (`min(w, h) >= 512`), `BloomPyramid` now starts at quarter resolution (`w/4 × h/4`: `640×360` at `1440p`, `480×270` at `1080p`) for `BLOOM_LEVELS - 1 = 5` mips covering the same coarsest mip footprint (`40×22` / `30×16`) while cutting pyramid pixel count `4×` and `srcTex` fetches in `csDownFirst` from `5` to `4` disjoint bilinear sub-quad taps (`uv ± (1/srcW, 1/srcH)`) covering all 16 texels of each 4×4 cell with equal Karis weight.
  - Preserved `computeBloomMips()` untouched and kept the 5-tap half-res `csDownFirst` path for `< 512px` diagnostic targets (`pass.browser.test.ts` 64×64 golden test).

## Measurements (Apple Metal 3, `darwin arm64`, headless Chromium `159.0.8154.6`)

- `profile_post.mjs` (`workbench/post.html`, `full_post` before -> after):
  - `laptop (1920×1080)`: `1.120 ms` p50 / `1.791 ms` p95 -> **`0.910 ms` p50 / `0.916 ms` p95** (`-19%` p50, **`-49%` p95**; `no_bloom`: `0.529 ms`)
  - `hero (2560×1440)`: `1.635 ms` p50 / `2.259 ms` p95 -> **`1.411 ms` p50 / `1.432 ms` p95** (`-14%` p50, **`-37%` p95**; `no_bloom`: `0.490 ms`)
- `node tools/bench/gpu-checks/render-post.ts --headless --seconds=2`:
  - `laptop (1920×1080)`: `post` = **`0.489 ms` p50 / `0.547 ms` p95** (faster than `m1-fallback`: `0.554 ms` p50 / `0.655 ms` p95)
  - `hero (2560×1440)`: `post` = **`0.750 ms` p50 / `1.426 ms` p95** (`m1-fallback`: `0.536 ms` p50)
  - Star sweep: `360` samples, `0.380× – 0.617×` (`0.70` stops), `0` errors
- Visual inspection (`into-the-star-after.jpg`, `long-dusk-after.jpg`, `hdr-ramp-after.jpg`): smooth halo around star and HDR ramp sun disc, no firefly leakage on dark grid.

## Checks

- `pnpm --filter @arcward/render exec vitest run --project node src/post/` — `4/4` files, `35/35` tests passed
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts` — `1/1` file, `5/5` tests passed (Apple Metal 3)
- `pnpm exec turbo run typecheck lint --affected` — `4/4` tasks passed
- `node tools/check/src/cli.ts` — passed
