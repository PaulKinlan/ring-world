# perf(render/test): adopt `isSoftwareWebGpuAdapter` & shared fixtures in `terrain`, `atmosphere-hifi`, and `reflections` browser tests

- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa`)
- **Branch:** `antigravity/perf-2045-terrain-atmo-browser-tests` (base `1c110a97`)
- **Issues:** Closes #2045, Refs #2047 (addresses `src/terrain/pass.browser.test.ts`, `src/atmosphere-hifi/pass.browser.test.ts`, and `src/reflections/pass.browser.test.ts` from `#2059` retrospective)

## Root Cause (SwiftShader CI Bottleneck)

In GitHub Actions (`ubuntu-latest`, SwiftShader Vulkan `--use-angle=vulkan`, `CI_BROWSER_MAX_WORKERS=1`):

1. `packages/render/src/terrain/pass.browser.test.ts` (`90.87 s` in `Main #876`) spun up ~17 separate WebGPU `Renderer` instances (and WGSL/shader compiles + `JobPool`s) across independent `it()` blocks, and ran the `JobPool` fly-path test (`streams tiles via JobPool across a 2 m -> 50 km -> 2 m fly path`) across 9 altitude stops at `160x90` regardless of software vs hardware GPU adapter.
2. `packages/render/src/atmosphere-hifi/pass.browser.test.ts` (`13.64 s` in `Main #876`) compiled `[prepare, hifiSky]` (7 pipelines) separately inside 3 read-only sky test cases (`grazing arch ray`, `thin/high air star-mode transitions`, `dipping below datum in basin`).
3. `packages/render/src/reflections/pass.browser.test.ts` (`744` LOC) created 3 separate `GPUDevice` instances across tests 2–4 and ran `quarterTrace + csResolveQuarter + clear` at `640x360` even under software WebGPU adapters.

## Changes

- **`packages/render/src/terrain/pass.browser.test.ts`**:
  - Added cached `isSoftwareWebGpu()` via `isSoftwareWebGpuAdapter` (`../testing/software-adapter.ts`).
  - Replaced `12` isolated single-use `Renderer` setups (`tests 2–14, 16`) with `5` lazy `afterAll`-scoped shared `Renderer` + `DepthProbePass` fixtures (`poolFixture`, `cullTrueFixture`, `cullFalseFixture`, `noDetailFixture`, `customMatsFixture`) reset cleanly between tests via `resetFixture` (handling `r.resize`, `lightFill` reset, quality-change reconfigure flush, `setSuppressFlatWaterBeforeM`, unique `ringKey` per test, and `r.setRing`), cutting total `Renderer` creations from `17 -> 8` (`9` fewer WebGPU device / 3-pipeline compiles).
  - Tiered the `JobPool` fly-path test on software adapters (`128x72` + 6 stops `[2, 200, 15_000, 50_000, 2000, 2]` with proportionally scaled pixel probes), while preserving `160x90` + all 9 stops on hardware Metal 3 / desktop GPUs.
- **`packages/render/src/atmosphere-hifi/pass.browser.test.ts`**:
  - Added `afterAll`-scoped `getSharedSkyRenderer` sharing one `[prepare, hifiSky]` `Renderer` across the 3 read-only sky checks (resetting `errors`, `prepare.setDials({ hazeScale: 1, archBrightness: 1 })`, and `renderer.setRing`), reducing `[prepare, hifiSky]` `Renderer` setups from `6 -> 4`.
- **`packages/render/src/reflections/pass.browser.test.ts`**:
  - Added `afterAll`-scoped `getSharedGpu()` sharing one `createGpu()` WebGPU device across tests 2–4.
  - Tiered `quarterTrace + csResolveQuarter + clear` resolution on software adapters via `isSoftwareWebGpuAdapter(gpu.adapter)` to `160x90` (`16x` fewer SwiftShader pixels), preserving `640x360` and 100% of assertions on hardware GPUs.

## Verification

- Pending serialized `--headless` Apple Metal 3 `chromium-isolated` run and full suite verification.
