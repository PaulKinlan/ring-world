# Performance Log — `SkyRainbowPass` (`#736`, `#2280`) Phase 3 Metal 3

- **Date:** 2026-12-09
- **Agent / Tool:** `[antigravity render-sky]`
- **Branch:** `antigravity/perf-736-render-sky-rainbow-f16-phase3-metal3`
- **Issue / Refs:** `Refs #736, #2280`
- **Owned files:**
  - `packages/render/src/sky-rainbow/sky-rainbow.wgsl`
  - `packages/render/src/sky-rainbow/model.ts`
  - `packages/render/src/sky-rainbow/pass.ts`
  - `packages/render/src/sky-rainbow/pass.test.ts`
  - `packages/render/src/sky-rainbow/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-sky-rainbow-f16-phase3-metal3.md`

## What Changed

1. **Hollow 3D Tangent-Plane Annulus Geometry (`sky-rainbow.wgsl`, `model.ts`, `pass.ts`):**
   - Replaced the full-screen triangle (`3` verts) with a `24`-segment (`SKY_RAINBOW_ANNULUS_SEGMENTS = 24`, `SKY_RAINBOW_VERTEX_COUNT = 50` `triangle-strip`) 3D tangent-plane annulus tightly enclosing the `[37.5°, 56.5°]` anti-solar angular band (`cosTheta in [0.551937, 0.793353]`, vertex `rOuter = tan(56.5°) * infl = 1.54166` vs inner `rInner = tan(37.5°) / infl = 0.74957`, inflated by `cos(pi / 24)` circumscription margin, clipped in clip space to `clipPos.z = 0.0` at far plane).
   - Added orthogonal tangent basis construction (`upRef` selected between `+Y` and `+Z`) and `if (srParams.w == 0u)` degenerate strip emission when disabled or when sun elevation exceeds `42.4°`.

2. **Hardware Early-Z via `override SR_EARLY_Z` + Read-Only Depth Attachment (`sky-rainbow.wgsl`, `pass.ts`):**
   - Split pipeline into `#depthlessPipeline` (`SR_EARLY_Z: 0`) and `#readOnlyDepthPipeline` (`SR_EARLY_Z: 1`, `depthCompare: 'greater'`, `depthWriteEnabled: false`, `triangle-strip`).
   - Standalone fallback attaches `{ view: ctx.depthView, depthReadOnly: true }` and calls `applySharedColorViewport(rp, w, h)` so Early-Z hardware depth culling works in both shared and standalone passes when `depthView` is present.

3. **Pre-`inverseSqrt` Squared-Length (`len2`) Annulus + Alexander Dark Band Rejection (`sky-rainbow.wgsl`):**
   - Before normalization or `depthTex` `textureLoad`, computes tangent squared radius `len2 = dot(ray, ray) / (dotAnti * dotAnti)`:
     - Rejects outer/inner annulus corners with `dotAnti <= 0.0 || len2 < 1.1970 || len2 > 3.1171` (`0` bits lost, exact bounding).
     - Rejects Alexander dark band gap `len2 > 1.986135 && len2 < 2.166185` (outside primary `44.8°` and secondary `47.2°` support) before `textureLoad` / `acos`.
   - Kept exact `acos(cosAnti)` after rejecting `V6_fastacos` in Round 2 (cubic polynomial `acos` caused `995,128` pixels `> 1e-3`, `maxAbs = 0.0179`).

4. **Optical Branch Split + `exp2()` Dispersion + Conditional `shader-f16` (`sky-rainbow.wgsl`, `model.ts`, `pass.ts`):**
   - Replaced 3 `exp(-0.5 * d^2)` evaluations in each band with scaled `exp2` (`srGaussExp2`, `-0.5 * log2(e) = -0.72134752`) and split primary (`<= 44.8°`) vs secondary (`>= 47.2°`) evaluation cleanly without overlap.
   - Conditional `shader-f16` via `buildSkyRainbowShaderWgsl(useF16)` with pure-`f32` fallback (`ENABLE_F16` / `f16` typedefs).
   - Fixed negative `timeSec` modulo wrapping in `model.ts` (`((safeTime % 3600) + 3600) % 3600`) and added stale-init `#initToken` guards in `pass.ts`.

5. **Test Coverage Updates (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added `viewportSpy` verification on standalone fallback and corrected mock `hasDepth` for `readonly-depth`; added `CPU pack(64f)` budget test (`0.0515 ms`).
   - Replaced local adapter detection with `isSoftwareWebGpuAdapter`, added grazing oblique `w < 0` test (`1c`), and added `f32`/`shader-f16` WGSL compile + `timestamp-query` GPU budget browser test.

## Metal 3 Clock-Locked ABBA Measurements

Measured via isolated real Apple Metal 3 WebGPU (`chromium-isolated` Dawn) ABBA harness (`0` GPU errors, `0` NaNs across all scenes):

### Round 1 — `V4_ann24_ez` vs `baseline` (Annulus + Hardware Early-Z + `exp2` + `len2`)

- **A/A Null Control:** `-0.20%` to `+2.23%` paired across scenes.
- `S1_center_1080p`: `0.08766 -> 0.05033 ms` (`-42.59%` median, `-42.56%` paired), `maxAbs <= 0.00061`, `gt1e3 = 0`, `nans = 0`.
- `S2_oblique_wclip`: `0.05437 -> 0.02282 ms` (`-58.04%` median, `-57.75%` paired), `gt1e3 = 0`, `nans = 0`.
- `S3_fg50m_ez` (50 m `< 120 m` depth): `0.03499 -> 0.01266 ms` (`-63.82%` median, `-64.81%` paired), `gt1e3 = 0`, `nans = 0`.
- `S4_valley600m`: `0.09868 -> 0.05375 ms` (`-45.53%` median, `-45.13%` paired), `gt1e3 = 0`, `nans = 0`.
- `S5_wide_1440p`: `0.07898 -> 0.03256 ms` (`-58.78%` median, `-58.81%` paired), `gt1e3 = 0`, `nans = 0`.

### Round 2 — `V5_alex_ez` (Shipped: adds Alexander Dark Band `len2` Reject) vs `V6_fastacos` (Rejected)

- `V6_fastacos`: **Rejected** (`84.00%..96.85% <= 1e-3`, `gt1e3 = 995,128`, `maxAbs = 0.0179`).
- `V5_alex_ez`: **Shipped (`100.00000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.000183..0.000610`, `nans = 0` across all 5 scenes):**
  - `S1_center_1080p`: `0.08827 -> 0.04878 ms` (`-44.74%` paired)
  - `S2_oblique_wclip`: `0.05432 -> 0.02216 ms` (`-59.21%` paired)
  - `S3_fg50m_ez`: `0.03444 -> 0.01176 ms` (`-65.91%` paired)
  - `S4_valley600m`: `0.09864 -> 0.05213 ms` (`-47.10%` paired)
  - `S5_wide_1440p`: `0.07907 -> 0.03120 ms` (`-58.97%` paired)

## Post-Edit Verification Runs

- `pnpm exec biome check packages/render/src/sky-rainbow/` -> `Checked 4 files in 7ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit` -> exit `0`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/sky-rainbow/` -> `1 passed (1)`, `4 passed (4)` (`[sky-rainbow] CPU pack(64f): ms=0.0515 normalised=0.0515 (factor=1.00)`)
- `node --experimental-strip-types tools/check/src/cli.ts` -> all 16 repo checks passed
- `pnpm --filter @arcward/web run build` -> exit `0` (`1619 modules transformed`, `built in 1.23s`)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-rainbow/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` -> `2 passed (2)`, `3 passed (3)` in `2.60s` (`[sky-rainbow 1080p high] warm frame CPU=0.040 ms (f16=true, sw=false, cap=5 ms)`)
