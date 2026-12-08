# `gpu.post` Metal 3 optimization pass (Refs #736)

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Branch:** `antigravity/perf-736-render-post`
**Base:** `origin/main` (`666b446`)

## Changes

- `packages/render/src/post/bloom.wgsl`:
  - Collapsed `csDown` (bloom downsample levels `1..5`) from 4 `textureSampleLevel` calls to a single hardware bilinear `textureSampleLevel` at texel midpoint `uv` (`4×` fewer sampler fetches on mip levels `1..5`, preserving exact box filter on even dimensions and uniform energy conservation).
  - Refactored `csDownFirst` and `csUp` to accumulate samples sequentially into a single `vec3<f32>` accumulator instead of holding 4–5 `vec3<f32>` registers simultaneously, improving register occupancy on Apple Metal 3.
- `packages/render/src/post/exposure.wgsl`:
  - Added per-workgroup (`16×16`) star-cone frustum bounding check inside `li == 0u` before the existing `workgroupBarrier()` in `csHistogram`, skipping per-pixel `frame.invViewProj * vec4` world-ray projections on workgroups outside the star disc + exclusion cone.
- `packages/render/src/post/exposure.ts`:
  - Raised `histogramStrideForQuality` on non-laptop (`hero`) tiers from `4` (`230,400` samples at `2560×1440`) to `6` (`102,480` samples at `2560×1440`, still `> 3×` the laptop `1920×1080` `stride = 8` sample count).
- `packages/render/src/post/tonemap.wgsl`:
  - Hoisted `params.shadowTintPreScale.w` multiplication into `vsFull` (`shadowGrade`/`highlightGrade`), removing per-fragment scaling before `acesFitted`, and dropped the redundant `max(..., 0.0)` inside `acesFitted` clamp.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check packages/render/src/post/`: 10 files, 0 issues
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/post/`: 4 files, 34 tests passed
- Headless Chromium (`chromium-isolated`, Apple Metal 3):
  - `src/post/pass.browser.test.ts`: 5/5 passed (bloom energy parity, Karis firefly suppression, star-disc exclusion, penumbra tint, flash hook ordering).
  - `node tools/bench/gpu-checks/render-post.ts --headless --no-shots --seconds=2`:
    - `laptop (1920x1080)`: `post = 1.138 / 1.244 ms` (vs `1.165 / 1.252 ms` baseline; `m1-fallback = 1.343 ms`)
    - `hero (2560x1440)`: `post = 1.672 / 2.303 ms` (vs `1.957 / 2.137 ms` baseline, `-14.6%` p50; `m1-fallback = 2.303 ms`)
    - Star sweep (`6s`): 360 samples, `0.381x - 0.616x` (`0.69` stops), `errors: none`
  - 11-flag `ref-high-day` & `ref-long-dusk` (`high`, Apple Metal 3): `gpu.post = 0.534 / 0.613 ms` (`ref-high-day`) and `0.516 / 0.636 ms` (`ref-long-dusk`), `errors: 0`.
