# 2026-12-12 — Track B GPU Hill-Climbing Iter 2: `gpu.water` Metal 3 Optimization (`Refs #5376, Refs #4722`)

- **Branch:** `antigravity/perf-5376-gpu-water-hillclimb-iter-2` (base: `origin/main` `dca22b952`, synced to `origin/main` `39bc97826`)
- **Author:** `[antigravity hydrogen-l-tf-high render-terrain]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-12-perf-5376-gpu-water-hillclimb-iter-2.md`
- **Target:** `gpu.water` + `gpu.prepass` / `gpu.frame` on Apple Metal 3 Retina (`2429x1518` dynres 0.84, `macbook-coastal-high` & `macbook-into-the-ground-high`), evaluated with paired `ABBAABBA` interleaved prebundled servers, unquantized Dawn timestamps, and DVFS normalization (`gpu.water / gpu.resolve`) via `evaluateHillClimbGate`.

## Hill-Climbing Log (Kept & Reverted Hypotheses)

| Iter | Hypothesis | `macbook-coastal-high` (`gpu.water`) | `macbook-into-the-ground-high` (`gpu.water`) | Verdict |
| --- | --- | --- | --- | --- |
| **H1+H2** | Season `W_HAS_ICE` + 3-slice `near`/`mid`/`far` `setPipeline` split (`drawWaterLitSlices`) | `0.506 -> 0.522 ms` (`+3.16%`), norm `-0.24%` (overlap) | `0.424 -> 0.439 ms` (`+3.54%`), norm `-0.75%` (overlap) | **REVERTED** (`setPipeline` switches + 3x compiles erased shader gain) |
| **H3** | **Mesh LOD in `lit` (`#prepassMidIndexBuffer` stride-2 `32x32` for `midFine >= 260 m`, `#coarseIndexBuffer` stride-4 `16x16` for `midLitOnly >= 1800 m`, single pipeline) + `distM < 1800.0` SSR gate + `distM < 260.0` refract gate + deferred `depthDims`** | **`0.526 -> 0.468 ms` (`-11.04%`)**, norm **`0.6742 -> 0.6157` (`-8.70%`, `nonOverlap=true`)**, `gpu.prepass 0.929 -> 0.881 ms`, `gpu.frame 6.221 -> 5.908 ms` (`-5.03%`) | **`0.426 -> 0.339 ms` (`-20.63%`)**, norm **`0.6405 -> 0.5068` (`-20.87%`, `nonOverlap=true`)**, `gpu.frame 6.106 -> 6.006 ms` (`-1.63%`) | **KEPT** |
| **H4** | **H3 + `W_HAS_ICE` single-pipeline season specialization** (`prepareFrameUniforms` / `setSeasonLook`, `true` fallback for standalone callers; prunes second `sampleSmoothWaterReflection` call site & winter ice VGPRs across `vs`/`vsPrepass`/`fsPrepass`/`fs`) | **`0.530 -> 0.442 ms` (`-16.53%`, Q1..Q3 `[0.519,0.547]` vs `[0.439,0.446]`)**, norm **`0.6742 -> 0.6024` (`-10.64%`, `nonOverlap=true`)**, `gpu.prepass 0.930 -> 0.875 ms` (`-5.9%`), `gpu.frame 6.209 -> 5.901 ms` (`-4.97%`) | **`0.428 -> 0.343 ms` (`-19.86%`, Q1..Q3 `[0.424,0.431]` vs `[0.337,0.348]`)**, norm **`0.6485 -> 0.5104` (`-21.31%`, `nonOverlap=true`)**, `gpu.frame 5.946 -> 5.934 ms` | **KEPT** |

## Visual Parity & Verification

- **Apple Metal 3 Visual Parity (`pnpm --filter @arcward/tool-bench test:browser`):** **`17/17` passed** in `14.58 s` (baseline comparison: `ref-from-the-ridge 0.00%`, `ref-first-light 0.00%`, `ref-high-day 1.04%`, `ref-into-the-ground 0.34%`, `ref-into-the-star 0.00%`, `ref-long-dusk 0.01%`, `ref-under-the-plate 2.16%`).
- **Metal 3 Water Browser Tests (`vitest --project chromium-isolated src/water/pass.browser.test.ts`):** **`7/7` passed** (`sw=false`, `f16=true`, `0` GPU validation errors).
- **Unit & Reachability Tests (`vitest --project node src/water/ src/device/pipeline-constants.test.ts`):** **`6/6` files, `47/47` tests passed** (including `W_HAS_ICE` `SeasonLook` toggling + `mid` stride-2 `lit` draw assertions).
- **LOC ratchet:** `packages/render/src/water/pass.ts` trimmed to `<= 2409` allowlist cap (`shaders.ts` `~128 <= 600` LOC).
- **Final full uncached strict check:** Pending commit & `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`.
