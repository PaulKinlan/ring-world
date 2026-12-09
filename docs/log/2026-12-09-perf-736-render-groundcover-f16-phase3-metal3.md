# 2026-12-09 — GroundCoverPass Phase 3 Metal 3 Profiling & Prepass Wind Folding (`Refs #736, #2280, #794`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-groundcover-f16-phase3-metal3`
- **Scope (`owns`):** `packages/render/src/groundcover/pass.ts`, `packages/render/src/groundcover/pass.test.ts`, `docs/log/2026-12-09-perf-736-render-groundcover-f16-phase3-metal3.md` (zero edits to `cell.ts`, `wasm/*`, `index.ts`, `public.ts`, `packages/core`, lockfiles, or workflows).

## Summary

Executed 6 rounds of clock-locked Metal 3 `ABBA` + pixel-parity (`col`, `normalRoughness`) ablations across `2560x1440` high-quality (`walk_1440_high` 9,023 clumps / 217 rocks, `micro_shore_1440_high` 9,077 clumps / 314 rocks, `overview_1440_high` 9,167 clumps / 215 rocks) and `1920x1080` low-quality (`walk_1080_low` 1,890 clumps / 26 rocks) with coalesced `PrepassPass` + `sharedColorPass` passes and a 60-frame GPU P-state warmup.

### Key Empirical Findings on Apple Metal 3

1. **Bottleneck Breakdown (`X_trivFS` R2 + `X_noSharedWind`/`X_noLocalWind`/`X_noRock` R5):**
   - `GroundCoverPass` (`~0.64–0.67 ms` @ `1440p high`, `~0.19–0.21 ms` @ `1080p low`) is **~88% vertex-shader + geometry/rasterization bound** (`cull` = `0.025 ms`, `pre` = `0.280–0.284 ms`, `lit` = `0.335–0.359 ms`).
   - Replacing all 4 fragment shaders (`fs`, `fsPrepass`, `fsRock`, `fsRockPrepass`) with trivial constants (`X_trivFS`) dropped `pre` by only `-2.24%` (`0.2796 -> 0.2733 ms`) and `lit` by `-16.35%` (`0.3348 -> 0.2801 ms`, `-9.53%` total).
   - Removing `wind.wgsl` (`windAt` + `windBladeDisplacement`, `X_noSharedWind`) dropped `walk_1440_high` by `-6.21%` (`pre -11.29%`, `lit -2.75%`) and `overview_1440_high` by `-1.37%`. Removing `params.wind` trig (`X_noLocalWind`) dropped `walk_1440_high` by `-1.59%`. Removing rocks (`X_noRock`) dropped `micro_shore_1440_high` by `-4.03%` and was neutral (`+0.31%`) on `walk_1440_high`.

2. **Kept Change — `gcWindDispDual` (`O1_prepass_windFold`, `0` bit diffs / `0` `gt1e3`):**
   - Previously `vsPrepass` in `GC_PREPASS_WGSL` called `windBladeDisplacementFromSample` twice when `evalPrevWind` was active (`<= 28 m`), redundantly recomputing `speed`, `dir`, `perp`, `windWrapPeriod2(worldPos)`, `spatialWave`, `meanSpeed`, `freqs`, `leanAmp`, `oscAmp`, `scaleH`, and `zClamp`.
   - `gcWindDispDual` evaluates `windAt` once and shares all invariant wind terms across current and previous frame motion displacement inside `vsPrepass` (`pass.ts`).
   - Metal 3 `ABBA` (`selfCheck -0.04%`):
     - `walk_1440_high`: `0.6723 -> 0.6713 ms` (`-0.14%` tot, `-0.13%` pre, `bitDiffs = 0`, `gt1e3 = 0`, `nans = 0`, `nrByteDiffs = 0`)
     - `micro_shore_1440_high`: `0.6572 -> 0.6652 ms` (`+1.21%` med / `-0.35%` paired, `-0.28%` pre, `bitDiffs = 0`, `gt1e3 = 0`, `nrByteDiffs = 0`)
     - `overview_1440_high`: `0.7256 -> 0.7040 ms` (`-2.98%` tot / `-3.02%` paired, `-0.18%` pre, `bitDiffs = 0`, `gt1e3 = 0`, `nrByteDiffs = 0`)
     - `walk_1080_low`: `0.2067 -> 0.2027 ms` (`-1.94%` tot / `-1.30%` paired, `-1.45%` pre, `bitDiffs = 0`, `gt1e3 = 0`, `nrByteDiffs = 0`)

3. **Empirically Rejected Candidates (Preserved Parity & No Regressions):**
   - **Fragment `shader-f16` (`R1` `G1..G4` and `R6` `F16_fs_safe` / `F16_vs_fs_safe`):** Even with `diffuse` + final `color` accumulator kept in `f32`, `f16` normal/sun dot products amplified by `sunCol * 2.15` caused `6,890–29,472` `gt1e3` errors (up to `0.0044–0.0049` maxAbs in `F16_fs_safe`/`F16_vs_fs_safe`), yielded `< 1%` lit delta inside noise (`-0.38%..-1.23%`), and regressed `prepass` by `+1.61%..+3.34%` when applied to `vsPrepass`/`PrepassVOut`. Not adopted.
   - **Per-clump `windAt` in `scatter.wgsl` (`R3` `P2_clumpWind_aux`, `R4` `P3_clumpWind_slim`):** Saved `-6.0%..-8.1%` (`walk_1440_high`) and `-7.6%..-11.3%` (`micro_shore_1440_high`), but sampling `windAt(clumpRootSU)` instead of `windAt(bladeSU)` (`~0.13 m` offset across `1 m` wind lattice cells) shifted subpixel blade silhouettes (`1,578–13,231` `gt1e3` pixels, `maxAbs = 1.0`). Rejected due to parity bar.
   - **Per-clump exact `terrainLocalN` + `rockAux` (`R3` `P1_exact_aux`):** `0` `gt1e3`, no speedup (`+0.83%` walk, `-1.51%` shore, `+1.38%` overview).
   - **Compute header `outWindHeader` (`R4` `P4_zeroDiff_header`):** `0` `bitDiffs`, slower on Metal 3 (`+0.94%` walk, `+1.74%` overview) from per-vertex storage read latency vs uniform ALU.
   - **Per-blade compute `bladePrep` (`R5` `B1_bladePrep_exact`):** Writing/reading `80 B` per blade across `csSetup` + `csPrep` added `+0.0185 ms` compute cost and regressed `walk_1080_low` (`+1.70%` tot) and `walk_1440_high` lit (`+1.82%`), netting only `-1.15%` on `walk_1440_high`.

## Verification (Head)

- `pnpm exec biome check packages/render/src/groundcover/ docs/log/2026-12-09-perf-736-render-groundcover-f16-phase3-metal3.md` — PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/` — `4/4` files, `26/26` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts src/frame/hifi.browser.test.ts` (Metal 3) — `2/2` files, `14/14` tests PASS (`1080p high` micro `gpu.groundcover p50=0.3460 ms, p95=0.3629 ms`)
- `node --experimental-strip-types tools/bench/gpu-checks/render-ground-cover.ts --headless --seconds=6 --no-video --no-shots` (Apple Metal 3) — PASS (`0` errors; `1280x720 low p50=0.384 ms <= 1.00 ms` budget, `1920x1080 low p50=0.622 ms`, `1280x720 high p50=0.553 ms`, `1920x1080 high p50=0.765 ms`, speed cutoff `0` cells @ `75.0 m/s`)
- `node --experimental-strip-types tools/check/src/cli.ts` — PASS (`repo checks passed`)
- `pnpm --filter @arcward/web run build` — PASS (`1464` modules built)
