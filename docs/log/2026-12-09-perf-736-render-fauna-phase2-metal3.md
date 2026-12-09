# FaunaPass Phase 2 Apple Metal 3 Optimization (`#736`, `#2280`)

**Tool & model:** `[antigravity hydrogen-l-tf-high]`  
**Branch:** `antigravity/perf-736-render-fauna-phase2-metal3`  
**Scope:** `packages/render/src/fauna/{fauna.wgsl,pass.ts,fauna.test.ts,pass.browser.test.ts}` + `docs/log/2026-12-09-perf-736-render-fauna-phase2-metal3.md`

## What I Did

Profiled `FaunaPass` (`fauna.wgsl`, `pass.ts`) on real headless Chrome Apple Metal 3 (`1920x1080` and `2560x1440`, up to `2,048` batched / `1,128` drawn instances across all 5 procedural body plans) using interleaved ABBA timestamp queries (`N_PER_CB = 12`, `ROUNDS = 16..20`, `8` warmup batches) and `rgba16float` pixel-by-pixel parity comparisons, including active `r32uint` GTAO `ambientAt()` sampling.

### Ablations & Rejected Experiments (Apple Metal 3)
1. **Per-plan pipeline specialization (`override FAUNA_PLAN_OVERRIDE`):** Ablated in Rounds 1 & 3 (`v1_spec`, `v6_spec`). On Metal 3 at `517..1,128` instances, switching across 5 pipelines per frame was `+0.4..+1.1%` slower than keeping 1 shared pipeline (`v6_spec`: `-8.73%` / `-8.77%` vs single-pipeline `v5_hemi`: `-9.82%` / `-9.48%`). Rejected per ABBA rule.
2. **`f16` local animation (`v5_anim_f16`) & `float16x4` vertex buffer (`v7_vf16`):** Ablated in Rounds 2 & 3. Putting `animateLocalPos` or vertex coordinates in `f16` caused silhouette/edge diffs (`gt1e3 = 438..1,060`, `maxAbs = 1.287781`) without beating `f32` vertices. Rejected.
3. **`f16` direct star-light multiplication (`v2_f16` / `v5_packed_f16`):** Caused `1..8` pixels with `maxAbs = 0.001953` (`> 1e-3`). Rejected in favor of keeping direct star light in `f32` (`v5_hemi`), which achieved `0` `gt1e3` diffs (`maxAbs = 0.000977`, `<= 1` `rgba16float` LSB).

### Landed Optimizations
1. **Conditional `shader-f16` packed `VOut` & indirect shading (`packages/render/src/fauna/pass.ts`, `fauna.wgsl`):**
   - Added `buildFaunaShaderWgsl(useF16 = false)` prepending `enable f16;` and `ff16`/`fvec2..fvec4` aliases when `device.features.has('shader-f16')` is true (`FAUNA_SHADER_WGSL` keeps `f32` aliases for SwiftShader / non-`f16` fallback).
   - Shrunk `VOut` from 4 locations (`44 B`: `worldNormal`, `camRelPos`, `albedo`, `matMeta`) to 3 locations (`28 B`: `normRough: fvec4`, `camRelPos: vec3<f32>`, `albedoGlow: fvec4`), cutting Apple TBDR interpolator traffic (~9–11% win on Metal 3).
   - Kept `camRelPos`, `distM`, `ambientAt`, `shadowAt`, and `direct` star lighting in `f32`, and evaluated `N`/`V`/`L`/hemisphere ambient/fresnel rim/emissive in `ff16`/`fvec3`.
2. **Vertex algebraic & branch trims (`packages/render/src/fauna/fauna.wgsl`):**
   - Replaced per-vertex `length()` + `smoothstep()` with `approxDistSq` bounds (`distFade = 0.0` for `approxDistSq >= drawDist^2`, skipping `sqrt()` + `smoothstep()` across the culled exterior and inner `88%` sphere).
   - Replaced `worldDs / max(1000.0, frame.ring.x)` division with `invR = 1.0 / max(1000.0, frame.ring.x); let theta = worldDs * invR;`.
   - Removed redundant `sqrt(nLenSq)` and `sqrt(sunLenSq)` before `inverseSqrt` by guarding `nLenSq > 1e-12` and `sunLenSq > 1e-12` directly.
3. **Tests (`packages/render/src/fauna/fauna.test.ts`, `pass.browser.test.ts`):**
   - Updated WGSL guard assertions for `sunLenSq > 1e-12`, `nLenSq > 1e-12`, `approxDistSq`, `invR`, `normRough: fvec4`, and `albedoGlow: fvec4`, and added `buildFaunaShaderWgsl(true)` vs `FAUNA_SHADER_WGSL` (`f32`) plus `FaunaPass.init()` `shader-f16` feature tests.
   - Updated standalone Metal 3 test in `pass.browser.test.ts` to request optional `shader-f16` when supported by the adapter.

## Measurements (Real Apple Metal 3)

### Interleaved ABBA & `rgba16float` Parity (`origin/main` vs `HEAD`, `verify-fauna-final.mjs`)
- Adapter: `apple metal-3`, `hasF16: true`, `hasTs: true`, `errors: []`, `N_PER_CB = 12`, `ROUNDS = 20`.

| Scene | `v0_main` (ms) | `v0_dup` (ms) | `v_head_f32` (ms) | `v_head_f16` (ms) | `f32` `bitDiffs` / `maxAbs` | `f16` `gt1e3` / `maxAbs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `1080p_512` (`264` drawn) | `0.0155` | `0.0155` (`-0.20%`) | `0.0152` (`-1.79%`) | `0.0137` (**`-11.27%`**) | `0` / `0` | `0` / `0.000977` |
| `1440p_1024` (`517` drawn) | `0.0253` | `0.0254` (`+0.54%`) | `0.0251` (`-0.56%`) | `0.0227` (**`-9.94%`**) | `0` / `0` | `0` / `0.000977` |
| `1440p_dense_2048` (`1,128` drawn) | `0.0569` | `0.0569` (`+0.01%`) | `0.0566` (`-0.52%`) | `0.0509` (**`-10.58%`**) | `0` / `0` | `0` / `0.000977` |
| `1440p_dense_ambient` (`1,128` drawn, `r32uint` GTAO) | `0.0569` | `0.0573` (`+0.54%`) | `0.0570` (`+0.04%`) | `0.0512` (**`-10.18%`**) | `0` / `0` | `0` / `0.000977` |

### Standalone & E2E Browser Tests (`chromium-isolated` Apple Metal 3)
- `src/fauna/pass.browser.test.ts` (`2/2` PASS, `2.60 s`):
  - `512 fauna render.frame CPU`: `0.2150 ms` (`normalised = 0.2150 ms`, `drawn = 269`, `calls = 5`)
  - `gpu.fauna laptop (1920x1080, drawn=264, calls=5)`: `p50 = 0.0427 ms`, `p95 = 0.0488 ms`, `max = 0.0488 ms` (`n = 16`)
  - `gpu.fauna hero (2560x1440, drawn=517, calls=5)`: `p50 = 0.0712 ms`, `p95 = 0.6144 ms`, `max = 0.6144 ms` (`n = 16`)

## Checks
- `npx biome check packages/render/src/fauna/`: PASS
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/fauna/`: `2/2` files, `12/12` tests PASS (`1.30 s`)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/fauna/pass.browser.test.ts`: `1/1` file, `2/2` tests PASS (`2.60 s`)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
