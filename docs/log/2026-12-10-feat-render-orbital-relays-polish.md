# 2026-12-10 — M6 Orbital Relays Render Pass Polish (`?flags=orbital-relays`, order `333`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#132`)
- **Branch:** `antigravity/feat-render-orbital-relays-polish`
- **Owned Scope:** `packages/render/src/orbital-relays/**` + this new log file.

## What Changed

1. **`packages/render/src/orbital-relays/model.ts`:**
   - Exported `orbitalRelaysOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` via `windowBandPairCount(ring)` and defaulting omitted or non-finite `bands` on `ends === 'caps'` + trimmed case-insensitive `'oneill-banded-v1'` -> `3` pairs `3L+3W`, `0` on Option A `bands < 2` or open rings) and wired it into `resolveOrbitalRelaysHabitatMode(ring)` so defaulted Option B cylinders are no longer misclassified as `'oneill-option-a'` (`bandPairs: 0`, unmasked).
   - Added overflow-safe `wrapOrbitalRelaysAbsS(view, circM)` (using `TILE_BASE_M`) for extreme `view.ts0`.
   - Moved `effectiveReducedMotion` resolution ahead of `lightAtInto` and froze `safeLightTimeS = 0` under `reducedMotion === true` so `sunlitFactor` stays bit-for-bit stable across advancing `timeS`.
2. **`packages/render/src/orbital-relays/orbital-relays.wgsl`:**
   - Eliminated `f16` overflow hazard in `eval_relay_track` by computing `laneCore`, `coreGlint`, `spikeH`, `spikeV`, and `wakeTerm` denominators (`45000.0 * dA2f`, `22000.0 * r2f`, `18000.0 * dC2f`) in `f32` before casting bounded `[0, 1]` scalars to `or_f`.
   - Replaced bare `normalize(in.rawRay)` with `dot(in.rawRay, in.rawRay) > 1e-12` + `inverseSqrt`.
   - Guarded `textureDimensions(depthTex, 0)` with `if (dim.x > 0u && dim.y > 0u)`.
   - Added Metal-3-fast-math-safe IEEE-754 `NaN`/`+Inf`-safe hue-preserving `f32` `clampOrbitalRelaysHdr(rgb, maxHdr)` at the single `fs_main` exit and sanitized `orp.star.xyz` to `[0.0, 64.0]` before casting to `or_vec3`.
3. **`packages/render/src/orbital-relays/pass.ts`:**
   - Resolved `sharedColorPass` & `sharedPipe` BEFORE requiring standalone `ctx.colorView` / `ctx.encoder` so coalesced callers omitting standalone views coalesce cleanly.
   - Upgraded both `applySharedColorViewport` calls to the unified 5-arg signature (`internalWidth`, `internalHeight`, `ctx.width`, `ctx.height`).
   - Added zero-alloc `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`), `lastUsedF16` mirror, and `get reducedMotion()` (all reset cleanly in `destroy()`).
4. **`packages/render/src/orbital-relays/{pass.test.ts,pass.browser.test.ts}`:**
   - Added Node tests pinning defaulted Option B `3L+3W` classification, `clampOrbitalRelaysHdr`, `f32` denominators, zero bare `normalize(in.rawRay)`, `depthTex` dims guard, `sharedColorPass` coalescing without standalone `colorView`/`encoder`, `128 B -> 0 B` steady-state `reducedMotion` upload skip, and `destroy()` resets.
   - Extended Apple Metal 3 WebGPU test to verify `lastUploadedBytes === 0` on steady-state `reducedMotion`, `0` non-finite `rgba16float` half-floats, defaulted Option B Land Strip `0` lit pixels & Window Strip `> 200` lit pixels (`lastBandPairs === 3`), and prebuilt `f32`/`f16` `getCompilationInfo()` zero errors.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/orbital-relays/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/orbital-relays/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`1.24 s`; `packOrbitalRelaysInto normalised = 0.01950 ms/frame` vs `0.05 ms` real budget)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/orbital-relays/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`744 ms`, `gpu.orbital-relays.encode normalised = 0.6900 ms/frame (sw=false)`, `0` GPU validation errors, `0` non-finite half-floats, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B Land `0` / Window `> 200` lit pixels)**
