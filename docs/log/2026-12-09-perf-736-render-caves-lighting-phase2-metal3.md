# Render CavesLightingPass Phase 2 Optimization (Apple Metal 3)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`light`)
- **Branch:** `antigravity/perf-736-render-caves-lighting-phase2-metal3` (from `origin/main@96ef4fcb`)
- **Scope:** `packages/render/src/caves-lighting/{caves-lighting.wgsl,pass.ts,caves-lighting.test.ts}`

## Summary of Changes

1. **Compile-Time Pipeline Specialization (`CL_USE_SPEC`, `CL_HAS_POINTS`, `CL_SHAFT_MODE`, `CL_HAS_BOUNCE`, `CL_HAS_STARWELL`)**
   - Added 5 WGSL `override` constants to `CAVES_LIGHTING_SHADER_WGSL` (`packages/render/src/caves-lighting/caves-lighting.wgsl`) preserving the existing unspecialized default behavior (`CL_USE_SPEC = false`) for instant frame-0 warmup fallback.
   - Added a 24-slot non-blocking lazy `createRenderPipelineAsync` specialization cache (`#specPipelines` / `#specPending`, `#selectPipeline`) in `CavesLightingPass` (`packages/render/src/caves-lighting/pass.ts`) keyed by `(hasPoints, shaftMode [0..2], hasBounce, hasStarwell)`, guarded by `#initGen`, with a synchronous `createRenderPipeline` fallback when `createRenderPipelineAsync` is absent.
   - When specialized, dead-code-eliminates inactive point-light loops (`!CL_HAS_POINTS`), inactive shaft batches (`CL_SHAFT_MODE == 0u` or `1u`), starwell nadir/glow math (`!CL_HAS_STARWELL`), and mouth-bounce math (`!CL_HAS_BOUNCE`), while rejecting sky pixels immediately when `!hasSurface && !hasShafts` without running matrix unprojection.
   - **Normal-reconstruction placement (`CL_HAS_BOUNCE` vs lazy):** When `CL_USE_SPEC && CL_HAS_BOUNCE` is true, mouth-bounce already requires the depth-reconstructed normal `nC` on every surface pixel, so `nC` is computed once upfront (`if (CL_USE_SPEC && CL_HAS_BOUNCE)`), avoiding 4x inlined `reconstructSurfaceNormal` spilling across `evalShaftBatch` (`b0`/`b1`), point lights, and bounce. When `!(CL_USE_SPEC && CL_HAS_BOUNCE)`, surface normals are reconstructed lazily only on pixels that pass distance/spot/beam bounds.

2. **Rejected Variants (Metal 3 Ablation)**
   - **`shader-f16` (rejected):** Introduced `31` `gt1e3` `rgba16float` diffs (`maxAbs = 0.001953`) on `wall_mixed_1440p` and ran slower on Metal 3 than `f32` specialization (`wall_mixed_1440p` `3.031 ms` vs `2.587 ms`, `headlamp_only_1440p` `0.839 ms` vs `0.747 ms`, `sky_shafts_1440p` `2.215 ms` vs `1.686 ms`).
   - **Unconditional lazy `reconstructSurfaceNormal` (rejected):** Caused `+31.1%` regression on `wall_mixed_1080p` due to 4x helper inlining when bounce was active; resolved cleanly by gating upfront vs lazy normal reconstruction on `CL_HAS_BOUNCE`.

## Measurements (E2E `CavesLightingPass` ABBA vs `origin/main@96ef4fcb`)

### Apple Metal 3 (`N=50` per arm, interleaved ABBA quartets, `timestamp-query`, `gpuErrs: []`)

| Scenario | Resolution | Base Median | Branch Median | Delta | P25 Delta | `gt1e3` | Max Abs Diff |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `wall_mixed_1440p` (2 shafts w/ starwell, 2 pts, bounce) | `2560x1440` | `0.5839 ms` | `0.5238 ms` | **`-10.3%`** | `-8.7%` | `0` | `0.000488` |
| `wall_mixed_1080p` (2 shafts w/ starwell, 2 pts, bounce) | `1920x1080` | `0.3282 ms` | `0.3005 ms` | **`-8.5%`** | `-8.6%` | `0` | `0.000122` |
| `headlamp_only_1440p` (0 shafts, 1 pt, no bounce) | `2560x1440` | `0.2615 ms` | `0.1640 ms` | **`-37.3%`** | `-37.4%` | `0` | `0.000031` |
| `shafts_no_pts_1440p` (2 shafts w/ starwell, 0 pts, no bounce) | `2560x1440` | `0.4892 ms` | `0.4192 ms` | **`-14.3%`** | `-19.6%` | `0` | `0.000244` |
| `sky_shafts_1440p` (48% sky, 2 shafts w/ starwell, 0 pts) | `2560x1440` | `0.3995 ms` | `0.3504 ms` | **`-12.3%`** | `-12.3%` | `0` | `0.000244` |
| `shafts_6_nostarwell_1440p` (6 shafts no starwell, 1 pt, bounce) | `2560x1440` | `0.7297 ms` | `0.5932 ms` | **`-18.7%`** | `-16.3%` | `0` | `0.000488` |

### SwiftShader Software WebGPU (1/4 resolution parity verification, `gpuErrs: []`)

- All 6 scenarios above: `diffPx = 0`, `gt1e3 = 0`, `maxAbs = 0` (`wall_mixed_1440p -41.4%`, `wall_mixed_1080p -37.5%`, `headlamp_only_1440p -67.0%`, `shafts_no_pts_1440p -44.5%`, `sky_shafts_1440p -44.6%`, `shafts_6_nostarwell_1440p -12.8%`).

## Verification

- `pnpm exec biome check --write packages/render/src/caves-lighting/ docs/log/2026-12-09-perf-736-render-caves-lighting-phase2-metal3.md` -> PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/caves-lighting/` -> PASS (`10/10`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts` -> PASS (`2/2`, Metal 3 warm frame `0.240 ms`)
- `node tools/check/src/cli.ts` -> PASS
- `pnpm --filter @arcward/web build` -> PASS
