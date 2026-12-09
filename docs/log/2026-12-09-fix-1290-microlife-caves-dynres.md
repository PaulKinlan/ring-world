# 2026-12-09 — Size coalesced sharedColorPass viewport/scissor from internal targets under TAA dynres in MicroLifePass & UndergroundCavesPass (#1290)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1290-microlife-caves-dynres`
Issue: `#1290`

## What changed

1. **`packages/render/src/micro-life/pass.ts` & `packages/render/src/underground-caves/pass.ts`:**
   - Sized coalesced `shared.encoder.setViewport` and `shared.encoder.setScissorRect` from `targets.internalWidth` / `targets.internalHeight` (falling back to `ctx.width` / `ctx.height` when `targets` is absent) with `typeof ... === 'function'` guards, fixing a hard WebGPU validation error whenever M1.5 TAA dynamic resolution scales internal targets below output `ctx.width`/`ctx.height`.
   - Upgraded `init()` to use `await device.createRenderPipelineAsync(...)` (falling back to `createRenderPipeline` on minimal mocks) with `#initToken` stale-init cancellation so overlapping `init()`/`destroy()` never leaks `paramsBuffer` or installs stale pipelines.
   - Wrapped standalone `ctx.encoder.beginRenderPass(this.#passDesc)` in `try/finally` calling `rp.end()` and clearing `this.#colorAttachment.view`.
2. **Tests (`packages/render/src/micro-life/{pass.test.ts,pass.browser.test.ts}`, `packages/render/src/underground-caves/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node unit tests for `targets.internalWidth/Height` coalesced viewport/scissor, stale async `init()` cancellation, and `try/finally` standalone pass cleanup + `#colorAttachment.view` clearing on draw throw.
   - Added live Chromium WebGPU `2×` TAA dynamic-resolution regression tests (`128×72` internal targets vs `256×144` output `ctx.width/height`) proving `0` WebGPU validation errors on coalesced `sharedColorPass` draws.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint` (`biome check .`, 385 files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/ src/underground-caves/`: **4/4 files, 17/17 tests PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts src/underground-caves/pass.browser.test.ts`: **2/2 files, 6/6 tests PASS** (`1.73 s`, `0` WebGPU validation errors under `2×` TAA dynamic resolution, `micro-life` `0.135 ms` / `underground-caves` `0.210 ms`)
