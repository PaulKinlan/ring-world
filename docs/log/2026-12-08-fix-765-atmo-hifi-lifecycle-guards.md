# 2026-12-08 — `fix-765-atmo-hifi-lifecycle-guards` (`Closes #765`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-765-atmo-hifi-lifecycle-guards`
- **Issue:** `Closes #765`

## Audit Summary (`#725` + `#753`)

- **`#725` (`100b39b`, artificial-light repair UI/render/web wiring):** audited clean across `packages/light/src/artificial/{artificial,inspect}.ts`, `packages/ui/src/panels/survey-readout/{panel,format}.ts`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`, and `packages/render/src/{worker.ts,frame/uniforms.ts,sky/light-compat.ts}` (`destroyed` checks, `offRepairs` teardown, `0..23` integer segment bounds, `>>> 0` masks, finite guards all present).
- **`#753` (`09de987`, `atmo-hifi` `HifiSkyPass` & `AtmosphereHifiApplyPass`):** found and fixed 3 concrete bugs in `packages/render/src/atmosphere-hifi/{hifi-sky-pass,apply-pass}.ts`:

## Changes

1. **`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`:**
   - Fixed `setRing(ring)` to always refresh the procedural stand-in overview (`generateStandInOverview(ring)`) matching M1 `SkyPass.setRing`, instead of getting permanently stuck on Ring A's uploaded overview map after `uploadOverview()`.
   - Moved `#paramsBuffer` and `#overviewSampler` creation post-await inside `try { ... } catch (err) { this.destroy(); throw err; }` in `init()`, and wrapped `#heightsTex` allocation in `#uploadOverviewData()` to destroy `#albedoTex` if the second texture allocation throws.
   - Tracked `#boundLutSampler` in bind-group caching (and reset on texture resize / `destroy()`).
   - Guarded `clamp()`, `smoothstep()`, and `encode()` against non-finite camera/ring inputs so `NaN` cannot poison GPU uniforms.
2. **`packages/render/src/atmosphere-hifi/apply-pass.ts`:**
   - Assigned `#device`, `#layout`, and `#pipeline` post-await in `init()` so rejected pipeline compilation leaves zero zombie state.
   - Tracked `#boundParamsBuffer` and `#boundLutSampler` in bind-group caching (and cleared in `destroy()`).
3. **`packages/render/src/atmosphere-hifi/lifecycle.test.ts`:**
   - Added regression test covering `setRing` overview refresh after `uploadOverview()`, non-finite guards, `lutSampler`/`paramsBuffer` bind-group invalidation, async pipeline rejection cleanup, and partial overview texture allocation cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck` & `lint`: PASS (`318` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/`: PASS (`4/4` files, `13/13` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts`: PASS
