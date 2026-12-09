# 2026-12-09 — `sky`: coalesce `SkyPass` into `sharedColorPass` (`#1219`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1219-sky-coalesce`
**Issue:** `#1219` (`Refs #736`)

## What was done

- **`packages/render/src/sky/pass.ts`:** Coalesces `SkyPass.encode()` directly into `(ctx as HifiFrameContext).sharedColorPass` when `shared?.hasDepth === true` (matching `HifiSkyPass`), resetting viewport and scissor to `(fbW, fbH)` and drawing with `0` extra `beginRenderPass` calls while preserving `boot.sky_first_frame_ms` emission. Clears `#color.view` and `#depth.view` in `finally` on the standalone fallback path.
- **`packages/render/src/sky/lifecycle.test.ts`:** Added unit test verifying `SkyPass` coalesces when `shared.hasDepth === true`, falls back cleanly to standalone `depthReadOnly: true` when `shared.hasDepth === false`, and ends standalone passes via `try/finally` when drawing throws.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`361` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/sky/{lifecycle,boot,guards}.test.ts`): **3/3 files, 17/17 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/sky/pass.browser.test.ts`): **1/1 file, 10/10 tests PASS** (`sky CPU 0.027 ms`, all goldens PASS)
- `pnpm --filter @arcward/tool-bench run bench --visual --hardware` (**Apple Metal 3**, `1920×1080`, exercising M1 `SkyPass` via `no-render-hifi`): **4/4 PASS**
