# 2026-12-10 — Render Pass Polish: Wingtip Trails, Zodiacal Band & Volcanic Embers (PR #153)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-wingtip-zodiacal-embers-polish`
- **Scope:** strictly `packages/render/src/{wingtip-trails,zodiacal-band,volcanic-embers}/**` plus this new log file (`16` files total: `15 M` + `1 A`; zero edits to `packages/core`, `packages/render/src/index.ts`, `.wat`/`.wasm`, prior logs, or `pnpm-lock.yaml`).

## What Changed

### 1. `packages/render/src/wingtip-trails/`
- **`wingtip-trails.wgsl`:** replaced both bare `normalize(...)` calls (`tang`, `toCam`) with Metal-3 ordered finite `wtSafeNorm3`, added strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull (`wtCulledVOut`) before `vid` corner expansion guarding non-finite floats and `density <= 0.004`, added pre-`f16` range clamps (`wtSafeF16Scalar`/`wtSafeF16Vec3`), upgraded premultiplied output capping to `f32` hue-preserving `clampWingtipTrailHdr` (`safeCap / max(peak, 1e-6)`), and removed the `discard` mention from comments.
- **`placement.ts`:** added `lastUploadedBytes: number` to `WingtipTrailsPassStats`, exported overflow-safe `wrapWingtipTrailsAbsS(pos, circM)` (`TILE_BASE_M`, zero-alloc binary modular multiply, finite at `ts0 = 1e305`, `-0 -> 0`), exported `isCappedCylinder`-guarded zero-alloc `wingtipTrailsOneillBandPairCount(ring)` (`<= 12`, defaulted `'oneill-banded-v1' -> 3`, open `ends: 'rim' -> 0`, explicit `bands: 0 -> 0`) wired into `isContrailInOneillWindow` (`margin = 0.015 / pairs`) and `isBandedOneill`, and normalized `condition === 'wrecked'` via trimmed lowercase.
- **`pass.ts`:** exported `WINGTIP_TRAILS_SHADER_F16_WGSL` and `usingF16` getter; added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + error-path teardown; replaced `absS(ctx.view)` with `wrapWingtipTrailsAbsS` and wrapped `animTimeS` via negative-safe `floorMod(rawTimeS, 3600)`; allowed `shared.hasReadOnlyDepth` alongside `shared.hasDepth`; validated `canCoalesce || hasStandalone` + `ctx.view` BEFORE packing/`writeBuffer`; added bit-exact `Uint32Array` dedup on both `#uniformBuffer` and `#storageBuffer` (`stats.lastUploadedBytes === 0` in steady state).

### 2. `packages/render/src/zodiacal-band/`
- **`zodiacal-band.wgsl`:** replaced `outZ = 2.0` on missing depth/invalid uniforms with clean offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull before `vid` expansion; added Metal-3 ordered finite bounds on `strength`, `dirLen2`, `r2`, and ecliptic basis uniforms; clamped `exp2` arguments and pre-`f16` scalars (`zbSafeF16Scalar`); upgraded per-channel `min(rgb * scale, maxHdr)` to `f32` hue-preserving `clampZodiacalBandHdr` (`safeCap / max(peak, 1e-6)`).
- **`model.ts`:** exported overflow-safe `wrapZodiacalBandAbsS(pos, circM)`, normalized trimmed lowercase `'wrecked'`, hardened `mixSeedPhase` for `bigint | number | null | undefined`, and normalized `-0 -> 0` on `animTimeS`.
- **`pass.ts`:** added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; checked `!this.#layout` upfront before packing/`writeBuffer`; added bit-exact `Uint32Array` dedup on `#paramsBuffer` (`lastUploadedBytes === 0` in steady state).

### 3. `packages/render/src/volcanic-embers/`
- **`volcanic-embers.wgsl`:** added strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull (`veCulledVOut`) before `vid` corner expansion; added Metal-3 ordered finite bounds on `r2`, instance attributes, and uniforms; added pre-`f16` `veSafeF16Scalar` clamps; upgraded per-channel `min(rawRgb, ...)` to `f32` hue-preserving `clampVolcanicEmberHdr` (`safeCap / max(peak, 1e-6)`).
- **`placement.ts`:** exported overflow-safe `wrapVolcanicEmbersAbsS(pos, circM)` and `isCappedCylinder`-guarded zero-alloc `volcanicEmbersOneillBandPairCount(ring)` wired into `isEmberInOneillWindow` and vent cache key; normalized trimmed lowercase `'wrecked'` and `isNonVolcanicGenerator`; hardened `ringSeedBigInt` (`bigint | number`); fixed negative `timeS` wrap via `floorMod(safeTime, 3600)` with `-0 -> 0`.
- **`pass.ts`:** exported `VOLCANIC_EMBERS_SHADER_F16_WGSL`; added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard + error-path teardown; checked `!this.#layout` upfront before packing/`writeBuffer`; upgraded coalesced `applySharedColorViewport` to 5-arg `internalWidth/internalHeight` and added 5-arg `applySharedColorViewport` on standalone fallback; passed `this.#scratch.instances.byteOffset` to `writeBuffer`; added bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` in steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/wingtip-trails/ packages/render/src/zodiacal-band/ packages/render/src/volcanic-embers/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- Node Vitest (`src/wingtip-trails/pass.test.ts`, `src/zodiacal-band/pass.test.ts`, `src/volcanic-embers/pass.test.ts`, `src/frame/passes.test.ts`): **4/4 files, 21/21 PASS (`1.58 s`; `zodiacal-band` `packZodiacalBandInto` `774.0 ns/frame = 0.00077 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated`): **3/3 files, 5/5 PASS (`2.32 s`, `0` GPU validation errors, `f16=true`, `sw=false`, `lastUploadedBytes === 0` on steady frames)**:
  - `wingtip-trails` `1080p high`: GPU timestamp `p50 = 0.1027 ms`, `p95 = 0.1027 ms` (`trails=24`, `calls=1`)
  - `zodiacal-band` `1080p high`: warm frame encode `0.0900 ms`
  - `volcanic-embers` `1080p high`: warm frame CPU `0.070 ms` (`embers=224`, `cacheHit=true`)
