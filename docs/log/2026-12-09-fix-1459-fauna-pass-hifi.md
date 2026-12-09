# Log: fix(#1459) — FaunaPass M1.5 read-only sharedColorPass validation fix, shadows.flush(), internal viewport, view cleanup & WGSL normalize guards

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts`)
- **Issue:** `Closes #1459`
- **Branch:** `antigravity/fix-1459-fauna-pass-hifi`

## What I did

1. **Fixed M1.5 `depthReadOnly: true` `sharedColorPass` WebGPU validation error (`packages/render/src/fauna/pass.ts`):**
   - Gated `coalesced` on `Boolean(shared?.hasDepth && hifiCtx.prepassRan !== true)` so under M1.5 (`prepassRan === true`), `FaunaPass` flushes TerrainPass's read-only-depth shared pass and draws creatures in a depth-writable render pass (avoiding WebGPU's `depthWriteEnabled: true` inside `depthReadOnly: true` validation error while keeping creature self-occlusion and scene depth intact).
   - Applied TAA dynamic-resolution internal-target `setViewport`/`setScissorRect` (`hifiCtx.targets ? hifiCtx.targets.internalWidth : ctx.width`, `internalHeight : ctx.height`, guarded by `Number.isFinite`, `>= 1`, and function checks) on coalesced non-prepass draws.
   - Called `this.#shadows.flush()` before `setBindGroup(1, this.#shadows.bindGroup)`.
   - Cleared `#colorAttachment.view` and `#depthAttachment.view` unconditionally in `finally` (with `pass?.end()`) and in `destroy()`.
2. **Guarded zero-length normalizations (`packages/render/src/fauna/fauna.wgsl`):**
   - Guarded `cylinderRotateNormal(...)`, `in.worldNormal`, and `frame.sunDir.xyz` lengths (`> 1e-8`) before normalizing in `vsFauna` and `fsFauna`.
3. **Added Node & WebGPU regression tests (`packages/render/src/fauna/{pass.test,pass.browser.test}.ts`):**
   - Node unit tests verify M1.5 `prepassRan === true` skips read-only `sharedColorPass` and clears attachment views in `finally` on exit & throw, non-prepass coalesces with `960×540` TAA dynres viewport/scissor, and WGSL contains zero-length `normalize` guards.
   - WebGPU browser test executes `FaunaPass` alongside an active `depthReadOnly: true` `sharedColorPass` with `prepassRan: true` and verifies `0` WebGPU validation errors.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`biome check .`): **PASS** (`427` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/`: **2/2 files, 7/7 tests PASS** (`1.14 s`, `pack 1024 fauna: 0.1799 ms` vs `0.250 ms` budget)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/fauna/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`710 ms`, `laptop p95 = 0.0452 ms`, `hero p95 = 0.1642 ms`, `0` WebGPU validation errors)
