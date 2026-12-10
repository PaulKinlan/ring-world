# 2026-12-10 — Fix `#2961`: Eliminate per-frame allocations, raw `performance.now()`, and harden standalone fallback in `zodiacal-band` & `sea-phosphor`

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** Closes `#2961`
- **Branch:** `antigravity/fix-2961-zodiacal-phosphor`

## Summary of Changes

1. **`packages/render/src/zodiacal-band/{model,pass,pass.test,pass.browser.test}.ts`:**
   - Added a pre-allocated mutable `result: ZodiacalBandPackResult` slot on `ZodiacalBandScratch` and mutated it in-place on every return path of `packZodiacalBandInto` via `writeZodiacalResult` (zero per-frame heap allocations).
   - Removed `lastEncodeCpuMs` and all raw `performance.now()` calls inside `ZodiacalBandPass.encode()` (satisfying `tools/check` `pr-quality-guards`), added an explicit `!ctx.frameUniforms` guard, and hardened the standalone `beginRenderPass` fallback with `applySharedColorViewport(rp, w, h)` and nested `try/finally` around `rp?.end()` + `#colorAttachment.view = undefined`.
   - Migrated `pass.browser.test.ts` warm frame budget check from `pass.lastEncodeCpuMs` to `measureBudget` from `@arcward/perfkit` (`isSoftwareWebGpuAdapter`-guarded).
   - Updated `pass.test.ts` to capture `vac` values before overwriting `scratch.result`, pin exact `scratch.result` reference reuse, and test standalone `setViewport`/`setScissorRect`, `try/finally` `end()` on throw, and `!ctx.frameUniforms` skip.
2. **`packages/render/src/sea-phosphor/{placement,pass,pass.test}.ts`:**
   - Added a pre-allocated mutable `result: PackSeaPhosphorResult` slot on `SeaPhosphorScratch` and mutated it in-place on both return paths of `packSeaPhosphorInto` (zero per-frame heap allocations).
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` in `SeaPhosphorPass`, routed `simT` through `safeTimeS` (so non-finite `ctx.timeS` clamps cleanly to `0`), and hardened the standalone `beginRenderPass` fallback with `applySharedColorViewport(pass, vpW, vpH)` and nested `try/finally` around `pass?.end()` + clearing attachment views.
   - Updated `pass.test.ts` to pin exact `scratch.result` reference reuse, test standalone `setViewport`/`setScissorRect` & `try/finally` `end()` on throw, and verify non-finite `ctx.timeS` safe fallback.

## Verification
- `biome check packages/render/src/zodiacal-band packages/render/src/sea-phosphor`: **PASS (`9` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **0 errors in `packages/render/src/zodiacal-band/**` and `packages/render/src/sea-phosphor/**`** (only unrelated pre-existing `origin/main` `pr-quality-guards` issues on base)
- `@arcward/render` Node Vitest (`src/zodiacal-band/pass.test.ts`, `src/sea-phosphor/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`3/3` files, `12/12` tests, `1.56 s`)**
  - `zodiacal-band` `packZodiacalBandInto`: `normalised = 0.00101 ms/frame` (`1,011.5 ns/frame`, `< 0.5 ms` CI cap)
  - `sea-phosphor` CPU warm pack: `normalised = 0.0168 ms/frame` (`< 1.5 ms` CI cap)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/zodiacal-band/pass.browser.test.ts src/sea-phosphor/pass.browser.test.ts`): **PASS (`2/2` files, `5/5` tests, `2.73 s`, `0` GPU validation errors)**
  - `zodiacal-band` 1080p high frame encode: `ms = 0.1100`, `normalised = 0.1100`, `f16 = true`, `software = false`
  - `sea-phosphor` 1080p high (`f16 = true, sw = false, drawn = 159, calls = 1`): `p50 = 0.0961 ms`, `p95 = 0.1895 ms`
