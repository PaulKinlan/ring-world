# Log: Optimize `WaterPass.prepass()` Cost in Shared Prepass (`#1633`, `Refs #794`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-1633-water-prepass`
- **Issues:** `Closes #1633`, `Refs #794`

## Summary

Reduced `WaterPass.prepass()` GPU cost and overdraw in `packages/render/src/water/**` without touching `terrain/`, `prepass/`, `reflections/`, or `packages/core`:

1. **`packages/render/src/water/water.wgsl`:**
   - Split vertex transformation into `computeWaterVert(in, instIdx, computeFoam)` with dedicated `@vertex fn vs` (`computeFoam = true`) and `@vertex fn vsPrepass` (`computeFoam = false`), stripping unused rapids/drop/crest foam computation from the `water.prepass` pipeline.
   - Updated `evaluatePrepassWaterNormal` (`< 110 m`) to compute a continuous distance mip (`clamp(log2(max(1.0, distM * 0.04)), 0.0, 6.0)`) and branch cleanly on `if (distSq < 2304.0)` between `rippleFieldGradMip` (both fine + coarse ripple octaves `< 48 m`) and `rippleFieldGrad1Mip` (coarse octave only `48..110 m`), halving mid-range texture sampling while preserving exact close-up wave normals.

2. **`packages/render/src/water/pass.ts`:**
   - Bound `water.prepass` pipeline to `entryPoint: 'vsPrepass'`.
   - Exported `PREPASS_WATER_MAX_DIST_M = 1_800` (beyond which SSR blends cleanly back to the sky-and-arch reflection probe in `ReflectionsPass`), partitioning `#prepareFrame` into 5 zero-alloc buckets (`nearFine`, `midFine <= 1800 m`, `midLitOnly > 1800 m`, `coarsePrepass <= 1800 m`, `coarseLitOnly > 1800 m`). When `prepassDrawCount === 0`, `hasPrepassWork` becomes `false` so `PrepassPass` skips opening `#waterDesc` completely while `water.lit` still draws all tiles out to `farFadeEndM`.
   - Tightened 3D frustum culling (`safeR = 24` with `+ 4 m` wave pad within `300 m` and `+ 0.02` horizontal wedge tolerance instead of `+ 0.15`), evaluating `maxBot < 0` and `maxTop < 0` unconditionally even when `nearDist <= 24 m` so underfoot tiles below the camera pitch frustum (e.g. valley river 69 m below an upward-pitched cliff view) are culled.
   - Added zero-alloc `#isOccludedByTerrain` using `findTerrainTileSource(ctx.passes)` (sampling `[0.15, 0.22, 0.3, 0.4, 0.52, 0.65, 0.8]` along curved ring rays against `TerrainSlot.minH`, falling back up to coarser parents or 1-level-finer `2x2` child slots and skipping missing terrain cells strictly outside the frustum wedge).

3. **`packages/render/src/water/prepass.test.ts`:**
   - Added Node unit tests covering `PREPASS_WATER_MAX_DIST_M`, behind-camera `L2` tile culling, `maxBot < 0` underfoot tile culling at `nearDist = 0`, and `level - 1` finer terrain-child occlusion fallback.

## Measurements (Apple Metal 3, `Chrome 159.0.8154.6`, `0` errors)

### 1. Live `apps/web` Reference Scenes (`1920x1080`, `quality: 'high'`, `durationS: 2`)

| Scene | Baseline `gpu.prepass` (`n` / `no-water`) | Round 3 `gpu.prepass` | Round 4 (Final) `gpu.prepass` | Baseline -> Round 4 `gpu.water` | Notes |
| --- | --- | --- | --- | --- | --- |
| `river-noon--r2` (`/r/amber-reach?class=small&t=0.5`) | `1.683 ms` (`no-water: 1.297 ms`) | **`1.348 / 1.703 ms`** (`n=68`) | **`1.382 / 2.281 ms`** (`n=65`) | `0.337 -> 0.305 ms` | `#prepassEnabled = false` beyond `1800 m`; skips `#waterDesc` (`-0.301` to `-0.335 ms`) |
| `ref-high-day--r2` | `2.023 ms` (`no-water: 1.458 ms`) | `1.957 / 2.372 ms` (`n=67`) | **`1.861 / 2.730 ms`** (`n=66`) | `0.570 -> 0.668 ms` | `vsPrepass` + mip + `1800 m` SSR cap (`-0.066` to `-0.162 ms`) |
| `ref-into-the-ground--r2` | `1.821 ms` (`no-water: 1.420 ms`) | `1.822 / 1.895 ms` (`n=64`) | `1.931 / 2.566 ms` (`n=48`) | **`0.667 -> 0.470 ms`** | `water` lit pass dropped **`-0.197 ms`** via underfoot + cliff culling |
| `ref-under-the-plate--r2` | `1.641 ms` (`no-water: 1.244 ms`) | `1.642 / 2.148 ms` (`n=68`) | `1.712 / 2.507 ms` (`n=68`) | `0.491 -> 0.544 ms` | Open coastal water (`~384..550 m`) visible on left/right edges |

*Architectural note (`Refs #794`):* An empty `#waterDesc` pass (`0` draw calls) measured `1.557–1.944 ms` across these scenes (`0.31–0.49 ms` TBDR attachment open/clear/`depthReadOnly`/store cost on `r32float` `waterDepth` + `rgba8unorm` `waterSurface`). Whenever scene water is actually visible in SSR range (`ref-high-day`, `ref-under-the-plate`), eliminating the remaining `0.3–0.4 ms` requires shrinking or merging `waterDepth`/`waterSurface` across `prepass/` + `reflections/` + `water/`.

### 2. Standalone Workbench (`tools/bench/gpu-checks/render-water.ts --headless --channel=chromium --no-shots --seconds=2`)

| Scene | Tier | `gpu.water` (p50 / p95) | Budget | Status |
| --- | --- | ---: | ---: | --- |
| `river-bend` | laptop (`1920x1080`) | `0.500 / 0.736 ms` (`n=30`) | `0.60 ms` | PASS |
| `river-bend` | hero (`2560x1440`) | `0.880 / 0.943 ms` (`n=30`) | `1.20 ms` | PASS |
| `stormy-sea` | laptop (`1920x1080`) | `0.493 / 0.543 ms` (`n=30`) | `0.60 ms` | PASS |
| `stormy-sea` | hero (`2560x1440`) | `1.086 / 1.874 ms` (`n=30`) | `1.20 ms` | PASS |

### 3. Hardware Visual Parity (`tools/bench/visual/cli.ts --hardware --shots ref-into-the-ground,ref-high-day,ref-under-the-plate`)

- `ref-high-day` (`1920x1080`): **PASS** `0.86% changed` (`17854/2073600 px`, `mean Δ=1.44`, `apple · metal-3`)
- `ref-into-the-ground` (`1920x1080`): **PASS** `0.03% changed` (`637/2073600 px`, `mean Δ=0.40`, `apple · metal-3`)
- `ref-under-the-plate` (`1920x1080`): **PASS** `0.52% changed` (`10777/2073600 px`, `mean Δ=0.84`, `apple · metal-3`)

## Verification

- `pnpm exec biome check packages/render/src/water/`: PASS (`10` files, `0` issues)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS (`4/4` files, `26/26` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`121/121` files, `782/782` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `604ms` / `2.78s`)
- `pnpm turbo run typecheck lint --filter=@arcward/render...`: PASS (`22/22` tasks)
- `pnpm --filter @arcward/web run build`: PASS (`built in 955ms`)
