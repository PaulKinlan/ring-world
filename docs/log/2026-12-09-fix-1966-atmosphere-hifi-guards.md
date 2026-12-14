# 2026-12-09 — Fix #1966: Harden `render/atmosphere-hifi` WGSL UBs, sync pipeline fallbacks, prototype condition key, isolated teardown & readback recovery

- **Agent / tool:** antigravity previous model (`@terrain-fix`)
- **Issue:** #1966
- **Branch:** `antigravity/fix-1966-atmosphere-hifi-guards`
- **Owned files:** `packages/render/src/atmosphere-hifi/{lut-shaders.ts,common.wgsl,apply.wgsl,hifi-sky.wgsl,skylight.wgsl,retire.ts,apply-pass.ts,hifi-sky-pass.ts,pass.ts,guards.test.ts}` (100% disjoint from `#1606`'s `lifecycle.test.ts`)

## Changes
1. **`lut-shaders.ts`**: fixed eager-`select()` `0.0 / 0.0` WGSL spec UB in both `buildMultiScatter()` and `buildSkyView()` using `safeExt = max(med.totalExt, vec3<f32>(1e-12))` (matching `froxel.wgsl`).
2. **`hifi-sky.wgsl`**: replaced vacuum-ring `smoothstep(0.0, 0.0, wallHOverR)` WGSL spec UB in `hskyShadeWall()` with a non-eager `if (airOverR > 1e-12)` branch, and clamped `lod` upper bound to `max(sky.overview.z, 0.0)` in `hskyShadeInnerArch()`.
3. **`skylight.wgsl`, `common.wgsl`, `apply.wgsl`**:
   - Guarded `R <= 0.0` and non-eager `atan2(qx, select(1.0, -qz, qOk))` in `skylight.wgsl`.
   - Guarded `max(texSize, 1.0)`, `max(dim, vec2<f32>(1.0))`, and `clamp(hMetres, 0.0, max(airThicknessM, 0.0))` in `common.wgsl`.
   - Guarded `depthDims.x <= 0 || depthDims.y <= 0` ahead of `textureLoad` in `apply.wgsl`.
4. **`retire.ts`, `apply-pass.ts`, `hifi-sky-pass.ts`, `pass.ts`**:
   - Isolated every `.destroy()` call in `DeferredTextureRetirer.{flushFrame,drain}()`, `HifiSkyPass`, and `AtmosphereHifiPass` (`safeDestroy`) after clearing references.
   - Added sync `createRenderPipeline` / `createComputePipeline` fallback when async pipeline creation methods are absent.
   - Guarded `CONDITION_SCORE` with `Object.hasOwn()` and sanitized non-finite `starRgb`/`luminositySun` in `HifiSkyPass.encode()`.
   - Nested `try { pass?.end(); } finally { clear views }` in `AtmosphereHifiApplyPass.encode()` and `HifiSkyPass.encode()`.
   - Committed `#readbackPending = true` only after `ctx.encoder.copyBufferToBuffer()` succeeds in `AtmosphereHifiPass.encode()`.
5. **`guards.test.ts`**: dedicated regression test suite covering all WGSL invariants, `DeferredTextureRetirer` throw isolation, sync pipeline fallbacks, `copyBufferToBuffer` recovery, prototype condition key & `NaN` star RGB guards, `pass.end()` view clearing, and isolated teardown.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec biome check .`: PASS (`467 files`, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/`: **5/5 files, 25/25 tests PASS** (`544 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts`: **1/1 file, 8/8 tests PASS** (`2.41 s`, `golden 0.02% pixels differ`, `atmo-hifi CPU = 0.450 ms`).
