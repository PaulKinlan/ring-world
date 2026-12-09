# 2026-12-09 — Fix #1711: `TransitRidePass` sync pipeline fallback, partial-`targets` fallback, isolated view/buffer cleanup, and null-safe `flicker` guard

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1711`
- **Branch:** `antigravity/fix-1711-transit-ride-guards`
- **Owned files:**
  - `packages/render/src/transit-ride/pass.ts`
  - `packages/render/src/transit-ride/types.ts`
  - `packages/render/src/transit-ride/transit-ride.test.ts`

## Changes
1. **`TransitRidePass` lifecycle & fallback hardening (`packages/render/src/transit-ride/pass.ts`):**
   - Added synchronous `device.createRenderPipeline(pipelineDesc)` fallback in `init()` when `createRenderPipelineAsync` is absent.
   - Independently validated `Number.isFinite(tW) && tW >= 1` / `Number.isFinite(tH) && tH >= 1` before overriding `ctx.width`/`ctx.height` on coalesced `sharedColorPass`.
   - Nested `try { rp?.end(); } finally { this.#colorAttachment.view = undefined; }` in standalone `encode()` so a throwing `rp.end()` still clears `#colorAttachment.view`.
   - Wrapped `this.#paramsBuffer?.destroy()` in `try/catch` inside `destroy()` so lost-device throws cannot skip resetting `#pipeline`/`#bindGroup`/`#colorAttachment.view`/stats.
2. **Null-safe `flicker` packing (`packages/render/src/transit-ride/types.ts`):**
   - Guarded optional/missing `input.flicker` in `computeTransitRideUniformsInto()` so a partial telemetry snapshot never throws `TypeError`.
3. **Unit tests (`packages/render/src/transit-ride/transit-ride.test.ts`):**
   - Added regression test covering missing `flicker`, sync `createRenderPipeline` fallback, partial/non-finite `targets.internalWidth/Height` fallback, throwing `rp.end()` view clearing, and throwing `paramsBuffer.destroy()` isolation.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/transit-ride/transit-ride.test.ts`: **PASS** (`1/1` file, `4/4` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/transit-ride/pass.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `242 ms`; `warm frame encode best=0.095 ms`)
