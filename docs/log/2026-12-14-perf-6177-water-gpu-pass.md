# 2026-12-14 — Cut vertex & fragment GPU bottleneck in `gpu.water` (`Closes #6177`)

- **Branch:** `antigravity/perf-6177-water-gpu-pass` (base: `origin/main` `782a01b9d`)
- **Author:** `[antigravity render-taa gemini-4-hydrogen]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-14-perf-6177-water-gpu-pass.md`

## Problem & Baseline

Live Apple Metal 3 profile (`origin/main` at `d7e8adff8` / `782a01b9d`):
- `macbook-coastal-high` (`2429x1518`): `gpu.water` p50 `0.56 ms` / p95 `0.69 ms`
- `macbook-coastal-low` (`1367x854`, `3.16x` fewer pixels, no SSR/`sceneCopy`): `gpu.water` p50 `0.49 ms` / p95 `0.87 ms`
- `great-noon-walk` (`1280x720`, `4.0x` fewer pixels): `gpu.water` p50 `0.53 ms` / p95 `0.96 ms`

Despite `3.16x`–`4.0x` fewer pixels and no `SSR`/`sceneCopy` on `low`, `gpu.water` barely drops (`0.56 -> 0.49 ms`), pointing to:
1. Identical mesh LOD thresholds on `low` and `high` (`65x65` `8,704`-tri grid out to `260 m` mixed / `96 m` open water, `32x32` `2,304`-tri out to `1800 m`, no `8x8` `192`-tri far-water tier) plus duplicate `coarseIndexBuffer` draws when both `midLitCount > 0` and `coarseCount > 0`.
2. Unscaled fragment shading on `low` (`W_IS_HERO = false`): full 2–3 octave macro swell (`evaluateMacroSwell`), `110 m` micro-ripple & `260 m` `capGlint` cutoffs, 2nd GGX `sparkle` lobe, and 2-tap shoreline `shorePatch` + `shoreLace` + `sin()` foam out to `5.52 km`.
3. Shared vertex/fragment ALU waste: `depthM * minAbs < 5.6` runs `exp2` even when grazing `optDepth * minAbs >= 5.6`, `computeWaterVert` runs `sqrt(flow)` on still water and `smoothstep` on zero `crest`.

## Plan & Measurements

- Implementing 4-tier mesh LOD (`65x65` / `32x32` / `16x16` / `8x8`), low-tier LOD scaling, and `W_IS_HERO` / distance specializations in `packages/render/src/water/{pass.ts,shaders.ts,water.wgsl}`.
- Stage 1 `pnpm check --strict --browser=none` and Stage 2 live Metal 3 ABBA verification pending.
