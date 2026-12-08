# 2026-12-08 — Fix #675 (`packages/render` trees & groundcover lifecycle and input guards)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #675 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-675-render-trees-groundcover-guards`

## Summary

Proactive audit of `packages/render/src/{trees/**,groundcover/**}` (leaving all `obs.count(...)` lines untouched to stay 100% conflict-free with `#592`) identified concrete GPU lifecycle leaks, premature impostor readiness bugs, and non-finite input hazards. All were fixed with Node + WebGPU regression tests:

1. **`packages/render/src/groundcover/pass.ts`:**
   - `init()` releases prior GPU resources via `#destroyGpuResources()` (preserving `#externalSource`) and tracks `#initGen` to prevent > 3 MB VRAM leaks on re-init and cancel stale async pipeline assignments after `destroy()`.
   - `readClumpCount()` wraps `mapAsync`/`getMappedRange` in `try / finally` so staging `GPUBuffer` is always unmapped (guarded) and destroyed on readback failure.
   - Constructor and `setWindStrength()` guard `Number.isFinite`; `#dispatchScatter()` checks `if (!grid.enabled || grid.instanceCount <= 0)` before calling `fallbackSource.updateForWindow(...)`; `destroy()` clears cached `GPUTextureView` refs.
2. **`packages/render/src/groundcover/cell.ts`:**
   - `computeFadeFactor`, `effectiveCellDensity`, `clumpAmplitude`, and `computeGridFrameInto` guard non-finite inputs cleanly (disabling grid framing or returning `0`).
3. **`packages/render/src/trees/pass.ts`:**
   - `init()` tracks `#initGen` across both `await ImpostorAtlas.create(...)` (destroying the newly created atlas immediately if `destroy()` raced) and `await Promise.all([...13 pipelines...])`, preventing ~45 MB VRAM leaks on cancel-during-init.
   - Constructor and `setWindStrength()` guard non-finite `windStrength` and `bakeViewsPerFrame`; `#handleMeshReady` only enqueues slots `< impostors.maxLayers`; `destroy()` clears cached `GPUTextureView` refs.
4. **`packages/render/src/trees/impostors.ts`:**
   - `ImpostorAtlas.create()` destroys `uniformBuffer` in `catch` if `createRenderPipelineAsync` rejects; exposes `maxLayers`; clears attachment views in `destroy()`.
   - `ImpostorBakeQueue.enqueue()` validates non-negative integer slots; `take()` guards non-finite `maxViews`; `encodePending()` calls `queue.unmarkReady(layer)` if an unready or out-of-range layer is skipped so `isReady()` never returns `true` for unbaked layers.
   - `impostorBoundingSphere()` and `selectImpostorView()` guard non-finite inputs.
5. **`packages/render/src/trees/residency.ts`:**
   - `packPlantTile()` skips instances with non-finite `ds`/`du`/`h`/`yaw`/`scale` or `scale <= 0` and guards non-finite `tint` and `clampU16(NaN)`.
   - `selectPlantTilesInto()` guards non-finite `maxDistM`, `cam`, `ring`, and frustum angles; `PlantTilePool` constructor and `PlantResidency.reconfigure()` guard non-finite `capacity` / `maxOutstanding`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`229` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/ src/trees/`: **8/8** files, **42/42** tests PASS (`331 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts src/trees/pass.browser.test.ts`: **2/2** files, **12/12** tests PASS (`1.98 s`)
