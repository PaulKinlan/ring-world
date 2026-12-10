# 2026-12-10 — Fix #3014: Deterministic async specialized pipeline settling in TerrainPass

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Issue:** #3014
- **Branch:** `antigravity/fix-3014-terrain-async-f16-pipelines`

## Root Cause
`TerrainPass.#resolveSpecializedPipeline()` compiles specialized override-constant variants (`fsM1`, `fs`, `fsSurfacesFar`, `fsPrepass`, `fsPrepassFar`) lazily via fire-and-forget `device.createRenderPipelineAsync(...)` on the first frame that requests a key, returning the unspecialized baseline pipeline for that frame. On Apple Metal 3 with `shader-f16` enabled, constant-folding in the specialized variant produces `±1 U8` rounding differences compared to the unspecialized fallback. In `clouds/pass.browser.test.ts:1078` and `shadows/lit-wiring.browser.test.ts:112,184`, the baseline frame rendered through the unspecialized fallback while subsequent restored frames rendered through the newly compiled specialized variant, causing intermittent `restoredDiffs = 327` / `1-U8` pixel mismatches.

## Changes
1. `packages/render/src/terrain/pass.ts`:
   - Tracked in-flight `#resolveSpecializedPipeline()` promises in `#pendingSpecPromises` (zero extra allocations on warm frames).
   - Added `readonly pendingSpecializedPipelineCount` and `async waitForPendingPipelines(): Promise<void>` (woken immediately if `destroy()` or re-`init()` invalidates `#initToken`).
2. `packages/render/src/clouds/pass.browser.test.ts`:
   - Primed a warmup frame + `await terrain.waitForPendingPipelines()` before capturing `baseline`, and awaited `terrain.waitForPendingPipelines()` after restoring `'low'` quality before capturing `restored`.
3. `packages/render/src/shadows/lit-wiring.browser.test.ts`:
   - Primed a warmup frame + `await terrain.waitForPendingPipelines()` before capturing baseline frames in both live-wiring WebGPU tests.
4. `packages/render/src/terrain/pass-lifecycle.test.ts`:
   - Verified `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` both when deferred async compilation settles normally and when `destroy()` interrupts an in-flight compilation.

## Verification
- `biome check` on all 4 modified TS files: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **0 errors in touched files**
- `@arcward/render` Node Vitest (`src/terrain/pass-lifecycle.test.ts`): **PASS (1/1 file, 14/14 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/shadows/lit-wiring.browser.test.ts`, `src/clouds/pass.browser.test.ts`): **PASS (2/2 files, 8/8 tests — verified across repeated consecutive runs with 0 `restoredDiffs` and 0 `1-U8` mismatches)**
