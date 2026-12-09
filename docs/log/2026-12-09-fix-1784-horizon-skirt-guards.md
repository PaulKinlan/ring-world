# 2026-12-09 — `fix(render/horizon-skirt)`: TAA dynres `sharedColorPass` viewport/scissor, view/upload/destroy lifecycle & `skirt.wgsl` UB guards (#1784)

- **Tool / model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** #1784
- **Branch:** `antigravity/fix-1784-horizon-skirt-guards`

## What changed
1. **`packages/render/src/horizon-skirt/pass.ts`**
   - Coalesced `sharedColorPass` path now resolves viewport and scissor dimensions independently from `hifiCtx.targets.internalWidth` / `internalHeight` (when finite and `>= 1`), falling back independently to `ctx.width` / `ctx.height`, preventing WebGPU out-of-bounds viewport/scissor validation errors under M1.5 TAA dynamic resolution.
   - Standalone render passes move `beginRenderPass(desc)` inside `try` and clear `#colorAttachment.view`, `#depthAttachment.view`, and `#depthReadOnly.view` inside a nested `finally` around `pass?.end()`.
   - `uploadOverview()` prepares the band before mutating `#ringKey`, isolates superseded `prevAlbedo`/`prevHeights` and partial resize `.destroy()` calls in `try/catch`, and commits `#hasCompleteOverview = true` only after all mip `writeTexture` uploads succeed.
   - `destroy()` clears all state references first and isolates `#uniformBuffer`, `#albedoTex`, and `#heightsTex` `.destroy()` calls in independent `try/catch` blocks.
2. **`packages/render/src/horizon-skirt/skirt.wgsl`**
   - Added `skirtSafeNormalize(v, fallback)` (`inverseSqrt(max(len2, 1e-12))` + `select`) and applied it to `skirtWorldNormal()`, `fsPrepass` cylinder-up normal before `octEncode()`, and `fs` water normal `nw`.
   - Replaced `pow(1.0 - rUp, 2.2)` with `select(0.0, pow(max(omr, 1e-6), 2.2), omr > 1e-6)` and `pow(max(dot(R, sunDir), 0.0), 6.0)` with exact `sunDot2 * sunDot2 * sunDot2` to eliminate `pow(0, y)` UB.
   - Guarded `maxMip = max(skirt.tex.z, 0.0)` and `uLo = min(skirt.cam.z, skirt.cam.w)` / `uHi = max(...)` ahead of `clamp()`.
3. **`packages/render/src/horizon-skirt/pass.test.ts`**
   - Added regression tests covering TAA dynamic-resolution full & partial `targets` viewport/scissor fallback, `beginRenderPass` / `pass.end` throw view cleanup, mip-write failure keeping `ready === false`, isolated throwing `destroy()`, and `skirt.wgsl` static guard assertions.

## Checks
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`450` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/`: PASS (`2/2` files, `10/10` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/horizon-skirt/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `751 ms`, `encodeMs=0.006`, `0` validation errors)
