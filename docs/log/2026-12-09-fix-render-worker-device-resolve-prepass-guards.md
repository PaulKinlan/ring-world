# Defensive Guards: Render Worker, Device, Resolve, Prepass, and WGSL Helpers

**Who:** `[antigravity hydrogen-l-tf-high]`
**Issue:** `Refs #1644`
**Branch:** `antigravity/fix-render-worker-device-resolve-prepass-guards`

## Summary of Changes

1. **`packages/render/src/device/`**
   - `device.ts`: validate `gpu.requestAdapter` and `adapter.requestDevice` method presence before invoking, guard `adapter.features?.has` method calls, and handle non-iterable `device.features` safely without throwing `TypeError`.
   - `gpu-timer.ts`: guard `setSegments(!Array.isArray)`, enforce `Number.isInteger(index)` in `beginSegment`, validate `encoder.resolveQuerySet` / `encoder.copyBufferToBuffer` in `resolve`, reset `rb.state = 0` if synchronous `mapAsync()` throws in `afterSubmit()`, and isolate `destroy()` calls per resource so one lost-device throw does not skip remaining cleanup.
   - `vram.ts`: reject non-object device arguments cleanly in `attachVramTracker` and return `null` in `vramTrackerFor`; guard `VramGovernor.setQuality` / `evaluate` with `Object.hasOwn(QUALITY_LEVEL_OF, quality)` so invalid or prototype-key quality values never corrupt quality state.

2. **`packages/render/src/prepass/pass.ts`**
   - Guard nullish/malformed `FrameContext`, missing `ctx.encoder.beginRenderPass`, and non-array `ctx.passes` before dereferencing render targets or pass loops.

3. **`packages/render/src/resolve/`**
   - `jitter.ts`: guard nullish/non-object `out` and `viewProj` parameters in `jitterPx`, `jitterNdc`, and `applyJitter`.
   - `dynres.ts`: validate constructor `opts` object and make `Number.isFinite(intervalMs)` explicit in `frame`.
   - `reproject.ts`: guard nullish/non-object `out`/`invViewProj`/`prevViewProj` and non-finite inputs in `reprojectFromDepth`, and guard nullish `out` in `rgbToYCoCg`, `yCoCgToRgb`, `toneFwd`, and `sane` without changing valid finite math.
   - `pass.ts`: guard `toQualityLevel` via `Object.hasOwn(QUALITY_LEVEL_OF, quality)`, validate constructor `opts` and `setTuning` objects, guard `frameHooks.jitter` output buffer, wrap all of `ResolvePass.init` (including pipeline creation) in `try { ... } catch { this.destroy(); throw err; }`, and guard missing `ctx` / `ctx.encoder.beginRenderPass` / views / `frameUniforms` cleanly in `encode`.

4. **`packages/render/src/wgsl/`**
   - `compose.ts`: skip non-string fragments safely (`typeof part !== 'string'`).
   - `cylinder.ts`: guard `!Number.isFinite(x)` in `sincSafe` and non-finite `radiusM` (`Math.max(1000, NaN) -> NaN`) in `cylinderCamRelPos` and `cylinderRotateNormal`, with zero WGSL string changes.
   - `depth.ts`: guard nullish `invViewProj` and non-finite coordinates in `unprojectReversedZ`, with zero WGSL string changes.

5. **`packages/render/src/worker.ts`**
   - Guard nullish `MessageEvent` and array-shaped payloads (`!isMessage(m) || Array.isArray(m)`) in `onMessage`.
   - Guard `setRing` spec payloads (`object && !Array.isArray`) before invoking `hooks.onRing` or `renderer.setRing`.
   - Validate finite numeric / enum bounds in `apply` (`resize`, `setArtificialRepairs`, `setQuality`, `captureFrame`, `setShaderDebug`, `probeShaderDebug`), nullish `snapshots`, and non-array `flags` in `init`.

6. **Tests (`0` raw `performance.now()`)**
   - Added Node regression assertions across `device/{device,gpu-timer,vram}.test.ts`, `prepass/pass.test.ts`, `resolve/{jitter,dynres,reproject,pass}.test.ts`, `wgsl/wgsl.test.ts`, and `worker.test.ts`.

## Verification

- `pnpm biome check --write packages/render/src/device packages/render/src/prepass packages/render/src/resolve packages/render/src/wgsl packages/render/src/worker.ts packages/render/src/worker.test.ts`: PASS (`31` files, `0` fixes/errors).
- `pnpm --filter @arcward/render lint`: PASS (`542` files).
- `pnpm --filter @arcward/render typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`150 passed (150)` files, `966 passed (966)` tests, `6.50s`).
