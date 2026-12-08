# 2026-12-08 — `#794` Part 2: Water dry-frame prepass skip, lightweight water prepass normals, and terrain dry-corner suppression fast path

- **Agent:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/perf-794-prepass-water-terrain`
- **Issue:** `Refs #794` (completes the deferred Part 2 water/terrain prepass optimizations after `#810` and `#813` landed on `main`)

## What changed

1. **Dry-frame `prepass.waterSurface` skip & single-prepare reuse (`packages/render/src/water/pass.ts`, `packages/render/src/water/pass.test.ts`):**
   - Added `preparePrepass(baseCtx)` and `get hasPrepassWork(): boolean` on `WaterPass` so `PrepassPass` (which calls `preparePrepass` before opening render passes and checks `hasPrepassWork !== false`) skips opening the entire `prepass.waterSurface` TBDR render pass (`r32float` `waterDepth` + `rgba8unorm` `waterSurface` + read-only depth) on dry frames with zero visible wet tiles.
   - Reuses the prepared frame batch across `preparePrepass -> prepass -> encode` (gated by `frameSeq`, with fallback to `#prepareFrame` when `prepass()` is called standalone without `preparePrepass()`).
   - Resets `#preparedFrameSeq = -1` alongside `#preparedDrawCount = 0` inside `clearTiles()` (matching `destroy()`).
   - Added unit test verifying dry vs wet `hasPrepassWork`, batch reuse without duplicate `queue.writeBuffer` uploads across `preparePrepass -> prepass -> encode`, and reset on `clearTiles()` / `destroy()`.

2. **Lightweight `fsPrepass` normal evaluator (`packages/render/src/water/water.wgsl`):**
   - Added `evaluatePrepassWaterNormal(in, distSq)` specifically for `fsPrepass`:
     - Uses the interpolated Gerstner macro normal rotated by `(cosT, sinT)` beyond `90 m` (`distSq >= 8100.0`, avoiding `sqrt`, `smoothstep`, `periodicNoiseW`, and both `rippleFieldGrad` calls across distant water).
     - Within `90 m`, uses a single-phase `rippleFieldGrad` aligned to the flow/wind direction instead of two-phase `periodicNoiseW` + double `rippleFieldGrad`, skips computing unused `foamNoise`, and drops the redundant inner `normalize(localN)`.
     - Preserves `#810`'s exact horizontal `4800..5520 m` far-fade (`dot(in.camRelPos.xy, in.camRelPos.xy)` squared-distance fast path before `sqrt`/`smoothstep`).

3. **Terrain dry-corner water-suppression fast path (`packages/render/src/terrain/terrain.wgsl`):**
   - Replaced `length(vec2(ds, du))` in `suppressWaterAt` with squared-distance (`d2`) early exits before `sqrt(d2)` (avoiding `sqrt` everywhere outside the `4800..5520 m` fade band).
   - Added `resolveWaterCorner` short-circuiting dry grid corners (`if (r >= waterLevel) return vec2<f32>(r, 0.0);`) before computing `suppressWaterAtCorner` in `sampleHeight` (1–4 taps) and `sampleCoarseHeight` (3 taps). Since `resolveWaterSample` ignores `suppressWater` whenever `r >= waterLevel`, vertex output (`@invariant @builtin(position)`) remains bit-exact across both prepass and `depthCompare: 'equal'` lit terrain passes.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`331` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/ src/terrain/ src/prepass/`: `14/14` files, `87/87` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/terrain/pass.browser.test.ts src/frame/hifi.browser.test.ts`: `3/3` files, `24/24` WebGPU tests PASS (including pixel-identical `hifi` terrain prepass + `WaterPass` prepass/underwater tests)

## Real GPU measurements (Apple Metal 3, headless Chrome 159.0.8154.6, `1920x1080`, `quality=high`, full 12-flag M1.5 stack, `0` errors)

Measured back-to-back on `origin/main@a317930` (before) vs this branch (after), 5 s per scene:

| Scene | `gpu.prepass` before p50/p95 (ms) | `gpu.prepass` after p50/p95 (ms) | `gpu.terrain` before/after p50 (ms) | `TOTAL gpu.*` before/after p50 (ms) |
| --- | ---: | ---: | ---: | ---: |
| `ref-first-light` | `2.748 / 4.211` | `1.571 / 2.996` (`-42.8% / -28.9%`) | `1.258 -> 0.946` (`-24.8%`) | `9.922 -> 7.975` (`-19.6%`) |
| `ref-from-the-ridge` | `1.980 / 3.187` | `1.729 / 2.303` (`-12.7% / -27.7%`) | `2.863 -> 1.754` (`-38.7%`) | `18.973 -> 13.187` (`-30.5%`) |
| `ref-under-the-plate` | `1.766 / 2.422` | `1.730 / 2.049` (`-2.0% / -15.4%`) | `2.637 -> 2.341` (`-11.2%`) | `16.000 -> 13.971` (`-12.7%`) |
| `ref-into-the-ground`* | `1.583 / 2.980` | `2.211 / 2.760` (`p95 -7.4%`) | `2.632 -> 3.882` (p95 `5.865 -> 4.871`) | `15.773 -> 21.323` |

*Note on `ref-into-the-ground`: Apple Silicon GPU DVFS lowered clock state during the short 5 s window (untouched `gpu.trees` scaled `2.298 -> 3.280 ms`, `+42.7%`, and `gpu.post` scaled `+19.0%`); clock-normalized `gpu.prepass / gpu.trees` improved `0.689 -> 0.674` (`-2.2%`) and every pass p95 decreased (`prepass` `2.980 -> 2.760 ms`, `terrain` `5.865 -> 4.871 ms`, `trees` `5.394 -> 4.094 ms`).

## Left unfinished

- Leaving `#794` open (`Refs #794`) because `gpu.prepass` on full-stack Metal 3 (`1.57–1.73 ms` p50) still sits above the `0.40 ms` aspirational hero budget tracked in `#794` (`gpu.post` is tracked under `#736`).
