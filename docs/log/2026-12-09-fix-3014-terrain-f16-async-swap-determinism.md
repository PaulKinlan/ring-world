# 2026-12-09 — Fix `#3014`: Deterministic M1 Specialized Pipeline Pre-Compilation in `TerrainPass`

**Tool / Model:** Antigravity (`light`, `gemini-4-neon-high`)
**Branch:** `antigravity/fix-3014-terrain-f16-async-swap-determinism`
**Issue:** Closes `#3014`

## Root Cause

On Apple Metal 3 (`shader-f16` enabled), `TerrainPass.init(device, ring)` previously compiled the 8 base unspecialized pipelines (`TER_HAS_AO=true, TER_HAS_DETAIL=true, TER_HAS_SUPPRESS=true, TER_HAS_WINDOW_CUTOUT=true`) while leaving `#specM1` empty.

In M1 mode (`surfaces: false`, the default used by `clouds/pass.browser.test.ts:1078` and `shadows/lit-wiring.browser.test.ts:184`):

1. **Frame 1** (`baseline`) missed `#specM1`, rendered using the unspecialized `#pipeline` (`TER_HAS_AO=true`, dynamic `ao: f16`), and kicked off an unawaited background `device.createRenderPipelineAsync(...)` for the active key (`m1Key = 2`: `TER_HAS_AO=0, TER_HAS_DETAIL=1, TER_HAS_SUPPRESS=0, TER_HAS_WINDOW_CUTOUT=0`).
2. **Frame 2 / Frame 4** (`afterDestroy` / `restored`) swapped into the newly compiled specialized `m1Key = 2` pipeline once the async compile completed (for example during `shadowsPass.init()` or `r.setQuality('high')`).
3. With `TER_HAS_AO=0`, Metal AIR constant-folded `ao = 1.0h` and contracted `shadedAlbedo * hemi + (diffuse + spec) * shadow` with different `f16` FMA rounding than dynamic `shadedAlbedo * hemi * ao`, shifting ~327 pixels near sRGB quantization boundaries by `1 U8` (`restoredDiffs = 327` / `afterDestroy !== baseline`).

## Changes

- [`packages/render/src/terrain/pass.ts`](../../packages/render/src/terrain/pass.ts):
  - Pre-compute the initial active M1 specialization key (`initM1Key`) in `TerrainPass.init(device, ring)` from `(ambient.gtaoStrength > 0, detailEnabled, suppressFlatWaterBeforeM > 0, windowBandPairCount(ring) > 0)`.
  - Seed `#specM1` for keys `15` and `31` from the unspecialized base `pipeline` / `pipelineEqual` (`0` extra compiles), and when `!surfacesEnabled && initM1Key !== 15`, pre-compile the active `initM1Key` (`greater`) and `initM1Key | 16` (`equal`) variants in parallel inside the same `Promise.all` (hidden behind the much larger `fs` surfaces shader compile, `0` wall-clock init regression).
  - Track in-flight lazy specialized compilation promises in `#pendingPipelineTasks` (cleared in `.finally()` and `destroy()`) and expose `whenPipelinesReady(): Promise<void>` so runtime state-change callers can deterministically await lazy specialized compiles when needed.
- [`packages/render/src/terrain/pass-lifecycle.test.ts`](../../packages/render/src/terrain/pass-lifecycle.test.ts):
  - Updated existing `passNoF16` assertion to verify M1 `init()` pre-compiles active `greater` + `equal` variants.
  - Added dedicated `#3014` unit test confirming Frame 1 and Frame 2 bind the exact same pre-compiled specialized pipeline object (`0` extra `createRenderPipelineAsync` calls during `encode()`) and verifying `whenPipelinesReady()` settles deferred lazy compiles after `setSuppressFlatWaterBeforeM(...)`.

## Verification

- `biome check` on touched `.ts` files: **PASS** (`0` diagnostics).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/ src/clouds/ src/shadows/`: **`26/26` files, `225/225` tests PASS**.
- Real Apple Metal 3 `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism`:
  - Full suite (`src/terrain/pass.browser.test.ts`, `src/clouds/pass.browser.test.ts`, `src/shadows/lit-wiring.browser.test.ts`, `src/wgsl/wgsl-compile.browser.test.ts`): **`4/4` files, `27/27` tests PASS** in `9.08s`.
  - `3x` consecutive stress runs on `src/clouds/pass.browser.test.ts` + `src/shadows/lit-wiring.browser.test.ts`: **`3/3` runs (`24/24` tests, `0` flakes, `0` pixel diffs)**.
- `node tools/check/src/cli.ts`: **`17/17` guards PASS**.
- `pnpm --filter @arcward/web run build`: **PASS**.
- `#8544` IP cleanliness grep: **`IP_CLEAN`** (`0` hits).
