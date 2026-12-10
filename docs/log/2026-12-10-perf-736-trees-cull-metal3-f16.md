# 2026-12-10 — Refs #736: Tree Cull & Shadow-Cull (`cull.wgsl` & `shadow-cull.wgsl`) Apple Metal 3 `shader-f16` & Early-Out Optimization

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`render-sky`)
- **Branch:** `antigravity/perf-736-trees-cull-metal3-f16` (merged `origin/main`)
- **Issue:** `Refs #736`

## Summary of Changes

1. **Main tree cull compute shader (`packages/render/src/trees/cull.wgsl`, `packages/render/src/trees/pass.ts`):**
   - Added `buildTreeCullShaderWgsl(useShaderF16)` and `TREE_CULL_SHADER_F16_WGSL` (`enable f16;` + `alias cf16 = f16;` with clean `f32` fallback), wired into `TreePass.init` with `#initGen`-fenced `f16 -> f32` compile fallback and `cullUsingF16` diagnostic getter (reset on `destroy()`).
   - Tightened per-tree outer cull distance (`impTierEnd` / `maxDistM`) using the tree's exact `rankNorm` thinning tier and `tileMask`/`readyFlags` overlap **before** unpacking coordinates, inner-cylinder trig (`treeSincSafe`), `sqrt`, or frustum tests — rejecting thinned-out distant impostors with zero trig or frustum work.
   - Deferred `t01`, `t12`, and single-tier `ramp01H` evaluations to only active bands/tiers (cutting 6 `ramp01` divisions per distant tree down to 0 rejected / 1 active), replaced `length` + `/` with `inverseSqrt` for impostor view-direction normalization, hoisted shared `posScale` and `ampScaleH`, removed unused `EvalResult` fields (`impostorScale`, `radiusM0`, `halfExtent0`), and moved fade weights, `tint`, `elevT` smoothstep, and capped wind sway amplitude (`<= 51,200 < 65,504`) onto `cf16`.
   - Kept all tile/world coordinates, `treeSincSafe`, frustum planes, bounding sphere radii, `rankNorm` tier comparisons, `atan2` azimuth selection, atomic counters, and indirect draw commands strictly in `f32`/`u32`/`i32`.

2. **Tree shadow cull compute shader (`packages/render/src/trees/shadow-cull.wgsl`, `packages/render/src/trees/shadow-caster.ts`):**
   - Added `buildTreeShadowCullShaderWgsl(useShaderF16)` and `TREE_SHADOW_CULL_SHADER_F16_WGSL` (`enable f16;` + `alias sf16 = f16;` with clean `f32` fallback), wired into `TreeShadowCaster.create` with `#destroyed`-fenced `f16 -> f32` fallback and `usingF16`/`lastUsedF16` getters (reset on `destroy()`).
   - Added uniform workgroup `tileCascMask` early-out and cascade-slice filtering in `csShadowCount`: skips empty-mask chunks immediately and clears/flushes only the active cascades overlapped by the tile (up to 3× fewer workgroup atomic clears/loads/flushes per chunk) with unrolled 4-bit cascade increments.
   - Guarded `ShadowEval` scatter-only field writes behind `if (needAngles)` so `csShadowCount` drops dead VGPRs, simplified perpendicular cylinder test to `dot(rel, rel) <= proj * proj + rSum * rSum`, and moved capped `baseHeight` / `ampH` primary wind sway scaling (`<= 49,152 < 65,504`) onto `sf16`.

3. **Tests (`packages/render/src/trees/shadow-caster.test.ts`, `lifecycle.test.ts`, `pass.browser.test.ts`):**
   - Added `buildTreeCullShaderWgsl` / `buildTreeShadowCullShaderWgsl` `f16`/`f32` builder checks, zero-`h`-suffix checks, `f16 -> f32` compile-rejection fallback tests on both `TreePass` and `TreeShadowCaster`, 2,000-sample `impTierEnd` early-out exactness + binary16/FTZ parity checks (`< 1/255` fade, `< 4e-3` elevT, `< 2e-2` m / `< 2e-3` rel shadow sway, finite under `1e6` extreme wind/height), and real-WebGPU `trees-cull.f16` / `trees-shadow-cull.f16` compile + `pass.cullUsingF16` checks.

## Verification

### Off-GPU checks (passed)
- `pnpm exec biome check --write --vcs-enabled=false packages/render/src/trees/` — clean
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — clean
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/trees/shadow-caster.test.ts src/trees/lifecycle.test.ts src/trees/impostors.test.ts src/trees/bands.test.ts` — `4/4` files, `39/39` tests x10 passed (`607 ms`)
- `pnpm --filter @arcward/render test:node` — `294/294` files, `2,047/2,047` tests passed (`4.36 s`)
- `node tools/check/src/cli.ts` — `17/17` passed

### Real Apple Metal 3 WebGPU verification (`apple · metal-3`, Chrome `159.0.8154.6`)
- **Targeted WebGPU browser suite (`--project chromium-isolated`):** `src/trees/pass.browser.test.ts` — **`12/12` passed in `704 ms`** (`0` WebGPU/console errors; `trees-cull.f16` & `trees-shadow-cull.f16` compiled cleanly with zero diagnostics errors; `pass.cullUsingF16 === true`; `[render-trees] warm encode CPU max=0.095 ms`).
- **Paired ABA Apple Metal 3 `pnpm bench` (`--headless --duration 4`, `after1 -> before [origin/main 62eea5fd4] -> after2`, `0` errors across all runs):**
  - `great-forest-walk` (pristine highland forest sweeping all 3 tree LOD bands + CSM shadow cascades, `1280x720 -> 960x540`):
    - `gpu.shadows`: p50 `0.1570 -> 0.0860 ms` (**`-45.2%`**, `A1=0.0860`, `A2=0.0860`), p95 `2.6520 -> 1.1060 ms` (**`-58.3%`**), DVFS-norm `/resolve` **`-38.2%`** (`0.9937 -> 0.6144`).
    - `gpu.prepass` (includes tree cull + prepass): p50 `0.4760 -> 0.3785 ms` (**`-20.5%`**, `A1=0.3830`, `A2=0.3740`), p95 `1.9220 -> 1.1720 ms` (**`-39.0%`**), DVFS-norm `/resolve` **`-10.2%`**.
    - `gpu.frame`: p95 `7.2370 -> 4.7320 ms` (**`-34.6%`**).
  - `macbook-coastal-high` (`2880x1800 -> 2429x1518`, sparse trees): `gpu.shadows` p95 `2.4220 -> 2.2760 ms` (`-6.0%`), `0` errors.
