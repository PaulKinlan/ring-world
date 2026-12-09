# 2026-12-09 — Fix #1469: Defer SurfaceLibrary tier texture-array retirement and clear TerrainPass attachment views in finally

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1469
- **Branch:** `antigravity/fix-1469-terrain-surfaces-retire`

## What changed

1. **`packages/render/src/terrain/materials/library.ts`**
   - Replaced synchronous `prevNormal.destroy(); prevHr.destroy();` inside `allocateTierArrays()` with a zero-alloc 2-slot deferred retirement queue (`retirePrevNormal`/`retirePrevHr`, `retireNowNormal`/`retireNowHr`) exposed via `SurfaceLibrary.flushRetired()` and drained unconditionally in `destroy()`. This prevents live quality toggles (`low <-> high`) with a cached manifest from destroying texture arrays still referenced by an in-flight command buffer or earlier pass on the same encoder.
2. **`packages/render/src/terrain/pass.ts`**
   - Calls `this.#surfaces?.flushRetired()` once per frame in `#prepareDraws()` alongside `cache.flushRetired(ctx.encoder)`.
   - Moves `beginRenderPass(desc)` inside `try` in `TerrainPass.encode()` and unconditionally clears `#color.view`, `#depth.view`, and `#depthReadOnly.view` in `finally` across normal exit, draw throws, and `beginRenderPass` throws.
3. **Tests**
   - `packages/render/src/terrain/materials/materials.test.ts`: verified 2-frame deferred destruction across initial tier swap and cached-manifest live quality toggle, plus immediate reclamation on `destroy()`.
   - `packages/render/src/terrain/pass-lifecycle.test.ts`: verified `#color.view`, `#depth.view`, and `#depthReadOnly.view` are cleared in `finally` across normal writable-depth pass, `prepassRan: true` draw throw, and `beginRenderPass` throw.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`426` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/` — PASS (`10/10` files, `77/77` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/materials/materials.browser.test.ts` — PASS (`1/1` file, `2/2` tests)
