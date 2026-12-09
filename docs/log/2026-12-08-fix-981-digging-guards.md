# 2026-12-08 — Fix #981: DigAtlasPool rollback, DiggingPass guards, and digging.wgsl inverseSqrt

- **Tool / model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Issue:** Closes #981 (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-981-digging-guards` (off `origin/main@3e2796f`)

## What was wrong

1. **`packages/render/src/digging/atlas-pool.ts` (`DigAtlasPool.upsert`):**
   - Freed `existing` spans and allocated replacement spans before calling `packDigVertices()` and `device.queue.writeBuffer()`, updating `#slots` only afterwards. If `writeBuffer()` threw synchronously (e.g., lost GPU device), `#slots` still held `existing` while its spans were already freed and replacement spans were leaked, causing subsequent `remove()`/`upsert()` calls to throw `RangeError: double free overlapping previous span`.
2. **`packages/render/src/digging/pass.ts`:**
   - `cloneOrigin()` computed `floorMod(origin.ts0 * TILE_BASE_M, TRIPLANAR_WRAP_M)`, overflowing large finite `ts0` (`1e305`) into `NaN` in GPU instance `modS`.
   - `#releaseGpuResources()` left `#colorAttachment.view`, `#depthWriteAttachment.view`, and `#depthEqualAttachment.view` retaining strong GPU view handles after `destroy()`.
   - `#drainUploads()` did not isolate throws from `meshDensityChunk()` or `pool.upsert()`, letting a single malformed chunk abort `#prepareFrame()` and skip drawing resident chunks.
   - `#prepareFrame()` computed `Math.max(1000, ctx.ring.radiusM)` (`NaN` when `radiusM` is `NaN`) and accepted non-finite `slot.bounds` (`-Infinity..Infinity`) in frustum culling.
   - `encode()` did not wrap `pass.end()` in `try/finally`.
3. **`packages/render/src/digging/surface-nets.ts` (`snapBoundaryToHeightField`):**
   - `h0 + (h1 - h0) * t` could overflow `h1 - h0` to `Infinity` on extreme finite elevation deltas.
4. **`packages/render/src/digging/digging.wgsl`:**
   - `select(vec3(0,0,1), in.localNormal.xyz * inverseSqrt(localLen2), localLen2 > 1e-10)` evaluated `0.0 * inverseSqrt(0.0)` eagerly in the unselected branch on zero normals.

## What changed

- `packages/render/src/digging/atlas-pool.ts`: wrapped vertex packing + `writeBuffer` upload in `try/catch` rebuilding allocator free-lists from pre-upsert `#slots` (`#rebuildFreeListsFromSlots()`) when `!reused`.
- `packages/render/src/digging/pass.ts`: added overflow-safe `wrapTriplanar()` in `cloneOrigin()`, cleared all 3 render-pass attachment `.view` handles in `#releaseGpuResources()`, caught per-chunk remesh/upsert errors inside `#drainUploads()`, guarded finite `radiusM > 1000` and finite `slot.bounds` in `#prepareFrame()`, and wrapped `encode()` draws in `try/finally { pass.end(); }`.
- `packages/render/src/digging/surface-nets.ts`: switched boundary height interpolation to overflow-safe `h0 * (1 - t) + h1 * t`.
- `packages/render/src/digging/digging.wgsl`: clamped `inverseSqrt(max(localLen2, 1e-12))` in `vs`.
- Added TDD regression tests in `packages/render/src/digging/atlas-pool.test.ts` and `packages/render/src/digging/pass.test.ts`.

## Verification

- **TDD red (before fix):** `2 failed | 19 passed (21)` across `src/digging/` (`atlas-pool.test.ts` + `pass.test.ts`).
- **TDD green (after fix):** `3/3` files, `21/21` tests PASS (`313 ms`).
- **Biome (`packages/render/src/digging`):** `9` files, `0` issues.
- **`node tools/check/src/cli.ts`:** PASS (`layers, imports, determinism, task files, wgsl`).
- **`TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`:** `4/4` PASS (`997 ms`).
- **`pnpm --filter @arcward/render exec vitest run --project node`:** `90/90` files, `562/562` tests PASS (`4.75 s`).
- **`pnpm --filter @arcward/web build`:** PASS (`550 ms`).
- **`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts`:** `1/1` file, `4/4` tests PASS (`1.42 s`, Apple Metal 3; `64-chunk warm frame CPU median 0.050 ms`, max `0.070 ms`).
