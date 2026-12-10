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

## Verification

- **Off-GPU checks:**
  - `biome check packages/render/src/post/tonemap.test.ts packages/render/src/trees/impostors.test.ts`: `0` issues.
  - `tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
  - `vitest run --root packages/render --project node --repeats 10 src/post/tonemap.test.ts src/post/pass.test.ts src/trees/impostors.test.ts src/trees/lifecycle.test.ts`: **`4/4` files, `48/48` tests x10 PASS (`994 ms`)**.
  - `vitest run --root packages/render --project node`: **`294/294` files, `2043/2043` tests PASS (`6.04 s`)**.
  - `node tools/check/src/cli.ts`: **`17/17` repo checks PASS**.
- **Real Apple Metal 3 paired `pnpm bench` + full `pnpm check`:** Pending `[gpu-lock]` slot.
