# 2026-12-09 — Fix #1693: Recreate `SceneTargets` & `HifiTargets` on `GPUDevice` change and isolate `texture.destroy()` throws

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1693`
- **Branch:** `antigravity/fix-1693-frame-targets-device-switch`
- **Owned files:**
  - `packages/render/src/frame/targets.ts`
  - `packages/render/src/frame/hifi-targets.ts`
  - `packages/render/src/frame/hifi-targets.test.ts`

## Changes
1. **`HifiTargets` device-switch recovery & `destroy()` isolation (`packages/render/src/frame/hifi-targets.ts`):**
   - Added `#ownerDevice` tracking so calling `ensure(newDevice, ...)` at identical dimensions (including after a partial OOM on the prior device) tears down all textures owned by the prior `GPUDevice` while preserving an active `#depthCopyRequested` flag before allocating on `newDevice`.
   - Wrapped per-texture `destroy()` calls via `safeDestroy()` across `ensureSingleSlot()`, `ensure()`, and `destroy()` so a throwing lost-device `texture.destroy()` cannot leak remaining textures or leave stale `frame.views`/`textures`.
   - Sanitized non-finite / `< 1` extents in `computeRenderTargetsBytes()` to match `ensure()`.
2. **`SceneTargets` device-switch recovery & `destroy()` isolation (`packages/render/src/frame/targets.ts`):**
   - Tracked `#device: GPUDevice | null` and required `this.#device === device` in `ensure()`'s reuse guard so calling `ensure(newDevice, sameW, sameH)` recreates both `color` and `depth` targets on the new device.
   - Wrapped `color.destroy()` / `depth.destroy()` in independent `try/catch` blocks inside `ensure()`'s catch and `destroy()`.
3. **Unit tests (`packages/render/src/frame/hifi-targets.test.ts`):**
   - Added regression test verifying `HifiTargets` and `SceneTargets` recreate all targets on `GPUDevice` change at identical dimensions (preserving `depthCopyRequested`), isolate throwing lost-device `destroy()` calls, and sanitize non-finite `computeRenderTargetsBytes()` dimensions.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/hifi-targets.test.ts`: **PASS** (`1/1` file, `11/11` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts`: **PASS** (`1/1` file, `4/4` tests, `453 ms`)
