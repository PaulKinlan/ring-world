# 2026-12-08 — `fix-752-waterfalls-live-wiring` (`Closes #752`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-752-waterfalls-live-wiring`
- **Issue:** `Closes #752`

## Problem

`WaterfallsPass` (`?flags=render-waterfalls`) is auto-discovered by `discoverPasses()`, but nothing in the live render worker (`apps/web/src/integration/worldgen-link.ts`) ever streamed nearby `genWaterNetwork` features into `WaterfallsPass.upsertProvinceFeatures(...)` or called `WaterfallsPass.connectWaterPass(waterPass)`. In addition, `apps/web/src/bench/workers/render.ts` omitted `getFocusS`, leaving bench scenes outside column 0 anchored to `s = 0`.

## Fix

1. **`apps/web/src/integration/worldgen-link.ts`:**
   - Added duck-typed `WaterfallsFeatureTaker` (`upsertProvinceFeatures`, `removeProvinceFeatures`, `clearFeatures`, `connectWaterPass`) and `RapidsTuningTarget` (`setRapidsTuning`).
   - In `onPasses(passes)`: connects active `WaterfallsPass` instances to active `WaterPass` instances via `connectWaterPass(waterPass)`, replays any cached nearby province features on device recovery, and starts nearby province `genWaterNetwork` streaming immediately (without waiting for overview bands or requiring `SkyPass`).
   - Streams up to `WATERFALLS_PROVINCE_WINDOW = 42` nearest provinces around `overviewStartColumn(spec, getFocusS())` at `WATERFALLS_NETWORK_PRIORITY = 100` (`WATERFALLS_IN_FLIGHT = 4` concurrent jobs).
   - Fast-skips `unpackNetwork()` when the packed header's `featureCount === 0`; when `featureCount > 0`, extracts lightweight pre-resolved `lipH` (`levelM[downCell] + dropM` for inland falls/rapids, `groundM[cell] + dropM` for rim/dry cascades) and D8 flow direction (`down[cell]`) so multi-megabyte `WaterNetwork` arrays are never retained.
   - Shares arrived packed buffers with active `inlandWater` overview streaming to avoid duplicate `genWaterNetwork` work.
   - Re-windows automatically on `genTile` completions as the camera flies into new province columns, replacing queued stale columns with nearest-first provinces around the new focus column and enforcing an LRU cap (`WATERFALLS_MAX_PROVINCES = 64`, calling `removeProvinceFeatures(oldestId)` on eviction).
   - Cancels pending jobs, clears cached features, and calls `clearFeatures()` on ring switches (`setRing`) and `onInit` re-initialization.
2. **`apps/web/src/bench/workers/render.ts`:**
   - Wired `getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0)` to match `apps/web/src/workers/render.ts`.
3. **`apps/web/src/integration/worldgen-link.test.ts`:**
   - Added an end-to-end integration test exercising real `discoverJobHandlers().get('genWaterNetwork')` output, `WaterPass` rapids connection, finite `resolveLipH`/`resolveFlowDir` conversion, device-recovery replay, camera-movement re-windowing, `WATERFALLS_MAX_PROVINCES` LRU eviction, and ring-switch cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web run lint`: PASS (`143` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts`: PASS (`1/1` file, `21/21` tests)
- **Live Apple Metal 3 GPU smoke (`Chrome 159.0.8154.6`, `apple · metal-3`, `amber-hollow?class=small&t=0.45`, 360° pan, 8 s, `?flags=render-sky,render-terrain,render-atmosphere,render-water,render-waterfalls`):**
  - `gpu.waterfalls`: **`0.583 ms p50 / 0.757 ms p95`** (`n = 138` timed frames, vs `0.000 ms` unrendered before), `0` console/page/WebGPU errors.
