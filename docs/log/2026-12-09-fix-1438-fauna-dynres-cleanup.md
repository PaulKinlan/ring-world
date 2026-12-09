# 2026-12-09 — `fix(render/fauna)` TAA dynres viewport/scissor, attachment cleanup & WGSL guards (`#1438`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1438` (`found,bug,size-S`)
- **Branch:** `antigravity/fix-1438-fauna-dynres-cleanup`

## What changed

Strictly inside `packages/render/src/fauna/`:

1. **`packages/render/src/fauna/pass.ts`**:
   - Guards `sharedColorPass` coalescing with `!hifiCtx.prepassRan` (`Boolean(shared?.hasDepth && !hifiCtx.prepassRan)`) so `FaunaPass` (whose pipeline has `depthWriteEnabled: true` and does not participate in `PrepassPass`) opens its own writable-depth pass under M1.5 rather than binding a depth-writing pipeline into a `depthReadOnly: true` `sharedColorPass` (preventing a WebGPU validation error under default-on M1.5 `render-hifi`).
   - When coalesced into `ctx.sharedColorPass` (M1 / non-prepass), resets `setViewport(0, 0, fbW, fbH, 0, 1)` and `setScissorRect(0, 0, fbW, fbH)` using `ctx.targets?.internalWidth ?? ctx.width` and `ctx.targets?.internalHeight ?? ctx.height` (with `Number.isFinite` + `>= 1` + function checks) so `FaunaPass` never inherits stale viewport/scissor state or output-resolution bounds under TAA dynamic resolution.
   - Moves standalone `beginRenderPass` inside the `try` block and unconditionally clears `this.#colorAttachment.view` and `this.#depthAttachment.view` in `finally` and `destroy()` so destroyed `GPUTextureView` handles are never retained across resizes or throws.
2. **`packages/render/src/fauna/fauna.wgsl`**:
   - Guards `normalize(cylinderRotateNormal(...))` in `vsFauna` and `normalize(in.worldNormal)` / `normalize(frame.sunDir.xyz)` in `fsFauna` against zero-length vectors so degenerate inputs cannot propagate `NaN` into HDR bloom.
   - Falls back to `frame.viewport.zw` when `frame.internalSize.x <= 0.5` before computing `screenUv` for `ambientAt(...)`.
3. **`packages/render/src/fauna/fauna.test.ts`**:
   - Added unit test verifying coalesced `1280×720` internal viewport/scissor sizing under `1920×1080` output (plus `ctx.width`/`ctx.height` fallback when `targets` is omitted), standalone `finally` attachment view cleanup across normal exit, draw throw, and `beginRenderPass` throw, and WGSL guard assertions.

## Checks (`apple · metal-3`)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`414` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/fauna.test.ts`: **PASS** (`1/1` file, `6/6` tests, `pack 1024 fauna = 0.1486 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/fauna/pass.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `699 ms`; `gpu.fauna laptop 1080p p50 = 0.0306 ms, p95 = 0.3456 ms`; `hero 1440p p50 = 0.0461 ms, p95 = 0.3422 ms`; `0` WebGPU validation errors)
