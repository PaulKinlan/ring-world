# 2026-12-09 — Fix `ModelPass` `sharedColorPass` Coalescing, Deferred Buffer Retirement, and Lifecycle Cleanup (`#1431`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)  
**Issue:** `#1431` (`fix(render/models): coalesce ModelPass into sharedColorPass, defer instance-buffer retirement, and harden init/encode cleanup`)  
**Branch:** `antigravity/fix-1431-models-pass-coalesce-retire`

## Root Causes

Auditing `packages/render/src/models/pass.ts` (order `230`, between `TreePass` at `220` and `GroundCoverPass` at `240`) revealed four runtime/TBDR issues:

1. **Unnecessary TBDR color pass break:** Even when `ctx.prepassRan === true` and `ctx.sharedColorPass?.hasDepth === true`, `ModelPass.encode()` always opened a standalone `models.equal` render pass (`beginRenderPass`), forcing a tile store/load break in the middle of the coalesced opaque pass (`TerrainPass -> TreePass -> GroundCoverPass`).
2. **Synchronous `#instanceBuffer.destroy()` hazard & OOM fragility:** `#ensureEntryCapacity()` destroyed the previous `#instanceBuffer` immediately before allocating its replacement. If `setInstances()` grew capacity mid-frame after shadow or prepass draws on the same `GPUCommandEncoder`, WebGPU validation fails on submit with `Destroyed buffer [Buffer "models.instances"] used in a submit`. If replacement allocation threw OOM, the pass also lost its previously valid buffer.
3. **Standalone `beginRenderPass` leak & stale attachment views:** Standalone `encode()` did not wrap `pass.end()` in `try/finally` and left `#color.view` / `#depth.view` / `#depthReadOnly.view` pinned after the pass ended.
4. **Unfenced async `init()` & leaked refcounted resources:** `init()` awaited 7 `createRenderPipelineAsync` calls without an `#initToken` fence or `try/catch` rollback, so overlapping `init()`, mid-init `destroy()`, or pipeline rejection could leak `ShadowResources` / `AmbientResources` refcounts or register a stale shadow caster.

## Changes

- `packages/render/src/models/pass.ts`:
  - Coalesces `ModelPass.encode()` into `ctx.sharedColorPass.encoder` when `useEqual && shared?.hasDepth`, resetting `setViewport` and `setScissorRect` from `ctx.targets.internalWidth/Height` (falling back to `ctx.width/height`) so TAA dynamic resolution stays aligned.
  - Adds zero-allocation 2-slot deferred `#instanceBuffer` retirement (`#retireBufPrev`/`#retireBufNow`, deduplicated per `(encoder, frameSeq)` in `#flushRetired()` so reused GPU-timer encoder proxies still advance slots cleanly, and drained immediately in `destroy()`). Allocates the replacement buffer before retiring the old one so OOM preserves the live buffer.
  - Wraps standalone `beginRenderPass` in `try/finally` that always ends the pass and clears `#color.view`, `#depth.view`, and `#depthReadOnly.view`.
  - Adds `#initToken` stale-init cancellation (bumped in `init()` and `destroy()`) and `try/catch` rollback releasing `ShadowResources` and `AmbientResources` on stale completion or pipeline failure; also destroys `vertexBuffer` in `#upload()` if `indexBuffer` creation throws.
- `packages/render/src/models/pass.test.ts`:
  - Adds 4 deterministic Node unit tests covering `sharedColorPass` coalescing under `2×` TAA dynres (`960×540` vs `1920×1080`), standalone `try/finally` + attachment view cleanup on draw throw, 2-frame deferred `#instanceBuffer` retirement across a reused GPU-timer encoder proxy + OOM survival + `destroy()` drain, and `#initToken` cancellation / rollback for both `ShadowResources` and `AmbientResources`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `pnpm --filter @arcward/render exec biome check .` — PASS (`409` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/` — PASS (**5/5 files, 39/39 tests**, `623 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts` — PASS (**1/1 file, 8/8 tests**, `609 ms`; `4096` instances prepare median `0.240 ms`, worst `0.375 ms`, `0` WebGPU validation errors).
