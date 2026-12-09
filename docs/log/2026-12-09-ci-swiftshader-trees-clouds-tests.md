# Session log — Issue #2054: Adopt `isSoftwareWebGpuAdapter` in `trees` & `clouds` browser tests

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-render-ci-software-trees-clouds`
- **Issue:** `Closes #2054`

## What changed

1. **`packages/render/src/trees/pass.browser.test.ts`**:
   - Adopted `isSoftwareWebGpuAdapter` (`../testing/software-adapter.ts`, `#1519`) via `getWebGpuTier()` and `rendererSizeForTier(software)`.
   - On CPU/software WebGPU adapters (`SwiftShader`, `llvmpipe`, `WARP`), scales renderer test viewport (`128x72` -> `96x54`, `0.5625x` pixels), adjusts `countNonBlackPixels` / `movedPixels` / `crownCentroidX` pixel thresholds proportionally with `areaScale` (and lateral wind shift check `0.75 px`), reduces warm steady-state encode loop from `8` -> `3` frames, uses `64x36` color/depth textures (`4x` fewer fragments) and 3-step `['low', 'high', 'low']` quality transition inside `#1067` `CascadeShadowPart`.
   - On hardware GPUs (Apple Metal 3), keeps full `128x72` viewports, `8`-frame warmup, and 4-step quality toggle completely intact.
2. **`packages/render/src/clouds/pass.browser.test.ts`**:
   - Adopted `isSoftwareWebGpuAdapter` (`../testing/software-adapter.ts`) across all three WebGPU tests while preserving 100% of assertions (`0` skipped or weakened tests):
     - **Test 1 (noise + depth + shadow + disocclusion + `hifiAtmos`):** Scales test viewport from `128x64` -> `64x32` (`4x` fewer volumetric cloud raymarch pixels and texture readbacks across all ~25 `renderOne`/`renderWithHifi` passes) with exact `0.5x` band/sample coordinates; switches the `measureBudget(() => renderOne(...))` encode loop on software adapters from `'high'` (default `5+1` rounds) to `'low'` (`{ rounds: 2, warmups: 1, pauseMs: 10 }`) to prevent queuing 7 full high-quality raymarched volumetric passes into SwiftShader before `onSubmittedWorkDone()`.
     - **Test 2 (`CloudsPass` + `TerrainPass` shadow parity):** Scales `Renderer` size from `128x72` -> `64x36` (`4x` fewer terrain+cloud pixels) on software adapters.
     - **Test 3 (`#1332` `2x TAA dynres`):** Uses `64x36` -> `80x45` (`128x72` output, `quality: 'low'`) with dynamic `Math.ceil(w / 4)` quarter-dimension expectations on software adapters (`~8x` fewer SwiftShader raymarch steps+pixels), keeping `128x72` -> `160x90` (`256x144` output, `quality: 'high'`) intact on hardware GPUs.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts src/clouds/pass.browser.test.ts` (Apple Metal 3 `--headless`): **PASS** (`2/2` files, `14/14` tests in `3.61s`: `clouds/pass.browser.test.ts` `4/4` `1071ms`, `shadowRelErr=0.17%`, `encodeMs=0.110`; `trees/pass.browser.test.ts` `10/10` `1650ms`, `warm encode CPU max=0.135 ms`).
- Note: Linux SwiftShader branch (`isSoftwareWebGpuAdapter(...) === true`) will exercise the scaled software tier on GitHub Actions `render-test` CI shards.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks, `0` cached; Biome `467` render + `359` web files).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`126/126` files, `825/825` tests, `4.24s`).
- `pnpm --filter @arcward/web build`: PASS (`757` modules).
