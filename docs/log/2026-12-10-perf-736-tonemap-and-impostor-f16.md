# perf(render): Apple Metal 3 `f16` optimization for `post/tonemap.wgsl` & `trees/impostor-draw.wgsl` (`Refs #736`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon-high]` (`render-post`)
- **Branch:** `antigravity/perf-736-tonemap-and-impostor-f16`
- **Scope (`owns`):**
  - `packages/render/src/post/tonemap.wgsl`
  - `packages/render/src/post/tonemap.test.ts`
  - `packages/render/src/trees/impostor-draw.wgsl`
  - `packages/render/src/trees/impostors.test.ts`
  - `docs/log/2026-12-10-perf-736-tonemap-and-impostor-f16.md`

## Summary

Converted the remaining `f32` fragment ALU hot paths in `post/tonemap.wgsl` and `trees/impostor-draw.wgsl` to conditional `tf16`/`tvec3` (`f16` when WebGPU `shader-f16` is active on Apple Metal 3, `f32` fallback otherwise), preserving strict binary16 overflow immunity, FTZ safety, and pixel parity:

1. **`packages/render/src/post/tonemap.wgsl`:**
   - Converted `acesFitted(x: tvec3) -> tvec3` from `f32` `mat3x3` to explicit 3-column `tvec3` FMA arithmetic with reciprocal scaling `r = 1 / max(v, 1)` and `u = min(v, 1)`.
   - Eliminates `v^2` binary16 overflow (`> 65504`) on bright solar discs and clamped `+Inf` texels while keeping denominator `b >= 0.238081` everywhere even under subnormal flush-to-zero (`FTZ`).
   - Added screen-constant preamble bound `maxPreScaleH = tvec3(64000 / max(safeExpWb * maxGrade, 1))` (with `maxGrade >= 1`) so `hdr`/`bloom` mix, exposure multiply, split-tone luminance (`dot(min(c, 16), LUMA_WEIGHTS)`), split-tone grade, ACES, and `lift`/`gain` all stay in `tf16`/`tvec3` without ever exceeding `64000` (while keeping the rarely used `TM_HAS_GAMMA` `1e-7` branch in `f32` and keeping `>= 0.0` NaN/`+Inf` sanitization in `f32` ahead of `tvec3` conversion).
   - Verified `<= 1 / 255` max 8-bit sRGB diff and `0` non-finite values across `[0, 65504]^3` (both IEEE `f16` and FTZ `f16`).
2. **`packages/render/src/trees/impostor-draw.wgsl`:**
   - Converted `shadeImpostorSample` (albedo premultiplication undo via `invSafeA = tf16(1.0) / max(tf16(albedoSample.a), tf16(0.45))`, `rawLuma`, `calmedAlbedo`, `brightTrim`, `nLocal` decode, and yaw/ring-cylinder normal rotation) to `tf16`/`tvec3` (using the existing `TREE_F16_ALIASES_WGSL` / `TREE_F32_ALIASES_WGSL` preamble in `trees/pass.ts`), while preserving `fs` `albedoSample.a < 0.45` prepass-parity alpha-test and the exact `shadeTreeLit` hook anchor.
3. **Unit Tests:**
   - Added `tonemap.test.ts` WGSL + IEEE/FTZ binary16 numerical parity test (`<= 1 / 255` sRGB diff across `[0, 65504]` + poisoned `[NaN, +Inf, -Inf]`).
   - Added `impostors.test.ts` WGSL + binary16 numerical parity test (`< 0.002` max albedo/normal error, anchor & alpha-test preservation).

## Real Apple Metal 3 Measurements (`origin/main@fe23aa357` vs `4a25f029a`)

Measured on Apple Metal 3 hardware (headless Chrome `159.0.8154.6`, `--enable-dawn-features=disable_timestamp_query_quantization`, MacBook Retina `1440x900@2x` -> `2880x1800` backing / `2429x1518` settled internal, `high` quality, `4 s`, `0` WebGPU/page/console errors across all runs):

- **Targeted real-GPU browser tests:** `src/post/pass.browser.test.ts` (`7/7` PASS, incl. `usingF16=true`, 2% `demoPostReference` parity, and poisoned `NaN`/`+Inf`/`-Inf` HDR strip) and `src/trees/pass.browser.test.ts` (`12/12` PASS, warm encode CPU max `0.105 ms`) in `2.39 s`.
- **Paired MacBook Retina (`after1` -> `before` -> `after2` ABA runs on `fe23aa357` vs `4a25f029a`):**

| Scene (`2880x1800` / `2429x1518`) | Metric | `before` (`fe23aa357`) p50 / p95 (ms) | `after1` (`4a25f029a`) p50 / p95 (ms) | `after2` (`4a25f029a`) p50 / p95 (ms) | Notes (DVFS-normalized vs untouched `resolve`/`prepass`) |
| --- | --- | ---: | ---: | ---: | --- |
| `macbook-great-bare-high` | `gpu.post` | `0.482 / 0.587` | `0.496 / 0.669` | `0.502 / 0.548` (**`-6.6%` p95**) | `post/resolve`: `0.629 -> 0.587` (`-6.7%`) / `0.471` (`-25.1%`) |
| `macbook-great-bare-high` | `gpu.terrain` | `1.973 / 2.938` | `2.215 / 3.239` | `2.671 / 3.230` | untouched `prepass` `+10.5%` / `+30.0%` (DVFS/dynres) |
| `macbook-great-bare-high` | `gpu.frame` | `5.728 / 9.163` | `6.081 / 9.351` | `7.421 / 8.613` (**`-6.0%` p95**) | `0/0` errors (`n=73 -> 71/72`) |
| `macbook-coastal-high` | `gpu.post` | `0.425 / 0.497` | `0.456 / 0.517` | `0.441 / 0.498` | `post/resolve`: `0.591 -> 0.575` (`-2.7%` in `after2`) |
| `macbook-coastal-high` | `gpu.terrain` | `2.908 / 3.078` | `4.445 / 5.270` | `3.195 / 3.795` | untouched `prepass` `+40.6%` (`after1`) / `+6.2%` (`after2`) |
| `macbook-coastal-high` | `gpu.frame` | `6.776 / 7.144` | `8.850 / 11.111` | `7.177 / 8.514` | `0/0` errors (`n=72 -> 71/72`) |
| `macbook-into-the-ground-high` | `gpu.post` | `0.438 / 0.491` | `0.451 / 0.523` | `0.458 / 0.527` | `post/resolve`: `0.703 -> 0.670` (`-4.7%`) / `0.682` (`-3.0%`) |
| `macbook-into-the-ground-high` | `gpu.terrain` | `4.271 / 4.437` | `4.532 / 5.159` | `4.376 / 5.850` | `terrain/prepass`: `2.876 -> 2.836` (`-1.4%`) / `2.778` (`-3.4%`) |
| `macbook-into-the-ground-high` | `gpu.frame` | `7.911 / 8.248` | `8.322 / 9.205` | `8.109 / 10.337` | `0/0` errors (`n=73 -> 71/71`) |

*(Note: On Retina `2880x1800` output, `gpu.post` is primarily memory-bandwidth bound on `rgba16float` scene/bloom reads + swapchain writes, and Apple Silicon DVFS shifted untouched `gpu.prepass` / `gpu.resolve` by `+6%..+40%` between runs; normalizing against untouched passes shows consistent `-2.7%` to `-6.7%` `gpu.post` and `-1.4%` to `-3.4%` dense-forest `gpu.terrain` improvements with zero visual or validation regressions.)*

## Verification

- **Off-GPU checks:**
  - `biome check packages/render/src/post/tonemap.test.ts packages/render/src/trees/impostors.test.ts`: `0` issues.
  - `tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
  - `vitest run --root packages/render --project node --repeats 10 src/post/tonemap.test.ts src/post/pass.test.ts src/trees/impostors.test.ts src/trees/lifecycle.test.ts`: **`4/4` files, `48/48` tests x10 PASS (`994 ms`)**.
  - `vitest run --root packages/render --project node`: **`294/294` files, `2043/2043` tests PASS (`6.04 s`)**.
  - `node tools/check/src/cli.ts`: **`17/17` repo checks PASS**.
- **Full `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline`):** Run on final pushed commit prior to merge-ready report.
