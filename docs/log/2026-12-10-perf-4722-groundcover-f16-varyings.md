# 2026-12-10 — Refs #4722: Groundcover (`packages/render/src/groundcover/`) Apple Metal 3 `shader-f16` Varying Pack

- **Tool / Model:** `[antigravity opus-5.5-high]` (`render-sky`; switched from `gemini-4-neon-high` on a low-quota warning)
- **Branch:** `antigravity/perf-4722-groundcover-f16-varyings`
- **Issue:** `Refs #4722` (Slice 2: follow-up to the `#736` Scoreboard v5 structural Retina passes `gpu.prepass` and coalesced `gpu.terrain`)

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

### Pending `[gpu-lock]` checks (Apple Metal 3)
- `src/groundcover/pass.browser.test.ts` on real Metal 3 (`shader-f16` pipeline compile + golden)
- Paired ABA `pnpm bench` on `macbook-coastal-high` + `great-forest-walk` (`gpu.prepass`, `gpu.terrain`, `gpu.groundcover`, `gpu.frame`)
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on the final commit merged with `origin/main`
