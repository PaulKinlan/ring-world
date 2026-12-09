# 2026-12-08 — TreePass discard-free equal-depth lit pipelines, per-band variant masks, and `foliage.wgsl` ALU cuts

Tool / model: `[antigravity gemini-4-neon]`
Refs: `#794`, `#736`

## Summary

Optimized `packages/render/src/trees/{impostor-draw.wgsl,pass.ts,lifecycle.test.ts}` and `packages/render/src/vegetation-look/foliage.wgsl` to keep Metal 3 TBDR Early-Z / HSR active during `depthCompare: 'equal'` lit tree draws, skip zero-instance indirect draws for variants absent from each LOD band, and eliminate transcendental `pow()` and dead-branch `sqrt`/`normalize` ALU from `shadeFoliage` (benefiting both `gpu.trees` and `gpu.groundcover`) — with **zero visual change** (`4/4` `pnpm bench --visual --hardware` pixel-identical).

## Changes

1. **Discard-free equal-depth lit tree pipelines (`impostor-draw.wgsl`, `pass.ts`):**
   - Added discard-free `@fragment fn fsEqual(in: VOut)` in `impostor-draw.wgsl` (shared `computeImpostorAtlasUv` + `shadeImpostorSample`, guarding `max(albedoSample.a, 0.45)`) for `#impostorEqualPipeline` (`depthCompare: 'equal'`, `depthWriteEnabled: false`), since `PrepassPass` (`fsPrepass`) already executed dither and `albedoSample.a < 0.45` rejection.
   - Reused `#meshOpaqueEqualPipeline` (`entryPoint: 'fsOpaque'`, discard-free) for both opaque and cross-fading meshes when `ctx.prepassRan === true`, eliminating `#meshFadeEqualPipeline` compilation and one redundant `rpass.setPipeline()` switch per frame.
   - Replaced `length(in.camRelPos)` + division in `TREE_MESH_CALL_HOOKED` with a single `inverseSqrt(max(dot(in.camRelPos, in.camRelPos), 1e-8))`.
2. **Per-band active variant bitmasks (`pass.ts`):**
   - Tracked `#preparedFullMaskLo/Hi`, `#preparedSimpleMaskLo/Hi`, and `#preparedImpostorMaskLo/Hi` separately in `#prepareCull` so `#recordDraws` skips submitting indirect draws for variants absent from Band 0, Band 1, or Band 2.
3. **`shadeFoliage` ALU cuts (`vegetation-look/foliage.wgsl`):**
   - Replaced `pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0)` with exact `omv * omv * omv`.
   - Gated backlit `backPeak`/`backHalo` (`sqrt`) on `vDotBack > 0.0` (skips `sqrt` on front-lit faces) and replaced `/ 1.40` with `* (1.0 / 1.40)`.
   - Gated cuticle `sheen` (`foliageSafeNormalize(L + V)` + `h16` + `fresnel`) on `ndotl > -0.08` (where `smoothstep(-0.08, 0.28, ndotl)` is strictly `0.0`).
4. **Unit test coverage (`lifecycle.test.ts`):**
   - Verified `TreePass.init()` compiles 5 lit pipelines (`mesh opaque equal` using `fsOpaque` shared with fading meshes, `impostor equal` using `fsEqual`, no duplicate `trees mesh fade equal` pipeline).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`348` files, `0` issues)
- `pnpm --filter @arcward/render test --project node src/trees/ src/vegetation-look/ src/groundcover/`: PASS (`10/10` files, `61/61` tests)
- `pnpm --filter @arcward/render test --project chromium-isolated src/trees/pass.browser.test.ts src/vegetation-look/vegetation-look.browser.test.ts src/groundcover/pass.browser.test.ts src/ambient/wiring.browser.test.ts src/shadows/lit-wiring.browser.test.ts src/frame/hifi.browser.test.ts`: PASS (`6/6` files, `25/25` tests; `[render-trees] warm encode CPU max=0.110 ms` vs `3 ms` budget)
- `pnpm bench --visual --hardware` (`1920x1080`, Apple Metal 3): **4/4 PASS** (pixel-identical to committed baselines, zero changed pixels vs `origin/main`):
  - `ref-first-light`: `0.08%` (`1703/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` (`238/2073600 px`, `mean Δ=0.04`)
  - `ref-into-the-star`: `0.13%` (`2728/2073600 px`, `mean Δ=0.17`)
  - `ref-long-dusk`: `0.02%` (`498/2073600 px`, `mean Δ=0.01`)

## Measurements (Apple Metal 3, `1920x1080`, `high`, full 12-flag M1.5 stack)

Measured via `bench-prepass-fullstack.mjs` (5 s/scene, `origin/main@9f80bed` before vs branch atop `dc5ab14`, with clock-normalized `trees/terrain` ratio to account for Apple Silicon DVFS):

| Scene | `gpu.trees` p50 (ms) | `trees / terrain` ratio | `gpu.groundcover` p50 (ms) | `TOTAL gpu.*` p50 (ms) |
| --- | ---: | ---: | ---: | ---: |
| `ref-first-light` | `0.977 -> 0.466` | `0.684 -> 0.590` (`-13.7%`) | `0.53 -> 0.27` | `7.74 -> 4.48` |
| `ref-under-the-plate` | `1.961 -> 1.080` | `0.730 -> 0.726` | `1.53 -> 0.83` | `11.30 -> 6.54` |
| `ref-high-day` | `1.782 -> 1.011` | `1.010 -> 0.704` (`-30.3%`) | `0.78 -> 0.47` | `9.79 -> 7.58` |
| `ref-long-dusk` | `1.503 -> 1.166` | `0.879 -> 0.794` (`-9.7%`) | `0.51 -> 0.41` | `9.86 -> 8.44` |
| `ref-into-the-star` | `1.355 -> 1.324` (`p95 2.34 -> 1.69`) | `0.782 -> 0.777` | `0.58 -> 0.55` | `8.91 -> 8.99` |
| `ref-into-the-ground` | `2.895 -> 3.495` (low DVFS) | `0.799 -> 0.824` | `2.30 -> 2.84` | `14.73 -> 17.37` |
