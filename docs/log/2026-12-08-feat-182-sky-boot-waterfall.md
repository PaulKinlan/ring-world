# Session log — Sky-First Boot Waterfall Tracking & Async WebGPU Pipeline Pre-Warming (`#182`)

- **Date:** 2026-12-08
- **Agent:** `antigravity gemini-pro-next` (`player-controller`)
- **Issue:** Closes `#182`
- **Branch:** `antigravity/feat-182-sky-boot-waterfall` (based on `a9f5113`)

## What changed (5 files)

1. **`packages/render/src/sky/pass.ts`**:
   - Added `SkyLightKindIndex` (`0 | 1 | 2`) and pure `skyLightKindForRing(ring)` mapping `squares -> 0`, `orbital -> 1`, `artificial -> 2` matching `@arcward/light` `lightUniforms()`.
   - Changed `SkyPass.init(device, ring)` to create the uniform buffer, sampler, and procedural stand-in overview upload upfront (overlapping GPU upload with shader compile), `await` **only** `device.createRenderPipelineAsync` for the active ring's lighting scheme on the boot critical path, and pre-warm the remaining two lighting schemes asynchronously in the background (`#prewarmSecondary`, guarded by `#compileGen` against stale post-`destroy()` resolutions).
   - Added a synchronous `device.createRenderPipeline` fallback inside `encode()` strictly if a caller switches lighting schemes and renders before background warm-up resolves (preserving 100% zero-drop synchronous `setRing()` behavior).
   - Added one-shot `boot.sky_first_frame_ms` obs telemetry on the first encoded sky frame (`{ ms, initMs, pipelineMs, lightKind, overviewReady }`), distinguishing internal stand-in overview uploads from external `uploadOverview()` calls.
2. **`packages/render/src/sky/boot.test.ts`** (new):
   - Unit tests verifying `skyLightKindForRing`, active-scheme-only `init()` await, background secondary `createRenderPipelineAsync` pre-warming, one-shot `boot.sky_first_frame_ms` (both stand-in and real-overview cases), synchronous scheme-switch fallback, and late-resolution safety.
3. **`apps/web/src/integration/worldgen-link.ts`** & **`worldgen-link.test.ts`**:
   - Added one-shot `boot.overview_ready_ms` obs telemetry when the initial ring's overview bands finish uploading (both cold-computed and cache-hit paths).
   - Added one-shot `boot.terrain_ready_ms` obs telemetry when the first `genTile` job resolves, hooking `pool.submit` in place (preserving object identity for `setJobPool(pool)`) and restoring the original `submit` immediately on first completion for zero steady-state overhead.
4. **`docs/log/2026-12-08-feat-182-sky-boot-waterfall.md`**: This log.

## Scope & disjointness

- Zero edits to `packages/core/**`, `packages/render/src/frame/**` (`PR #564`), `packages/render/src/terrain/**` (`PR #600`), or `packages/render/src/sky/{sky.wgsl,geometry.ts,pass.browser.test.ts}` (`PR #623`).

## Checks & measurements

- `pnpm exec biome check` (4 code/test files): pass, 0 errors/warnings.
- `pnpm --filter @arcward/render typecheck`: pass.
- `pnpm --filter @arcward/web typecheck`: pass.
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/sky/boot.test.ts src/sky/geometry.test.ts src/sky/overview.test.ts`: `3/3` files, `15/15` tests pass (`359 ms`; `boot.test.ts` `3/3` in `74 ms`).
- `pnpm --filter @arcward/web exec vitest run src/integration/worldgen-link.test.ts`: `1/1` file, `18/18` tests pass (`137 ms`).
- `pnpm --filter @arcward/web build`: pass (`285 ms`).
- `pnpm --filter @arcward/render exec vitest run src/sky/pass.browser.test.ts`: `1/1` file, `9/9` tests pass in **`443 ms`** (`1.95 s` total on Apple Metal 3; `great-night` `0.74%`, `tuned-night` `1.32%`, `great-ring precision` `0.03% / 0.00%`, `sky CPU` `0.016 ms`).
