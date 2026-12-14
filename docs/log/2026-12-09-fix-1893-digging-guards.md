# 2026-12-09 — Fix #1893: Harden `render/digging` WASM bounds/traps, atlas-pool & pass destroy/view cleanup, bind-group cache commit & conditional foundation noise

- **Agent / tool:** antigravity previous model (`@terrain-fix`)
- **Issue:** #1893
- **Branch:** `antigravity/fix-1893-digging-guards`
- **Owned files:** `packages/render/src/digging/{wasm/runtime.ts,atlas-pool.ts,pass.ts,digging.wgsl,atlas-pool.test.ts,pass.test.ts,surface-nets.test.ts}`

## Changes
1. **`packages/render/src/digging/wasm/runtime.ts`**:
   - Replaced int32-truncating `align8(n)` (`(n + 7) & ~7`) with `Math.ceil(n / 8) * 8`.
   - Enforced `MAX_WASM_MEMORY_BYTES = 256 * 1024 * 1024` in both `ensureMemory()` and `runSurfaceNetsWasm()` (both initial and dense-checkerboard growth paths).
   - Validated integer/range bounds for `size`, `pad`, `span`, `step`, `sign`, `foundationId`, positive finite `voxelSizeM`, typed-array instances and lengths (`>= size^3`), and returned `vertexCount`/`indexCount` bounds before copying out of linear memory.
   - Wrapped `exp.pass1(...)` and both `exp.pass2(...)` calls in `try/catch`, returning `null` so `meshDensityChunk()` falls back cleanly to `meshDensityChunkTs()` on any unexpected WASM trap.
2. **`packages/render/src/digging/atlas-pool.ts`**:
   - Validated `mesh.normals.length >= mesh.vertexCount * 4` and `mesh.materials.length >= mesh.vertexCount` in `upsert()` (in addition to `positions` and `indices`).
   - Isolated `vertexBuffer.destroy()` in constructor catch (preserving the original index-buffer OOM error) and isolated both `vertexBuffer.destroy()` and `indexBuffer.destroy()` in `destroy()`.
3. **`packages/render/src/digging/pass.ts`**:
   - Added `safeDestroy()` and isolated `#pool`, `#paletteBuffer`, and `#instanceBuffer` cleanup in both `#releaseGpuResources()` and `init()` catch after clearing references.
   - Committed `#bindGroup` and `#cachedFrameUniforms` only after `device.createBindGroup(...)` succeeds in `#ensureBindGroup()` so a throw never poisons `#cachedFrameUniforms` against a stale `#bindGroup`.
   - Nested `try { pass?.end(); } finally { clear #colorAttachment.view, #depthEqualAttachment.view, #depthWriteAttachment.view }` in `encode()`.
4. **`packages/render/src/digging/digging.wgsl`**:
   - Replaced eager `select(0.5, digNoise2Grad(...).x, microFade > 0.01)` in `digFoundationDetail()` with `var brush = 0.5; if (microFade > 0.01) { brush = ...; }` so distant foundation fragments skip 2D gradient noise evaluation.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec biome check .`: PASS (`462 files`, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/`: **3/3 files, 27/27 tests PASS** (`32^3 noisy chunk best=0.259 ms` vs `2 ms` budget).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`587 ms`, `64-chunk warm frame CPU best=0.145 ms` vs `0.5 ms` budget).
