# 2026-12-08 — `sky-living-artefact-signals` (`Closes #180`)

- **Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/feat-180-sky-living-artefact-signals`
- **Pull request:** `#812` (`Closes #180`, spec `docs/tasks/sky-living-artefact-signals.md`)

## What was done

Implemented the `?flags=sky-living-artefact-signals` deterministic macro-signals pass across M1 (`SkyPass`) and M1.5 (`HifiSkyPass`) within the strict `owns` scope (`packages/render/src/sky-living-artefact/**`, `apps/web/src/flags/sky-living-artefact-signals.ts`, `tools/bench/gpu-checks/sky-living-artefact-signals.ts`) with zero `packages/core` edits:

1. **Deterministic zero-allocation signal scheduler (`packages/render/src/sky-living-artefact/schedule.ts`):**
   - Exposes `MAX_THRUSTER_SLOTS = 4`, `MAX_VENT_SLOTS = 4`, `MAX_BEACON_SLOTS = 4`, `MAX_FAULT_SLOTS = 4`, `MAX_SIGNAL_QUADS = 16`, `MAX_ENVELOPE_HZ = 0.25`, `createSignalPools`, and `evaluateSignalsInto`.
   - Fast-skips immediately (`0` slots emitted) when `condition === 'pristine'`; scales activity across `weathered` / `failing` / `wrecked` deterministically from `seedToU32` / `mix32` (no `Math.random()`).
   - Queries `@arcward/light` (`artificialSegmentMasksInto`, `lightAtInto`, `createLightSample`) + `ringFraction` with `camSNorm * ring.circumferenceM` precision-safe positioning and non-finite / zero-radius / `rimWallHeightM === 0` guards.
   - Keeps per-slot intensity envelopes continuous (`<= 0.25 Hz`) with smooth idle/ember floors so signals remain gently perceptible and safely under WCAG 2.2 SC 2.3.1 `3 Hz` flash limits.
2. **Additive instanced WGSL shader & coalescing render pass (`signals.wgsl`, `packages/render/src/sky-living-artefact/pass.ts`):**
   - Renders 4 signal families in world/arch-tangent space: ion-cyan station-keeping thruster nozzles & jets on shadow-plate corners, rim breach venting fan plumes, far-arch telemetry beacons clipped by `archCoverage > 0.05`, and artificial rail fault discharge wisps (`deadMask` / `dimMask`).
   - Keeps `dpdx` / `dpdy` in uniform control flow, guards all divisors against `0`, and uses reversed-Z early-Z (`depthCompare: 'equal'`, `depthWriteEnabled: false`).
   - `SkyLivingArtefactPass` (`flag = 'sky-living-artefact-signals'`, `SKY_LIVING_ARTEFACT_PASS_ORDER = 266` = `SKY_DELIGHTERS_PASS_ORDER + 1`) reuses `../sky-delighters/bounds.ts` (`createCameraFrustumBasis`, `fillCameraFrustumBasis`, `projectConeNdcBounds`) and `../sky/geometry.ts` (`writeSkyCameraUniforms`), fences async `createRenderPipelineAsync` init with monotonic `#initToken`, cleans up buffers/pipelines cleanly on `destroy()` or init abort, fast-skips draws on `pristine` or `quadCount === 0`, clamps `setScissorRect`, and joins `(ctx as HifiFrameContext).sharedColorPass` (`hasDepth: true`) opened by `SkyPass` (`260`) or `HifiSkyPass` (`260`) via `PR #815`'s `[260, sceneCopy)` `ColorPassCoalescer`.
3. **Feature flag & real-GPU benchmark / flash-check spec:**
   - Added `apps/web/src/flags/sky-living-artefact-signals.ts` (`name: 'sky-living-artefact-signals'`, `task: 'sky-living-artefact-signals'`).
   - Added `tools/bench/gpu-checks/sky-living-artefact-signals.ts` (`amber-hollow` failing great dusk laptop, `silent-span` wrecked great night hero, `dead-water` wrecked small artificial hero, `pale-span` pristine skip, plus `--flash-check` & screenshot runner).
4. **Tests (`schedule.test.ts`, `lifecycle.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests (`schedule.test.ts` `5/5`, `lifecycle.test.ts` `2/2`) and Chromium WebGPU integration tests (`pass.browser.test.ts` `2/2`) covering flag isolation, `pristine` `0`-draw fast-skip, early-Z occlusion (`depth = 0.5`), `sharedColorPass` reuse, `NaN`/degenerate geometry guards, and 30s envelope frequency bounds.

## Measurements (`deefb9f`, merged with `origin/main@d1a8fc5` `#815`)

- **Hardware:** `apple · metal-3` (`timestamps: true`, headless Chromium `159.0.8154.6`)
- **`pnpm bench --gpu-check sky-living-artefact-signals --headless --duration 3`** (committed in `docs/log/gpu/2026-12-08-sky-living-artefact-signals.{md,json}` + PNGs):
  - `living-artefact-failing-great-laptop` (M1, `low`, `1920x1080`, `n = 73`): `gpu.sky-living-artefact` `p50 = 0.00 ms`, `p95 = 0.00 ms`, `p99 = 0.00 ms`, `max = 0.00 ms` (`<= 0.15 ms` **PASS**)
  - `living-artefact-wrecked-great-hero` (M1, `high`, `2560x1440`, `n = 73`): `gpu.sky-living-artefact` `p50 = 0.00 ms`, `p95 = 0.00 ms`, `p99 = 0.00 ms`, `max = 0.00 ms` (`<= 0.20 ms` **PASS**)
  - `living-artefact-wrecked-small-artificial` (M1.5 HiFi, `high`, `2560x1440`, `n = 73`): `gpu.sky-living-artefact` `p50 = 0.00 ms`, `p95 = 0.00 ms`, `p99 = 0.00 ms`, `max = 0.00 ms` (`<= 0.20 ms` **PASS**)
  - *(Baseline comparison: before `PR #815` expanded `ColorPassCoalescer` to `[260, sceneCopy)`, a standalone TBDR `rgba16float + depth32float` load/store render pass measured `1.709 ms` laptop p95 and `2.655–2.871 ms` hero p95.)*
- **`node --experimental-strip-types tools/bench/gpu-checks/sky-living-artefact-signals.ts --headless`:**
  - `living-artefact-failing-great-laptop` (`n = 73`): `p50/p95/p99/max = 0 ms`, `errors: []`
  - `living-artefact-pristine-skip` (`n = 73`): `p50/p95/p99/max = 0 ms`, `errors: []`
  - `living-artefact-wrecked-great-hero` (`n = 73`): `p50/p95/p99/max = 0 ms`, `errors: []`
  - `living-artefact-wrecked-small-artificial` (`n = 74`): `p50/p95/p99/max = 0 ms`, `errors: []`
  - **WCAG 2.2 SC 2.3.1 `--flash-check` (`flashPassed: true`):**
    - `living-artefact-wrecked-great-hero` (`silent-span`, `49` frames, `4970 ms`): `maxFrameGeneralFlashesPerS = 0`, `maxRegionalGeneralFlashesPerS = 0`, `maxFrameRedFlashesPerS = 0`, `maxRegionalRedFlashesPerS = 0`, `maxDeltaL = 0.052`, `passed = true`
    - `living-artefact-wrecked-small-artificial` (`dead-water`, `50` frames, `4935 ms`): `maxFrameGeneralFlashesPerS = 0`, `maxRegionalGeneralFlashesPerS = 2`, `peakGeneralRegionFraction = 0`, `maxFrameRedFlashesPerS = 0`, `maxRegionalRedFlashesPerS = 0`, `maxDeltaL = 0.340`, `passed = true`
- **Visual inspection (`docs/log/gpu/2026-12-08-sky-living-artefact-signals/`):**
  - `great-failing-dusk.png`: clean sunlit vapor venting fan plume on `amber-hollow` rim breach against M1 sky.
  - `great-wrecked-night.png`: paired ion-cyan thruster jets on opposite shadow-plate corners, amber beacon glint, and far-arch plume on `silent-span`.
  - `small-wrecked-artificial.png`: warm amber + cyan fault discharge wisps aligned with dead/dim rail segments and rim breach plume on `dead-water` M1.5 HiFi sky.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check` on owned + log files: PASS (`0` errors)
- `pnpm turbo run typecheck --affected`: PASS (`3/3`: `@arcward/render`, `@arcward/tool-bench`, `@arcward/web`)
- `pnpm --filter @arcward/render exec vitest run --project node`: `85/85` files, `512/512` tests PASS (`schedule.test.ts` `5/5`, `lifecycle.test.ts` `2/2`)
- `pnpm --filter @arcward/tool-bench exec vitest run --exclude 'visual/**'`: `8/8` files, `37/37` tests PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `35/35` files, `211/211` tests PASS
- `pnpm --filter @arcward/web build`: PASS (`404 ms`, `0` errors)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-living-artefact/pass.browser.test.ts src/sky-delighters/pass.browser.test.ts src/frame/renderer.browser.test.ts`: `3/3` files, `12/12` tests PASS (`1.95 s`, `pass.browser.test.ts` `2/2` in `39 ms`)
- Live Cloudflare Preview (`?flags=sky-living-artefact-signals`): pending build check after pushing final commit.

## Findings filed

- `#818`: `docs/tasks/sky-living-artefact-signals.md` missed the `## Needs a real GPU` heading required by `tools/bench/src/discover.ts` (`readNeedsRealGpuSection`); fixed cleanly by `@render-trees` in `PR #819`.
