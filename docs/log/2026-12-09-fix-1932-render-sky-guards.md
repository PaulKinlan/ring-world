# 2026-12-09 — Fix #1932: Harden `render/sky` WGSL vacuum-wall `smoothstep`/shift/`atan2` UBs, prototype condition key, sync pipeline fallback & isolated teardown

- **Agent / tool:** antigravity previous model (`@terrain-fix`)
- **Issue:** #1932
- **Branch:** `antigravity/fix-1932-render-sky-guards`
- **Owned files:** `packages/render/src/sky/{artificial/artificial.wgsl.ts,sky.wgsl,pass.ts,lifecycle.test.ts}`

## Changes
1. **`packages/render/src/sky/sky.wgsl`**:
   - Fixed `smoothstep(0.0, 0.0, wallHOverR)` WGSL spec UB on vacuum rings (`airOverR == 0.0`) by gating `inAirFrac` on `airOverR > 1e-12`.
   - Guarded `evalSkySurfaceLight()` `smoothstep` edges (`safeAlpha = max(alpha, 1e-5)`, `safeTwHalf = max(twilightHalf, 1e-5)`, `safeTwHi = max(twilightHi, twilightLo + 1e-5)`).
   - Guarded `clamp(log2(...), 0.0, max(sky.overview.z, 0.0))` against negative `sky.overview.z`.
   - Guarded all 8 `atan2(y, x)` call sites (galactic dust, both rim-wall loops, inner ring arch, near/far shadow plates, and star-disc center `cOff == (0,0,0)`) against `atan2(0, 0)` WGSL spec UB.
2. **`packages/render/src/sky/artificial/artificial.wgsl.ts`**:
   - Guarded `skyArtSegValue()` with `if (idx >= 32u) { return 1.0; }` against WGSL shift-by-`>=32u` spec UB.
   - Clamped float inputs `max(..., 1.0)` / `max(..., 0.0)` ahead of `u32(...)` casts in `skyArtSegHealth()`.
   - Guarded `atan2(rpx, -rpz)` against `atan2(0, 0)` UB in `evalAxisLineCore()` and `evalTrackSunCore()`.
3. **`packages/render/src/sky/pass.ts`**:
   - Added sync `device.createRenderPipeline()` fallback in `init()` and `#prewarmSecondary()` when `device.createRenderPipelineAsync` is unavailable.
   - Guarded `CONDITION_SCORE` lookup with `Object.hasOwn(CONDITION_SCORE, ring.condition)` so prototype keys (`'toString'`) cannot coerce to `NaN`.
   - Guarded `skyArtSegValueCpu()` with `if (idx < 0 || idx >= 32) return 1;` to prevent JS mod-32 shift wrap.
   - Added `safeDestroy()` isolating all `.destroy()` calls in `#flushRetired()`, `#drainRetired()`, `#uploadOverviewData()` catch, and `destroy()` after clearing fields.
   - Nested `try { pass?.end(); } finally { clear #color.view & #depth.view }` in `encode()`.
4. **`packages/render/src/sky/lifecycle.test.ts`**:
   - Added regression unit test verifying all WGSL invariants, sync pipeline fallback, prototype condition key safety, nested `pass.end()` throw view cleanup, and isolated multi-resource `destroy()` throws.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec biome check .`: PASS (`466 files`, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/`: **6/6 files, 37/37 tests PASS** (`543 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts src/sky/artificial/artificial.browser.test.ts`: **2/2 files, 11/11 tests PASS** (`2.42 s`, `sky CPU per frame = 0.027 ms`, `0 vs C = 0.00%`).
