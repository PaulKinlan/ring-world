# Session log: Harden MicroLifePass & UndergroundCavesPass async pipeline init, coalesced viewport, and standalone pass cleanup (#1295)

- **Date:** 2026-12-09
- **Agent:** Antigravity (Gemini 4 Neon, `bank-lip`)
- **Issue:** #1295
- **Branch:** `antigravity/fix-1295-micro-life-caves-lifecycle`

## What changed

Fixed three lifecycle/robustness bugs shared by `packages/render/src/micro-life/pass.ts` and `packages/render/src/underground-caves/pass.ts`:

1. **Async pipeline compilation + `#initToken` stale cancellation:**
   - Upgraded `init()` in both passes to prefer `device.createRenderPipelineAsync(pipeDesc)` (falling back to `device.createRenderPipeline(pipeDesc)` for minimal mock devices), fenced by `#initToken` (incremented in `init()` and `destroy()`). If `destroy()` or a newer `init()` runs while pipeline compilation is awaiting, the stale `paramsBuffer` is destroyed cleanly and stale objects are never committed.
2. **Internal-resolution coalesced viewport/scissor with function guards:**
   - In the coalesced `sharedColorPass` path (`shared && !shared.hasDepth`), both passes now prefer `hifi.targets?.internalWidth ?? ctx.width` and `hifi.targets?.internalHeight ?? ctx.height` (matching TAA dynamic-resolution attachment bounds) and guard `setViewport` / `setScissorRect` with `typeof ... === 'function'`.
3. **`try/finally` standalone pass closure & `colorView` ref cleanup:**
   - Wrapped standalone `ctx.encoder.beginRenderPass(this.#passDesc)` in `try/finally` that always calls `rp?.end()` and clears `this.#colorAttachment.view = undefined` so `colorView` is never retained across frames and passes are never left open on draw errors.
4. **Regression tests:**
   - Extended `packages/render/src/micro-life/pass.test.ts` and `packages/render/src/underground-caves/pass.test.ts` with tests covering stale async init cancellation + buffer reclamation, `targets.internalWidth/Height` coalesced viewport/scissor sizing, and `try/finally` pass closure + `colorAttachment.view` clearing when `draw()` throws.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/render typecheck`: **PASS**.
- `pnpm --filter @arcward/render lint`: **PASS** (`385` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/ src/underground-caves/`: **4/4 files, 17/17 tests PASS**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts src/underground-caves/pass.browser.test.ts`: **2/2 files, 6/6 tests PASS** (`micro-life warm CPU 0.110 ms`, `underground-caves warm CPU 0.120 ms`, budget `0.5 ms`).
