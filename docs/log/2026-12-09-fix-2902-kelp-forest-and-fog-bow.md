# 2026-12-09 — Fix `#2902`: `kelp-forest` PRNG bit-shift collapse + standalone viewport & `fog-bow` zero-alloc encode / `perfkit` timing

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-2902-kelp-forest-and-fog-bow`
- **Issue:** Closes `#2902` (`packages/render/src/kelp-forest/*` from `#2849` & `packages/render/src/fog-bow/*` from `#2858`; `sound-mixer` and `ring-atlas` from `#2902` were already resolved on `main` by `#3075` and `#3103`)

## What Changed

1. **`packages/render/src/kelp-forest/placement.ts`:**
   - Added `mixHashU32(h, salt)` avalanche mixer and replaced all 7 bit-shifted `hashUnit(hX >>> N)` calls (`jitterS`, `jitterU`, `topZ`, `frondHalfWidthM`, `phase01`, `swayAmpM`, `amberTint`) with independent salted `mixHashU32(...)` calls so every derived attribute uses the full 24-bit `[0, 1)` range instead of collapsing by `256x` under `>>> 16`.
2. **`packages/render/src/kelp-forest/pass.ts`:**
   - Added 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass(this.#passDesc)` fallback inside the existing nested `try/finally` so HiFi-TAA dynamic resolution renders at the exact internal viewport/scissor.
   - Tightened the `uninitialized` early-exit guard to check `!ctx?.view`, `!ctx.frameUniforms`, and standalone `!ctx.encoder || !ctx.colorView || !ctx.depthView` before writing uniforms or creating a bind group.
3. **`packages/render/src/kelp-forest/pass.test.ts`:**
   - Added full 24-bit distribution spread assertions (`minHalfWidth`/`maxHalfWidth`, `minSway`/`maxSway`, `minAmber`/`maxAmber`, `minModU`/`maxModU`).
   - Tightened the warm-frame `packKelpForestInto` Rule-9 budget assertion to `< 0.5 ms` (`10x` of the `0.05 ms` real budget) with printed normalised output.
   - Added unit assertions verifying standalone fallback 5-arg HiFi-TAA viewport/scissor, `#passDesc` object reuse, and `!ctx.frameUniforms` early-exit (`0` draws).
4. **`packages/render/src/fog-bow/model.ts`:**
   - Added pre-allocated mutable `scratch.result` (`FogBowPackResult`) inside `createFogBowScratch()` and routed all 11 return paths of `packFogBowInto(...)` through `writePackResult(scratch.result, ...)` for `0` per-frame heap allocations.
5. **`packages/render/src/fog-bow/pass.ts`:**
   - Removed `lastEncodeCpuMs` and all 6 raw `performance.now()` calls from `FogBowPass.encode()`.
   - Added `!ctx.frameUniforms` to the `uninitialized` early-exit guard.
   - Upgraded coalesced `applySharedColorViewport` to the 5-arg `(shared.encoder, targetW, targetH, ctx.width, ctx.height)` form and added 5-arg `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` on the standalone `beginRenderPass(this.#passDesc)` fallback inside a nested `try { ... } finally { try { rp?.end(); } finally { this.#colorAttachment.view = undefined as unknown as GPUTextureView; } }`.
6. **`packages/render/src/fog-bow/pass.test.ts` & `packages/render/src/fog-bow/pass.browser.test.ts`:**
   - Asserted `scratch.result` identity reuse (`expect(res).toBe(scratch.result)` / `expect(frozen).toBe(scratch.result)`), standalone 5-arg HiFi-TAA viewport/scissor + `#passDesc` reuse, and `!ctx.frameUniforms` early-exit in `pass.test.ts`.
   - Migrated `pass.browser.test.ts` CPU budget measurement from `pass.lastEncodeCpuMs` to `@arcward/perfkit` `measureBudget(() => renderer.frame(), { rounds: 8, warmups: 2, pauseMs: 5 })` (`capMs = isSoftware ? 50.0 : 5.0`).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/kelp-forest/ packages/render/src/fog-bow/`: **PASS** (`9/9` files, `0` fixes)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/kelp-forest/pass.test.ts src/fog-bow/pass.test.ts`: **PASS** (`2/2` files, `11/11` tests)
  - `kelp-forest` warm `packKelpForestInto`: `normalised=0.0172 ms` (`factor=1.00`, real budget `< 0.05 ms`, Rule-9 10x cap `0.5 ms`)
  - `fog-bow` `packFogBowInto`: `normalised=825.4 ns/frame` (`0.00083 ms`, real budget `< 0.05 ms`, Rule-9 10x cap `0.5 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/kelp-forest/pass.browser.test.ts src/fog-bow/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (Apple Metal 3 hardware GPU): **PASS** (`3/3` files, `5/5` tests in `1.86s`)
  - `kelp-forest` 1080p high (`f16=true`, `sw=false`, `clusters=96`, `calls=1`): `p50=0.0607 ms`, `p95=0.1199 ms` (`n=6`)
  - `fog-bow` 1080p high (`f16=true`, `sw=false`): `warm frame CPU=0.115 ms` (`cap=5 ms`)
  - `wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks)
- `pnpm --filter @arcward/web build`: **PASS** (`1,823` modules)
