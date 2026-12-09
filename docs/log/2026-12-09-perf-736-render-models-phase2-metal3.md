# `render-sky` Session Log — `perf-736-render-models-phase2-metal3`

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-sky` worker)
- **Branch:** `antigravity/perf-736-render-models-phase2-metal3` (`Refs #736, #2280`)
- **Scope (`owns`):** `packages/render/src/models/{material/material.wgsl.ts,model.wgsl.ts,model.wgsl.test.ts,pass.ts,pass.test.ts}` and `docs/log/2026-12-09-perf-736-render-models-phase2-metal3.md`

## Root-Cause Metal 3 Profiling (`ModelPass`)

Using an isolated Vite + Playwright Chromium (`--channel=chromium`, `--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`) harness on real Apple Metal 3 with 400 close subdivided-cube instances (6–78 m) and 1,200 distant macro instances (105–385 m), paired slot-alternating ABBA timestamp queries (`n=16`–`18` per pair) plus `rgba16float` readback showed:

1. Close-up `ModelPass` GPU time (`~1.85 ms` prepass + `~2.10 ms` lit weathered `1440p`; `~0.92 ms` prepass + `~1.09 ms` lit pristine `1440p`) was dominated (~90%) by `mmFbm` / `mmNoise` inside `modelWearState()`, executing across both `fsPrepass` and `fs` on every fragment.
2. Both `modelRoughness` and `modelSurface` (and their macro counterparts) performed redundant `normalize(i.normal)` / `normalize(i.up)` (or `upLen2` / `inverseSqrt`) on unit normals/up vectors already normalized by `vs` / `preview.ts`.
3. `modelLit` computed Blinn-Phong specular (`pow(ndoth, shininess)`) before checking `shadowAt(in.camRelPos, N) > 0.0`, wasting specular ALU on shadowed pixels.
4. `ModelPass` compiled generic single-pipeline shaders even when `ModelMaterial` uniforms had zeroed weathering/dust/cover channels, and re-bound identical `vertexBuffer` / `indexBuffer` across consecutive LOD buckets of the same model.

## Changes Implemented

1. **`packages/render/src/models/material/material.wgsl.ts`:**
   - Added `override MM_HAS_STAIN: bool = true`, `MM_HAS_RUST: bool = true`, `MM_HAS_HEAVY: bool = true`, `MM_HAS_DUST: bool = true`, and `MM_HAS_COVER: bool = true` so `createRenderPipelineAsync` dead-code-eliminates inactive weathering/dust/cover stages per material mask.
   - Added `mmFbmBand(p, lo, hi)` 3-octave value FBM with exact interval early-exits (`weight 0.4667` / `0.2`) when upper octaves cannot cross `[lo, hi]`, used by `streakN`, `rustFbm`, `heavyN`, and `coverN` (`accLo` lower bound).
   - Removed redundant `normalize(i.normal)` / `normalize(i.up)` in `modelRoughness` and `modelSurface`, and gated inactive stage blends in `modelSurface`.
2. **`packages/render/src/models/model.wgsl.ts`:**
   - Replaced redundant `upLen2` / `inverseSqrt` in `modelSurfaceMacro` and `modelRoughnessMacro` with `let upFacing = dot(i.normal, i.up);`, and gated inactive macro weathering/dust/cover contributions.
   - Reordered `modelLit` so `shadowAt()` evaluates before specular and both diffuse and specular run inside `if (shadow > 0.0 && ndotl > 0.0 && sunVis > 0.0)`.
3. **`packages/render/src/models/pass.ts`:**
   - Computed a 5-bit material specialization mask (`#materialSpecMask`) in `#uploadMaterial()` from `wx` (`#materialData[40]`), `dustW` (`#materialData[47]`), and `coverPeak` (`#materialData[54]`).
   - Added non-blocking async pipeline specialization cache `#ensureSpec(mask)` (`#specPipes`, `#specPending`, fenced by `#initGen` & `#device`, cleared on `destroy()`), seamlessly falling back to baseline generic pipelines until ready, with zero steady-state per-frame allocations.
   - Added `#drawState` VB/IB deduplication across consecutive `#drawRange()` calls within a pass (`#drawScreen`, `#drawShadow`), reset per pass and in `destroy()`.
4. **`packages/render/src/models/model.wgsl.test.ts` & `packages/render/src/models/pass.test.ts`:**
   - Added Node unit tests pinning the `MM_HAS_*` overrides, `mmFbmBand`, `shadow > 0.0` light gating, `dot(i.normal, i.up)`, non-blocking mask specialization (`mask 0`, `amber-hollow`, `redwold`), and cross-LOD VB/IB bind deduplication.

## Rejected Variants (Ablation Findings)

- **`shader-f16` on `modelLit` / trim (`V2_f16_trims`, `V6_f16`):** Rejected after Metal 3 ablation showed precision drift (`maxAbs = 0.0039..0.0098`, `36k–320k` pixels `> 1e-3`) without beating the pure `f32` `V4_spec` wins.
- **Inner FBM channel-gating inside active weathering masks (`V5_inner`):** Rejected after Metal 3 ABBA regressed `close-weathered-1440p` lit fragment time (`+14.88%`, total `+0.98%`) due to nested branch/register pressure.

## Measured Results on Apple Metal 3 (`origin/main` vs `HEAD`)

Paired ABBA (`verify-models-final.mts`, `gpuErrors: []`, `n=16` ABBA pairs after warmup):

| Scene | `origin/main` Pre+Lit (ms) | `HEAD` Pre+Lit (ms) | Prepass Δ | Lit Δ | Total Δ | `selfCheck` Δ | `gt1Lsb` (`maxAbs`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `close-weathered-1440p` (`redwold`) | `2.0136 + 2.3952` | `1.5956 + 1.8157` | `-20.76%` | `-24.19%` | `-22.62%` | `+1.30%` | `0` (`0.0009766`) |
| `close-pristine-1440p` (`amber-hollow`) | `0.9234 + 1.0906` | `0.7715 + 0.9481` | `-16.45%` | `-13.07%` | `-14.62%` | `+0.01%` | `0` (`0.0009766`) |
| `close-wrecked-1440p` (`blue-shelf`) | `1.9231 + 2.1061` | `1.8121 + 2.0714` | `-5.77%` | `-1.65%` | `-3.62%` | `+2.40%` | `0` (`0.0009766`) |
| `distant-macro-1440p` (`redwold`) | `0.1381 + 0.1542` | `0.1387 + 0.1563` | `+0.42%` | `+1.32%` | `+0.90%` | `-1.72%` | `0` (`0.0004883`) |
| `close-weathered-1080p` (`redwold`) | `1.0764 + 1.2145` | `0.9254 + 1.0526` | `-14.04%` | `-13.33%` | `-13.66%` | `-0.42%` | `0` (`0.0009766`) |
| `close-pristine-1080p` (`amber-hollow`) | `0.5403 + 0.6328` | `0.4477 + 0.5534` | `-17.14%` | `-12.56%` | `-14.67%` | `-0.48%` | `0` (`0.001953`) |

*(Note: In Round 8 paired ABBA on `close-weathered-1440p` with `-0.30%` selfCheck, the steady-state delta was `-13.14%` pre / `-16.04%` lit / `-14.70%` total, `1.8562 + 2.1568 -> 1.6124 + 1.8108 ms`.)*

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/`: `2` passed, `1` skipped (`screenshots.browser.test.ts` interactive script); `pass.browser.test.ts` `10/10` PASS (CPU prepare `0.080 ms` median), `material.browser.test.ts` `3/3` PASS on Apple Metal 3.
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`: `8/8` files (`63/63` tests) PASS.
- `pnpm exec biome check packages/render/src/models/ docs/log/2026-12-09-perf-736-render-models-phase2-metal3.md`: PASS (`0` errors/warnings).
- `pnpm --filter @arcward/render run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.
