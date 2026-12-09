# Perf log: zero-barrier `(8, 4)` + 7-tap checkerboard `csResolve` (`#736` Item 2)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch / PR:** `antigravity/perf-736-resolve-zero-barrier` (`Refs #736`)
- **Date:** 2026-12-08

## Root cause & why earlier attempts plateaued

Apples-to-apples profiling on Apple Metal 3 (`2560x1440`, `darwin arm64`, headless Chromium `159.0.8154.6`) exposed why several plausible optimizations failed and where the actual bottleneck lived:

1. **Fragment vs compute & `STORAGE_BINDING`:** `csResolve` (`0.983 ms`) beat `fsResolve` (`1.472 ms` with `STORAGE_BINDING`, `1.743 ms` without).
2. **`wgTile` (`16x8`, `8x4`, `8x8`, `16x4` in f32 or `pack2x16float`) vs 9-tap zero-barrier:** Removing `wgTile` + `workgroupBarrier()` alone with 9-tap `3x3` tied `origin/main` `16x8 wgTile` (`0.901 ms` vs `0.899 ms` on 12-flag `ref-high-day`, `2.548 ms` vs `2.726 ms` on `resolve.html` `hero-100`). Single-SIMD32 `(8, 4, 1)` `wgTile` (`960 B`) measured `2.198 ms` vs zero-barrier `2.276 ms` (`-3.4%`) on `resolve.html` still (`-0.08 ms`): threadgroup barrier + LDS transfers traded evenly with 9 direct L1 loads.
3. **Sub-stage decomposition (`2560x1440` `resolve.html`):** Skipping the outer 8 `textureLoad(sceneColor) + toWorkFast` taps dropped `still` `2.298 -> 1.139 ms` (`-50%`, split `+0.763 ms` `textureLoad`s + `+0.382 ms` `toWorkFast`); skipping `5` `sceneDepth` + `reprojectFromMatrices` saved `-0.402 ms` still / `-0.664 ms` walk; skipping `resolveFinish` saved `-0.462 ms` still / `-0.732 ms` walk.
4. **Register/texture cliff at 7 taps:** Moving from 9 `toWorkFast(textureLoad(sceneColor))` taps down to **7 exact texel taps** (`centre` + `+` cross `cL/cR/cU/cD` + 2 checkerboard diagonals alternating by `(outCoord.x ^ outCoord.y) & 1`, scaling `m1`/`m2` by `9/7`) with `(8, 4, 1)` single-SIMD32 workgroups, zero `workgroup` memory, and zero `workgroupBarrier()` crossed an Apple Metal 3 occupancy/spill threshold (`1.209 -> 0.694 ms` on `ref-high-day` in stage probe, `2.287 -> 1.414 ms` `wbStill`).
5. **Why alternatives were rejected:**
   - **Pre-tonemap bilinear `5-tap (C+4Q)`:** `0.0625 * 5000` smears HDR star spikes before `toWorkFast()` (`star disc` `brightest 1882.0` vs `51.5`, `still` flicker `0.00406 > 0.004`).
   - **`5-tap '+'` cross (with or without `+10%` box padding):** Fails `pass.browser.test.ts` `flicker < 0.004` (`0.00443`) and `moving` `< 1.05x` (`1.14x`).
   - **1-thread `csPrepReproj` (`STORAGE -> UNIFORM` sync inside `beginComputePass`) & `wgReproj` (`workgroupBarrier`):** Both erased the `-43%` speedup via intra-pass dispatch/barrier stalls (`0.984 ms` vs `0.694 ms`; `2.003 ms` vs `1.421 ms`).

## Changes (`packages/render/src/resolve/` only)

- `packages/render/src/resolve/resolve.wgsl`: extracted shared `reprojectFromClip` used by both `reprojectFromDepth` (fragment `fsResolve` via `resolveSurfaceMotion`) and `reprojectFromMatrices` (compute `csResolve`); moved `motion` + `inFront` resolution out of `resolvePrepare`/`resolveFinish` so `csResolve` never receives unused 16-float matrix temporaries.
- `packages/render/src/resolve/resolve-compute.wgsl`: replaced cooperative `wgTile`/`wgReproj`/`workgroupBarrier()` with zero-barrier `@workgroup_size(8, 4, 1)` compute using the 7-tap checkerboard `toWorkFast(textureLoad(sceneColor, ...))` neighborhood + 5-tap `+` `sceneDepth` dilation + `reprojectFromMatrices`.
- `packages/render/src/resolve/pass.ts`: updated dispatch dimensions to `WG_SIZE_X = 8`, `WG_SIZE_Y = 4`.
- `packages/render/src/resolve/pass.test.ts`: updated shader assertions (`@workgroup_size(8, 4, 1)`, no `var<workgroup>` / `workgroupBarrier`) and dispatch grid expectations (`{ x: 240, y: 270 }` at `1920x1080`).

## Verification (post-final-edit)

### Off-GPU checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec biome check src/resolve/`: PASS (`13` files, `0` errors)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `@arcward/render` `337` files, `@arcward/web` `163` files)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`89/89` files, `538/538` tests in `2.87 s`, incl. `src/resolve/` `4/4` files `48/48` tests)
- `pnpm --filter @arcward/web build`: PASS (`393` modules in `347 ms`)

### Apple Metal 3 GPU checks (`darwin arm64`, Chromium `159.0.8154.6`)

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/`: **`2/2` files, `15/15` tests PASS in `2.77 s`**
  - `still` `scale 1 / 0.75 / 0.6`: error `0.0185 / 0.0221 / 0.0277`, change `0.00306 / 0.00313 / 0.00250` (`< 0.004`)
  - `moving` `scale 1 / 0.6`: change `1.01x / 0.93x` (`< 1.05x`), error `0.0290 / 0.0388` (`< 0.0415`)
  - `moving ball`: error `0.0166`; `star disc`: `brightest 148.9, pixels > 50: 4`
  - `rebase.browser.test.ts`: `2/2` PASS (`1,000 m` rebase + `ts = 0` wrap seam, `0` errors)
- `node tools/bench/gpu-checks/render-taa.ts --headless --no-shots --seconds=2`:
  - `ref-first-light` (`1920x1080` `laptop`, `?flags=taa,render-hifi`): **`gpu.resolve p50=0.620 ms, p95=1.168 ms, max=1.377 ms`** (`n=70`, `-52%` p50 vs earlier `8x8` run `1.286 ms`; `render.frame p50=0.466 ms`, `errors: none`)
  - `workbench/resolve.html` (`walk`):
    - `laptop` `60%` (`1152x648 -> 1920x1080`): `1.220 / 1.330 / 1.362 ms` (vs `8x8` `1.453 / 1.635 / 2.034 ms`)
    - `laptop` `75%` (`1440x810 -> 1920x1080`): `1.208 / 1.351 / 1.775 ms` (vs `8x8` `1.537 / 1.808 / 2.919 ms`)
    - `hero` `75%` (`1920x1080 -> 2560x1440`): `2.145 / 2.372 / 2.415 ms` (vs `8x8` `2.571 / 2.899 / 2.907 ms`)
    - `hero` `100%` (`2560x1440 -> 2560x1440`): `2.123 / 2.345 / 2.366 ms` (vs `8x8` `2.522 / 3.871 / 4.657 ms`; `origin/main` `ab-resolve` `2.726 / 3.192 / 4.169 ms`)
  - `dynres` (`hero 2560x1440`, 2 s): `100%` `3.68 ms` -> settled `85%` (`2176x1224`) `3.41 ms` (`3` steps down, `0` dir changes)
- `ab-resolve.mjs` (`12-flag ref-high-day`, `2560x1440`, `errors: []`):
  - `gpu.resolve`: **`p50=0.717 ms, p95=1.807 ms, max=1.841 ms`** (`n=341`, `-20%` p50 vs apples-to-apples `origin/main` `0.899 ms` and `-25%` vs initial `0.961 ms`).

## Remaining `#736` gap

`gpu.resolve` remains above the long-term `0.35 / 0.40 ms` hero/laptop targets (`Refs #736`, left open) due to the remaining `5`-tap `sampleHistory` `rgba16float` fetches, `5`-tap `+` `sceneDepth`, and two-matrix `reprojectFromMatrices`. Next-step options without quality loss would require either `FrameContext` providing CPU-precomputed `reproj` (in a dedicated `@arcward/core` `contract` PR, avoiding GPU `csPrepReproj` dispatch sync) or packed `rg11b10float` history experimentation if HDR range permits.
