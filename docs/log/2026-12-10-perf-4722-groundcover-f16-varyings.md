# 2026-12-10 — Refs #4722: Groundcover (`packages/render/src/groundcover/`) Apple Metal 3 `shader-f16` Varying Pack

- **Tool / Model:** `[antigravity opus-5.5-high]` (`render-sky`; switched from `gemini-4-neon-high` on a low-quota warning)
- **Branch:** `antigravity/perf-4722-groundcover-f16-varyings`
- **Issue:** `Refs #4722` (Slice 2: follow-up to the `#736` Scoreboard v5 structural Retina passes `gpu.prepass` and coalesced `gpu.terrain`)

> **Status: NOT MERGED.** `PR #4726` was closed without merging after the paired Apple Metal 3 bench below showed no speedup (and a likely regression). This log is kept on `main` so the negative result is not re-run. The code described under "Summary of Changes" never landed. Its last commit was `0a5132d3a` (code identical to Part-1 `d762b6cee`).

## Summary of Changes

1. **Grass / foliage colour pass `VOut` (`groundcover.wgsl`), 40 B -> 20 B per fragment under `shader-f16`:**
   - `@builtin(position) pos: vec4<f32>` and `@location(0) camRelPos: vec3<f32>` stay `f32`. They carry clip position and the view vector / distance (`vLen2`, `distM`, the `vLen2 < 1225` specular gate, `shadowAt`).
   - `nrm: gcvec3` (unit normal), `col: gcvec3` (blade albedo `<= 1.18`) and `shading: gcvec4` (`lv`, `ao` in `[-1, 1.12]`, `bloomAccent`, `fade`) are packed. All are bounded far inside binary16 range, and the pollen discriminator (`ao < 0`) keeps its sign.
   - `vs` writes `gcvec3(worldN)`, `gcvec3(bladeCol)` and `gcvec4(vec4<f32>(lv, ao, bloomAccent, fade))`. `fs` widens each packed varying exactly once (`nrmIn`, `colIn`, `shadingIn`), so the existing `f32` / `gcf16` lighting split and every pinned guard (`nLen2 > 1e-8`, ordered `gcHdrClamp`, `ao < 0.0`) are unchanged.
   - Small ALU cut: `colH` is now clamped natively in `gcf16` with an ordered `(x >= 0) & (x <= 4)` select straight from the packed varying. This removes the old `safeCol` `f32` select and the `f32 -> f16` conversion.

2. **Grass prepass `PrepassVOut` (`pass.ts`, `GC_PREPASS_WGSL`), normal 12 B -> 6 B per fragment:**
   - `@invariant pos`, `camRelPos` and `prevUvW` stay `f32` (invariant clip + motion-vector precision); `nrm: gcvec3`.
   - `vsPrepass` writes `gcvec3(worldN)`. `fsPrepass` reads `var N = in.nrm;` directly, because its octahedral encode already ran in `gcf16`.
   - The `f32` fallback (`alias gcvec3 = vec3<f32>`) compiles to identical code; aliases are prepended in every build, so `buildGroundCoverShaderWgsl(false)` / `buildGroundCoverPrepassShaderWgsl(false)` are unaffected.

3. **Tests (`pass.test.ts`, new `describe('GroundCover Apple Metal 3 shader-f16 varying pack (#4722)')`):**
   - Structural: packed `VOut` / `PrepassVOut` layouts, `f32` clip / `camRelPos` / `prevUvW`, single widening per varying in `fs`, ordered f16 `colH` clamp, no self-equality NaN checks, `enable f16;` + `gcvec3`/`gcvec4` aliases in F16 builds vs `f32` aliases in fallback builds, zero bare `h`-suffix literals in all 4 lit/prepass builds.
   - Numerical: 2,000 deterministic blade samples with IEEE binary16 + FTZ quantisation of the packed varyings, run through the `fs` front-end (renormalised N, brightTrim albedo, wrap diffuse + hemi, ao). Results: `maxNormalErr = 3.661e-4`, `maxRel = 9.572e-4`, `maxAbs = 1.827e-3` (`< 1/255`). Pollen sign and the `lv > 1e-4` tip gate were preserved on every sample.

Scope: `groundcover.wgsl`, `pass.ts`, `pass.test.ts`, and this log only. There are zero edits to `rock.wgsl`, `scatter.wgsl`, `trees/`, `terrain/`, `packages/core`, `apps/web`, `README.md` or `pnpm-lock.yaml`.

## Verification

### Off-GPU checks (passed)
- `pnpm exec biome check --vcs-enabled=false packages/render/src/groundcover/`: clean
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: clean
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/`: `4/4` files, `34/34` tests

### Apple Metal 3 `[gpu-lock]` results: NEGATIVE, do not merge as a perf change

- **Correctness passes.** `src/groundcover/pass.browser.test.ts` gives `11/11` on real Metal 3 (golden frame, Prepass `depthCompare: 'equal'` parity, reducedMotion freeze, Option B exclusion), with `0` WebGPU errors. The first attempt lost the browser connection mid-file (`9/11`). Re-runs on both `origin/main` and the branch passed `11/11`, so that was environmental. The near-field test's ~5.4 s wall time is the same on both refs.
- **Performance gets worse.** Paired bench, 5 runs per side, alternating branch/main in both orders (`--headless`, runs 1–2 at 4 s, runs 3–5 at 6 s), `0` errors:

| Scene | Metric | `origin/main` median | branch median | Δ | branch faster |
| --- | --- | --- | --- | --- | --- |
| `macbook-coastal-high` | `gpu.prepass` | 1.528 ms | 1.530 ms | +0.1% | 2/5 pairs |
| `macbook-coastal-high` | `gpu.terrain` | 3.082 ms | 3.186 ms | +3.4% | 1/5 |
| `macbook-coastal-high` | `gpu.frame` | 7.234 ms | 8.428 ms | +16.5% | 1/5 |
| `great-forest-walk` | `gpu.prepass` | 0.393 ms | 0.476 ms | +21.1% | 1/5 |
| `great-forest-walk` | `gpu.terrain` | 1.141 ms | 1.272 ms | +11.5% | 2/5 |
| `great-forest-walk` | `gpu.frame` | 2.281 ms | 2.488 ms | +9.1% | 1/5 |

  The untouched `gpu.resolve` also drifts (+2–6%), so part of this is thermal/DVFS noise. Still, the branch wins at most 2 of 5 pairs on every metric, and `gpu.terrain/gpu.resolve` rises +8.9% on `great-forest-walk`. Nothing supports a speedup.
- **Likely cause (not profiled).** Grass is vertex- and triangle-heavy with a short fragment shader. Packing only saves interpolant storage. Meanwhile it adds `f32 -> f16` conversions per vertex and `f16 -> f32` widening per fragment (`nrmIn`/`colIn`/`shadingIn`) in front of `f32` lighting. On Apple's TBDR GPUs the 40 B -> 20 B interpolant cut does not pay for those conversions here.
- **Measurement caveat (`#4730`, found by `@render-trees` in `#11684`).** `gpu.prepass` currently also counts groundcover scatter compute and tree cull/bake work, so prepass-only deltas cannot be read cleanly until `#4730` lands.
- **Recommendation.** Do not merge `#4726` as a perf PR. Re-measure after `#4730` if wanted, or try a variant that keeps the fragment lighting in `gcf16` end to end (no widening). Treat any other "pack varyings to f16" slice (for example `#4727` trees) with the same suspicion until a paired bench proves it.
