# Metal 3 Performance Audit & Optimization: `ModelPass` (`packages/render/src/models/`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`render-sky`)  
**Task:** `Refs #736`  
**Branch:** `antigravity/perf-736-render-models-metal3` (from `origin/main` at `c80ebb08`)

## Summary of Changes

Audited `packages/render/src/models/` (`material/material.wgsl.ts`, `model.wgsl.ts`, `pass.ts`) on Apple Metal 3 (`--headless` Chromium with `--use-angle=metal` / `--enable-unsafe-webgpu`, `renderer` internal targets at `1920x1080` and `2560x1440` with in-frame end-to-end timestamp deltas and mirrored/rotated draw order).

1. **Zero-weight 3D noise/FBM gating & shared wear state (`packages/render/src/models/material/material.wgsl.ts`):**
   - Factored the six weathering stages into `modelWearState(...) -> ModelWearState`, gating each procedural 3D `mmNoise`/`mmFbm` call (`~112` hashes/fragment) behind the exact condition under which its mask weight can be non-zero:
     - `edgeN`: `!isGlass && edgeStrength != 0.0 && edge > 0.24` (`0.24 * (0.6 + 0.8 * 1.0) = 0.336 <= 0.35`, where `smoothstep(0.35, 0.85, ...)` is identically `0.0`).
     - `streakN`: `st.x > 0.0`.
     - `rustFbm`: `st.y > 0.0`.
     - `heavyN`: `st.z > 0.0`.
     - `dustN`: `modelMaterial.dust.w != 0.0 && dustFacing > 0.0` (where `dustFacing = 0.45 * (1.0 - ao) + 0.55 * max(upFacing, 0.0)`).
     - `coverN`: `modelMaterial.coverRamp.z > 0.0 && (modelMaterial.coverRamp.x > modelMaterial.coverRamp.y || upFacing + 0.176 > modelMaterial.coverRamp.x)` (since `mmFbm` is in `[0, 1]`, `(coverN - 0.5) * 0.35 <= 0.175`, so `modelAccumulation` is identically `0.0` below `ramp.x`).
   - Added `modelRoughness(i: ModelSurfaceInput) -> f32` backed by the same `modelWearState(...)` so close-up prepass fragments compute roughness without evaluating instance color jitter (`jit`, 3× `mmHash3`), undercoat/albedo mixes, or metallic terms.

2. **Close prepass entry & unused varying removal (`packages/render/src/models/model.wgsl.ts`):**
   - Switched `buildShadingLookupWgsl(true)` (used by `MODEL_SHADER_WGSL`) from `modelSurface(s).roughness` to `modelRoughness(s)` for `dist2 < MODEL_PREPASS_MAT_DIST2` (`3600.0`), leaving custom non-`ModelMaterial` surfaces (`buildModelShaderWgsl(MODEL_SURFACE_WGSL)`) untouched.
   - Removed the unused `@location(2) uv: vec2<f32>` varying from `ModelVOut` and `out.uv = v.uv` from `vs()` (vertex input `@location(2) uv` in `ModelVertexIn` remains untouched to match `MODEL_VERTEX_LAYOUT`).

3. **Merged `equal`-depth draw range (`packages/render/src/models/pass.ts`):**
   - In `#drawScreen`, when `fade === solid` (`prepassRan === true`, both using `#pLitEqual`), solid and fading visible classes (`C_SOLID_VISIBLE..C_FADE_OTHER_VISIBLE`) sit contiguously per `(model, lod)` bucket and are now issued in one `drawIndexed` call instead of two.

4. **Tests:**
   - `packages/render/src/models/model.wgsl.test.ts`: Added assertions for `modelRoughness(s)`, noise gating conditions, and absence of unused `uv` in `ModelVOut`.
   - `packages/render/src/models/pass.test.ts`: Added unit test verifying `stats.drawsLit` merges solid + fading instances (`1` vs `2`) when `prepassRan: true`.

## Real Apple Metal 3 Measurements (`ablate-models.mts --gpu`, post-final-edit)

Measured in-frame end-to-end GPU render-pass completion deltas (`ts[2*i+1] - ts[2*(i-1)+1]`, 12 frames × 6 rotated reps = `n=72` samples per variant, plus 1 untimed-excluded warmup draw per pass group) drawing 9 close-up UV-sphere instances (7–19 m ahead, mixed materials 0..7 and edge wear masks) against `origin/main` (`A_origin_main`) with an identical `A2_dup_ctrl` control:

| Case & Resolution | Pass | `A_origin_main` med (p10) ms | `B_branch` med (p10) ms | Delta (med) | `A2_dup_ctrl` delta |
| --- | --- | --- | --- | --- | --- |
| `1920x1080` `pristine/none` (`894,634` / `2,073,600` litPx = `43.1%`) | `lit` | `0.6643` (`0.6593`) | `0.1452` (`0.1403`) | **`-78.14%`** | `+0.23%` |
| `1920x1080` `pristine/none` | `prepass` | `0.6808` (`0.6203`) | `0.1388` (`0.1014`) | **`-79.61%`** | `-0.84%` |
| `2560x1440` `pristine/none` (`1,590,411` / `3,686,400` litPx = `43.1%`) | `lit` | `1.1846` (`1.1467`) | `0.2776` (`0.2359`) | **`-76.57%`** | `+0.85%` |
| `2560x1440` `pristine/none` | `prepass` | `1.2026` (`1.0872`) | `0.2521` (`0.1760`) | **`-79.04%`** | `-2.21%` |
| `2560x1440` `weathered/snow` (`1,734,926` / `3,686,400` litPx = `47.1%`) | `lit` | `1.2027` (`1.1404`) | `0.7962` (`0.7520`) | **`-33.80%`** | `+0.25%` |
| `2560x1440` `weathered/snow` | `prepass` | `1.2454` (`1.0931`) | `0.8128` (`0.6833`) | **`-34.74%`** | `+0.19%` |
| `2560x1440` `wrecked/moss` (`1,734,926` / `3,686,400` litPx = `47.1%`) | `lit` | `1.1993` (`1.1467`) | `1.0604` (`1.0110`) | **`-11.58%`** | `+2.92%` |
| `2560x1440` `wrecked/moss` | `prepass` | `1.1685` (`1.0761`) | `1.0161` (`0.9283`) | **`-13.04%`** | `+1.98%` |

- GPU uncaptured errors: `0` across all 4 cases.
- **Render output parity (`rgba16float` lit & `rgba8unorm` prepass normal/roughness vs `origin/main`, `A2_dup_ctrl` = `0` diffs across all cases):**
  - `1920x1080 pristine/none`: `12` / `8,294,400` `rgba16float` channel diffs (`maxUlp=1`, `maxAbs=4.88e-4`); `0` `rgba8unorm` prepass byte diffs.
  - `2560x1440 pristine/none`: `22` / `14,745,600` `rgba16float` channel diffs (`maxUlp=1`, `maxAbs=4.88e-4`); `0` `rgba8unorm` prepass byte diffs.
  - `2560x1440 weathered/snow`: `203` / `14,745,600` `rgba16float` channel diffs (`maxUlp=1`, `maxAbs=9.77e-4`); `2` / `14,745,600` `rgba8unorm` prepass byte diffs (`max=1`).
  - `2560x1440 wrecked/moss`: `303` / `14,745,600` `rgba16float` channel diffs (`maxUlp=1`, `maxAbs=2.44e-4`); `7` / `14,745,600` `rgba8unorm` prepass byte diffs (`max=1`).
  - Diagnostic check (`B_no_edge_cut` without `edge > 0.24` vs `C_gated_cur` in ablation): identical diff counts (`12`/`22`/`203`/`303`), confirming the `<= 1` ULP differences (`0.0001%–0.002%` of channels) arise from MSL compiler scheduling/FMA around conditional blocks rather than threshold divergence.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts src/models/material/material.browser.test.ts` — `2` files (`11` tests) PASS on Metal 3.
- Off-GPU suite run after final edits (see full check results in session summary): Biome, `tsc`, `tools/check`, `@arcward/render` Node suite, `turbo typecheck lint --affected`, `@arcward/web build`.
