# 2026-12-09 — Fix #1670: `BuildingPass` re-init `#paramsData` cache reset, `setDrawDistance(NaN)` guard, sync pipeline fallback, and WGSL `pow(0)` / `smoothstep` UB

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1670`
- **Branch:** `antigravity/fix-1670-building-reinit-wgsl`
- **Owned files:**
  - `packages/render/src/building/pass.ts`
  - `packages/render/src/building/building.wgsl`
  - `packages/render/src/building/building.test.ts`

## Changes
1. **Device-loss re-`init()` `#paramsData` cache reset (`packages/render/src/building/pass.ts`):**
   - Reset `this.#paramsData.fill(Number.NaN)` in `init()` and `destroy()` so `destroy()` -> `init()` on a fresh device always uploads `drawDistanceM`/`fadeStart`/`motionScale` to the new `#paramsBuffer` instead of matching the prior cached values and leaving `bParams.config` all zeros.
2. **`setDrawDistance()` & lifecycle hardening (`packages/render/src/building/pass.ts`):**
   - Guarded `setDrawDistance(distM)` with `if (!Number.isFinite(distM)) return;` so `NaN` cannot poison `#drawDistanceM`.
   - Added synchronous `device.createRenderPipeline(pipelineDesc)` fallback when `createRenderPipelineAsync` is absent.
   - Wrapped `shadows?.release()` and `ambient?.release()` in independent `try/catch` blocks in both `init()`'s `catch` and `destroy()`, and nested `try { pass?.end(); } finally { clear views }` in `encode()`.
3. **WGSL `pow(0)` & `smoothstep` bounds guards (`packages/render/src/building/building.wgsl`):**
   - Clamped `let fadeStart = min(max(40.0, bParams.config.y), drawDist - 1.0);` so `smoothstep(fadeStart, drawDist, approxDist)` always satisfies WGSL's `low < high`.
   - Replaced unguarded `pow(ndoth, specPow)` with `select(0.0, pow(max(ndoth, 1e-6), specPow), ndoth > 1e-6)` to eliminate `pow(0.0, specPow)` UB.
4. **Unit tests (`packages/render/src/building/building.test.ts`):**
   - Added regression test covering sync `createRenderPipeline` fallback, non-finite `setDrawDistance`, `destroy()` -> `init()` `building-params` re-upload, and both WGSL guards.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/building/building.test.ts`: **PASS** (`1/1` file, `8/8` tests; `pack 1024 parts = 0.1778 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts`: **PASS** (`1/1` file, `3/3` tests, `738 ms`; `laptop p50=0.0959 ms`, `hero p50=0.1785 ms`)
