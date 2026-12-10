# 2026-12-09 — Canyon Swifts (`#3094` / `#3020`) & Green Flash (`#3105` / `#3021`) Zero-Alloc Encode, Viewport & Perfkit Fixes

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/fix-3094-3105-canyon-swifts-green-flash`

## What Changed

1. **`packages/render/src/canyon-swifts/{placement,pass,pass.test}.ts` (`Closes #3094`, `#3020`)**
   - Replaced `ringCacheKey(ring)` array + `.join('|')` string allocations with scalar ring fingerprint comparisons (`syncRingFingerprint` comparing `seed`, `circumferenceM`, `widthM`, `ends`, `bands`, `generator`, `condition`) invalidating both ground and cell caches cleanly with zero heap allocations.
   - Added a pre-allocated mutable `scratch.result` (`PackCanyonSwiftsResult`) slot updated via `setPackResult(...)` so `packCanyonSwiftsInto(...)` allocates zero objects on every call.
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` on `CanyonSwiftsPass`, moved `beginRenderPass` inside `try/finally` with handle clearing, added 5-arg `applySharedColorViewport(...)` on the standalone fallback path, and guarded `!ctx?.frameUniforms` (plus `colorView`/`depthView`/`encoder`) before `createBindGroup`.
   - Added unit tests pinning `scratch.result` reuse identity, scalar ring fingerprint invalidation, standalone HiFi-TAA viewport scaling, `#passDesc` reuse, and missing `frameUniforms` gating.

2. **`packages/render/src/green-flash/{model,pass,pass.test,pass.browser.test}.ts` (`Closes #3105`, `#3021`)**
   - Added a pre-allocated mutable `scratch.result` (`GreenFlashPackResult`) slot in `createGreenFlashScratch()` and mutated it via `setGreenFlashResult(...)` across all return paths in `packGreenFlashInto(...)` (eliminating per-frame result object allocations).
   - Removed raw `performance.now()` and `lastEncodeCpuMs` tracking from `GreenFlashPass.encode()`, added `!ctx.frameUniforms` early-exit before `createBindGroup`, upgraded coalesced `applySharedColorViewport(...)` to 5 args `(shared.encoder, targetW, targetH, ctx.width, ctx.height)`, and applied 5-arg `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` inside `try/finally` on the standalone fallback path.
   - Migrated `pass.browser.test.ts` CPU budget measurement to `@arcward/perfkit` `measureBudget(() => renderer.frame(), ...)` and added unit tests for `scratch.result` identity reuse, `!ctx.frameUniforms`, and standalone 5-arg viewport + `#passDesc` reuse.

## Verification
- `pnpm exec biome check packages/render/src/canyon-swifts/ packages/render/src/green-flash/`: PASS (9 files, 0 issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (0 errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/canyon-swifts/pass.test.ts src/green-flash/pass.test.ts`: PASS (2/2 files, 12/12 tests; `[green-flash] packGreenFlashInto normalised=37959.0 ns/frame (0.03796 ms)`, `cpu.canyon-swifts warm pack: 0.0540 ms norm`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/canyon-swifts/pass.browser.test.ts src/green-flash/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (3/3 files, 6/6 tests in 2.45s on Metal 3: `canyon-swifts p50=0.0408 ms p95=0.6609 ms f16=true sw=false drawn=144`; `green-flash warm frame CPU=0.0950 ms f16=true sw=false`)
- `node tools/check/src/cli.ts`: PASS (16/16 checks)
- `pnpm --filter @arcward/web build`: PASS
