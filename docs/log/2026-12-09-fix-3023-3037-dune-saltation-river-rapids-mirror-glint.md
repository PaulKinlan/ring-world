# 2026-12-09 — Fix #3023 & #3037 (render): dune-saltation, river-rapids, and oneill-mirror-glint

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Refs:** `#3023`, `#3037` (follow-up for `#2959`, `#2962`, and `#2965`)
- **Branch:** `antigravity/fix-3023-3037-dune-saltation-river-rapids-mirror-glint`

## What changed

1. **`packages/render/src/dune-saltation/{placement,pass,pass.test}.ts` (`#2962` / `#3037`):**
   - Replaced shifted `hashUnit(h0 >>> ...)` / `hashUnit(h1 >>> ...)` bit-slices (which collapsed 24-bit entropy by up to 256x and correlated attributes) with independent salted `mixHashU32(gS, gU, seedLo, salt)` calls for spawn, jitterS/U, lengthM, liftM, heightM, phase01, speedScale, and warmth.
   - Upgraded coalesced `applySharedColorViewport` to 5-arg `(shared.encoder, targetW, targetH, ctx.width, ctx.height)` and added 5-arg `applySharedColorViewport` to the standalone `beginRenderPass` fallback, plus full `!ctx.frameUniforms` / view / encoder guards and attachment view cleanup in `destroy()`.
   - Added unit regression tests verifying full `[0, 1)` attribute spread across streamers (`heightM`, `warmth`, `speedScale`, `phase01`) and `640x360` standalone dynres viewport/scissor.
2. **`packages/render/src/river-rapids/{placement,pass,pass.test}.ts` (`#2959` / `#3023`):**
   - Eliminated per-frame result and sync-stats object allocations in `RiverRapidsCellCache.sync()` and `packRiverRapidsInto()` by reusing pre-allocated `#syncStats` and `cache.result` scratch objects (`0` warm-frame heap allocations).
   - Added 5-arg `applySharedColorViewport` on the standalone `beginRenderPass` fallback and cleared `#colorAttachment`/`#depthAttachment` views in `destroy()`.
   - Added unit tests asserting object identity reuse (`rA === rB`, `syncA === syncB`) and `640x360` standalone dynres viewport/scissor.
3. **`packages/render/src/oneill-mirror-glint/{model,pass,pass.test,pass.browser.test}.ts` (`#2965` / `#3023`):**
   - Eliminated per-frame `OneillMirrorGlintPackResult` and `makeSkyCameraSetup` allocations in `model.ts` by reusing `scratch.result` and computing the 6 dimensionless cylinder camera scalars inline (`ringFraction` + `clampSkyBasinHeightM`).
   - Removed raw `performance.now()` and `lastEncodeCpuMs` from `encode()`, added `!ctx.frameUniforms` guard, upgraded coalesced + standalone `beginRenderPass` to 5-arg `applySharedColorViewport`, and wrapped `rp?.end()` in nested `try/finally` so `#colorAttachment.view` always clears.
   - Migrated `pass.browser.test.ts` 1080p warm budget check to `@arcward/perfkit` `measureBudget` (`0` software skips) and added unit tests for scratch reuse, missing `frameUniforms`, and `640x360` standalone viewport/scissor.

## Verification

- `pnpm exec biome check packages/render/src/{dune-saltation,river-rapids,oneill-mirror-glint}/` — `13/13` PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` — `0` errors
- `pnpm --filter @arcward/render exec vitest run --project node src/{dune-saltation,river-rapids,oneill-mirror-glint}/pass.test.ts` — `3/3` files, `17/17` PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/{dune-saltation,river-rapids,oneill-mirror-glint}/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — `4/4` files, `8/8` PASS on Apple Metal 3 (`2.30s`; `dune-saltation` `0.060 ms`, `oneill-mirror-glint` `0.0800 ms`, `river-rapids` `p50 = 0.1003 ms`, `f16=true, sw=false`, `0` validation errors)
- `node tools/check/src/cli.ts` — `17/17` PASS
- `pnpm --filter @arcward/web build` — `1,869` modules built cleanly (`986ms`)
