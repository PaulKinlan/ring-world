# 2026-12-09 — Fix SkyPass, GroundCoverPass, and WaterfallsPass coalesced TAA dynres viewport/scissor & SkyPass deferred overview retirement (#1354)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1354
- **Branch:** `antigravity/fix-1354-sky-gc-wf-dynres`

## What changed
- `packages/render/src/sky/pass.ts`:
  - Sizes coalesced `sharedColorPass` `setViewport` / `setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` and `ctx.targets?.internalHeight ?? ctx.height` (guarded by `Number.isFinite` + `>= 1`) so M1.5 TAA dynamic resolution never exceeds internal attachment bounds.
  - Adds a zero-alloc 2-slot deferred GPU texture retirement queue (`#retireTexPrev`/`#retireTexNow`, flushed once per `encode()`, drained immediately in `destroy()`) for replaced `prevAlbedo`/`prevHeights` textures on overview resizes.
- `packages/render/src/groundcover/pass.ts`:
  - Sizes coalesced `sharedColorPass` `setViewport` / `setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` and `ctx.targets?.internalHeight ?? ctx.height` under TAA dynamic resolution.
- `packages/render/src/waterfalls/pass.ts`:
  - Sizes coalesced `sharedColorPass` `setViewport` / `setScissorRect` from `ctx.targets?.internalWidth ?? widthPx` and `ctx.targets?.internalHeight ?? heightPx` under TAA dynamic resolution.
- `packages/render/src/sky/lifecycle.test.ts`, `packages/render/src/groundcover/pass.test.ts`, `packages/render/src/waterfalls/pass.test.ts`:
  - Added `2×` TAA dynamic-resolution (`output > internal`) coalesced viewport/scissor assertions for all three passes, plus 2-frame deferred overview texture retirement assertions for `SkyPass`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`385` files, `0` issues): PASS
- `@arcward/render` Node (`src/sky/`, `src/groundcover/`, `src/waterfalls/`): **15/15 files, 79/79 tests PASS** (`659 ms`)
- `@arcward/render` Chromium WebGPU (`src/{sky,groundcover,waterfalls}/pass.browser.test.ts`): **3/3 files, 23/23 tests PASS** (`2.65 s`, `waterfalls golden 0.00%`, `sky CPU 0.029 ms`, `groundcover rocks=751`)
