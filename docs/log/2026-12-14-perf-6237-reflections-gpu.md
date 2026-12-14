# 2026-12-14 — Wave-split `csResolveChecker` & eliminate `skipQy` stores (`#6237`)

- **Issue:** `#6237` (`Closes #6237`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-6237-reflections-gpu`

## Root Cause

At hero resolutions (`reflW >= 1920`, e.g., `2560x1440` and `2429x1518`), `csWaterSsrChecker` traces 50% of `rawTex` in an alternating checkerboard and previously wrote `vec4<f32>(0.0)` to every skipped texel `skipQy` so `csResolveQuarter` could safely sample all 4 axial `curTex` neighbors without reading stale opposite-parity texels:

1. Writing `skipQy` zeroes issued 50% redundant `rawOut` storage-texture writes in `csWaterSsrChecker`.
2. `csResolveQuarter` ran identically for traced and skipped texels: traced texels loaded 4 guaranteed-zero axial `curTex` neighbors and issued 4 bilinear `prevTex` samples only to clamp `prev.rgb` to `[cur.rgb, cur.rgb]`, while skipped texels loaded `curTex[qx, qy]` unnecessarily.
3. Attempting per-pixel `if (checkerInterior)` / `if (!anyNeighbor)` branches inside `csResolveQuarter` (`v1`, tested and reverted) caused 50/50 SIMD wave divergence across adjacent checkerboard lanes on Apple Metal 3, and collapsing `traceSsr`'s unrolled 4-wide `hizMip1` loop regressed `hero` latency. Pairing `(T, S)` per thread inside `(8, 4, 1)` also regressed open-ocean throughput due to doubled VGPR pressure.

## Fix

- **`packages/render/src/reflections/ssr-resolve-checker-wgsl.ts` & `ssr-resolve-wgsl.ts`:**
  - Extracted `SSR_RESOLVE_CHECKER_WGSL` (`@compute @workgroup_size(8, 8, 1) fn csResolveChecker`, concatenated into `buildSsrResolveWgsl` for both `f32` and `shader-f16` variants), leaving `csResolveQuarter` untouched for `mode === 1` (`640 <= reflW < 1920`) and `traceSsr` untouched in `ssr.wgsl`.
  - Organized the `8x8` workgroup into two wave-uniform 32-lane Metal SIMD waves via `rowParity = ((lid.x ^ parity) & 1u) ^ (lid.y >> 2u)` and `qy = ty * 8u + (lid.y & 3u) * 2u + rowParity`:
    - **Wave 0 (`lid.y < 4u`):** exclusively traced texels (`1` `curTex` load, `0` neighbor loads, `1` `prevTex` center fetch for temporal confidence blend, masked `waterSurface` check via `textureGather` when `!allWater`).
    - **Wave 1 (`lid.y >= 4u`):** exclusively skipped texels (`0` self loads from `curTex`, strict boundary checks `iqx > 0`, `iqx < curMax.x`, `iqy > 0`, `iqy < curMax.y` so boundary clamping never touches stale opposite-parity `curTex` texels, and 4-tap neighbor reconstruction + temporal reprojection).
- **`packages/render/src/reflections/ssr.wgsl` (`csWaterSsrChecker`):**
  - Removed the `skipQy` `textureStore(rawOut, ..., vec4<f32>(0.0))` writes (`csResolveChecker` Wave 1 never reads skipped `curTex` texels).
- **`packages/render/src/reflections/ssr.ts`:**
  - Built `#resolveCheckerPipe` (`entryPoint: 'csResolveChecker'`) inside `buildResolvePipelines` (with `f16 -> f32` fallback), encoded `ResolveParams.quarterTrace` as `2 + ((safeFrameIdx >> 2) & 1)` (`2` or `3`) when `checkerTrace` is active, and dispatched `#resolveCheckerPipe` in `encodeIntoPass`.
- **`packages/render/src/reflections/ssr.test.ts` & `pass.test.ts`:**
  - Added WGSL structure checks for `csResolveChecker`, wave split (`lid.y < 4u`), strict bounds-checked Wave 1 neighbor loads, removal of `skipQy` in `csWaterSsrChecker`, and `ResolveParams.quarterTrace` `0` / `1` / `2` / `3` encoding tests.

## Verification

### 1. Apple Metal 3 Unquantized `ABBA` (`workbench/reflections.html`, `2560x1440` `high`, `--enable-dawn-features=disable_timestamp_query_quantization`)

Interleaved `A1 -> B1 -> B2 -> A2` against `origin/main` (`d9f90da74`, `gpu.gbuf` DVFS-normalized `norm = refl / gbuf`):

| Scene (`2560x1440` `high`) | `A1` (`refl / norm`) | `B1` (`refl / norm`) | `B2` (`refl / norm`) | `A2` (`refl / norm`) | Mean Raw Delta | Mean Norm Delta (`/ gbuf`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ref-first-light` | `0.6880 / 0.2407` | `0.6698 / 0.2294` | `0.6784 / 0.2334` | `0.6928 / 0.2406` | `0.6904 -> 0.6741 ms` (`-2.36%`) | `0.2407 -> 0.2314` (`-3.84%`, `4/4` non-overlap) |
| `into-the-star` | `0.6871 / 0.2375` | `0.6696 / 0.2286` | `0.6751 / 0.2334` | `0.7646 / 0.2650` | `0.7259 -> 0.6724 ms` (`-7.37%`) | `0.2513 -> 0.2310` (`-8.06%`, `4/4` non-overlap) |
| `wet-shore` | `0.4900* / 0.3980` | `0.9941 / 0.3390` | `1.0054 / 0.3468` | `1.0521 / 0.3636` | `1.0521 -> 0.9998 ms` (`-4.97%` vs `A2`) | `0.3808 -> 0.3429` (`-9.95%`, `4/4` non-overlap) |

*(In `A1` `wet-shore`, `gpu.gbuf` ran at boosted clock `1.2314 ms` vs `~2.90 ms` steady state; DVFS-normalized ratio `0.3980` still sits cleanly above every `B` run `0.3390` / `0.3468`.)*

### 2. Visual Parity (`1920x1080` `render-reflections.ts` `A` vs `B` screenshots)

Canvas pixel comparison across all 7 `1920x1080` checker-mode captures (`ref-first-light-off`, `ref-first-light-on`, `ref-first-light-probe`, `ref-first-light-split`, `into-the-star-on`, `flat-mirror-on`, `wet-shore-on`): **`meanΔ = 0.000`, `changed(>8/255) = 0.000%`** across all 7 captures (`0` GPU/console errors).

*(Note: `tools/bench/visual/visual.test.ts` passed `16/17` views; the single `320x180` non-checker failure on `ref-under-the-plate` (`3.66%` vs `2.5%` threshold) also reproduces on `origin/main@0f1db9436` (`3.76%`).)*

### 3. Tests & Strict Check

- `@arcward/render` Node reflections suite (`vitest run --project node src/reflections/`) and Browser reflections suite (`vitest run --project chromium-isolated src/reflections/`) run on final code.
- Final `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` recorded on the pushed PR head commit.
