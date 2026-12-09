# 2026-12-09 — Fix `#2928`: Diamond-Dust Order Collision, Karst-Delta Coarse Wrap & Anticrepuscular-Rays Zero-Alloc / Budget Cleanup

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/fix-2928-diamond-dust-karst-delta-anticrepuscular`
- **Issue:** `Closes #2928` (addresses post-merge regressions from `#2871`, `#2875`, `#2876`)

## Changes

1. **`packages/render/src/diamond-dust/` (`#2871`)**
   - Moved `DIAMOND_DUST_PASS_ORDER` from colliding `PASS_ORDER.clouds + 48` (`358`, shared with `warp-streaks`) / `386` to open `PASS_ORDER.clouds + 104` (`414`) in `placement.ts`, doc headers (`pass.ts`, `diamond-dust.wgsl`), `pass.test.ts`, and `pass.browser.test.ts`, and guarded both coalesced/standalone paths in `pass.ts` with 5-arg `applySharedColorViewport`.

2. **`packages/worldgen/src/generators/{braided-delta-v1,karst-towers-v1,karst-delta.test}.ts` (`#2875`)**
   - Updated coarse-LOD longitudinal wrapping to `const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;` in both `braided-delta-v1.ts` and `karst-towers-v1.ts` so non-PoT cylinders (such as `islandThree` L7 `tilesAround0 = 320, step = 128`) do not prematurely wrap coarse tiles back to `ts = 0`.
   - Added non-PoT `islandThree` L7 `ts = 2` regression tests for both generators in `karst-delta.test.ts`.

3. **`packages/render/src/anticrepuscular-rays/{model,pass,pass.test,pass.browser.test}.ts` (`#2876`)**
   - `model.ts`: Added pre-allocated `scratch.result` updated in-place via `setPackResult` so `packAnticrepuscularRaysInto()` allocates zero objects across both active and skipped frames.
   - `pass.ts`: Removed `lastEncodeCpuMs` and all `performance.now()` calls from `encode()`, added `!ctx.frameUniforms` initialization guard, updated shared-path viewport setup to 5-arg `applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height)`, and wrapped the standalone fallback pass in nested `try/finally` with 5-arg `applySharedColorViewport`.
   - `pass.test.ts`: Pinned zero-allocation `scratch.result` reuse on active and skipped frames plus 5-arg `applySharedColorViewport` dynres fallback coverage.
   - `pass.browser.test.ts`: Migrated `1080p high` warm frame CPU budget verification to `@arcward/perfkit` `measureBudget` (`0` software adapter skips, `0` raw `performance.now()`).

## Verification & Measurements

- `pnpm exec biome check` (`12/12` code files + log) — PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/worldgen exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/diamond-dust/ src/anticrepuscular-rays/` — PASS (`2/2` files, `9/9` tests; `packAnticrepuscularRaysInto normalised=836.9 ns/frame (0.00084 ms)`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/` — PASS (`10/10` files, `39/39` tests)
- `pnpm --filter @arcward/render exec vitest run --project node src/index.test.ts` — PASS (`1/1`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` — PASS (`1,706` modules transformed, `1.51s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/diamond-dust/pass.browser.test.ts src/anticrepuscular-rays/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — PASS (`3/3` files, `4/4` tests in `2.20s`):
  - `diamond-dust` (`372`): `warm frame CPU=0.070 ms (f16=true, crystals=109, cacheHit=true, sw=false, cap=5 ms)`
  - `anticrepuscular-rays`: `1080p high frame CPU: norm=0.1000 ms (raw=0.1000 ms, factor=1.00, f16=true, software=false, cap=5 ms)`
  - `wgsl-compile`: `1/1` PASS
