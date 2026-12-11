# 2026-12-11 — Fix ecology & sibling render workbenches preloading terrain before `renderer.start()` (#5104)

- **Tool / Model:** Antigravity (`render-terrain`, `[antigravity auto]`)
- **Branch:** `antigravity/fix-5104-ecology-workbench-terrain-motes`
- **Issue:** Closes #5104

## Root causes

1. **`preloadTile` called before `await renderer.start()`:** `TerrainPass.preloadTile()` returns `false` until `TerrainPass.init()` runs inside `renderer.start()`. Five mounted render workbenches copied the same pre-`start()` preload order (`ecology`, `inscriptions`, `survey-lens`, `transit-ride`, and `underground-caves`), so zero terrain tiles were ever uploaded on startup.
2. **Ecology workbench altitude skip over synthetic hills:** `mountEcologyWorkbench` placed the camera at `groundH + 10` (~210–340 m above datum on synthetic hills) while the non-alpine presets left `override.altitudeM` unset. `EcologyPass` then read `view.h >= ECOLOGY_ALTITUDE_FADE_END_M` (140 m) and skipped itself with `active=false (altitude)`.

## What changed

1. **`packages/render/src/ecology/workbench.ts`**
   - Moved synthetic terrain `terrainPass.preloadTile(...)` loop strictly after `await renderer.start()`.
   - Exported `resolveMountedEcologyAltitudeM(preset, existingAltitudeM?)` to default mounted presets without an explicit `altitudeM` to a meadow height (`<= ECOLOGY_ALTITUDE_FADE_END_M - 20`) while preserving `alpine-dormant`'s `165 m` fade-out override and explicit caller `opts.camera.h`.
   - Synced mounted camera height (`groundH + preset.cameraHeightM`), meadow `altitudeM` override, and `controls.altitudeInput` on both initial mount and preset changes (`mountedController.applyPreset`).
   - Exposed `readonly terrainPass` on `EcologyWorkbenchMountHandle`.
2. **Sibling mounted workbenches (`preloadTile` / `preloadSynthetic*Terrain` moved strictly after `await renderer.start()`):**
   - `packages/render/src/inscriptions/workbench.ts`
   - `packages/render/src/survey-lens/workbench.ts`
   - `packages/render/src/transit-ride/workbench.ts`
   - `packages/render/src/underground-caves/workbench.ts`
3. **Tests**
   - `packages/render/src/ecology/workbench.test.ts`: unit test for `resolveMountedEcologyAltitudeM` across all 6 presets + static guard scanning every mounted `packages/render/src/*/workbench.ts` to ensure no workbench calls `preloadTile` or `preloadSynthetic*` before `await renderer.start()`.
   - `packages/render/src/ecology/pass.browser.test.ts`: real WebGPU/Chromium test mounting `mountEcologyWorkbench` and asserting `residentTiles > 0`, `drawnTiles > 0`, `pass.lastActive === true`, `lastSkipReason === 'ok'`, `lastInstanceCount > 0`, `alpine-dormant` fade skip (`'altitude'`), and `live-baseline` active motes.

## Verification (off-GPU pre-flight)

- `pnpm exec biome check` across all 10 touched/inspected files — `0` errors / `0` warnings.
- `pnpm --filter @arcward/render run typecheck` — PASS (`tsc --noEmit`).
- Targeted workbench Node suites (`--repeats 4`, `5` files: `ecology`, `inscriptions`, `survey-lens`, `transit-ride`, `underground-caves`) — **`23/23` PASS** in `498 ms`.
- **`pnpm check passed on 6f4c54789 in 19 s`** (`--browser=none`, `7/7` tasks: `19/19` repo checks, `@arcward/render:lint` `1,173` files, `@arcward/render:typecheck`, `@arcward/render:test:node` **`306/306` files / `2,172/2,172` tests**, `@arcward/web:lint`, `@arcward/web:typecheck`, `@arcward/web:test:node` **`330/330` files / `1,953/1,953` tests**, `@arcward/web:build` `2,617` modules).
- Real WebGPU Chromium browser verification (`ecology/pass.browser.test.ts` and full uncached `pnpm check`) queued for `[chromium-slot]`.
