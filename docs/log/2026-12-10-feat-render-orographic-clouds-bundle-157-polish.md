# 2026-12-10 — Orographic Mountain Cloud Bundle Hardening (`banner-clouds` + `lenticular-caps`)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/feat-render-orographic-clouds-bundle-157-polish`
- **Owned Scope:** `packages/render/src/banner-clouds/**` and `packages/render/src/lenticular-caps/**`

## What Changed

### 1. `packages/render/src/banner-clouds/`
- **`types.ts` & `placement.ts`:**
  - Exported overflow-safe `wrapBannerCloudsAbsS(view, circumferenceM)` using modular `TILE_BASE_M` arithmetic (finite at `ts0 = 1e305`, `-0 -> 0`) replacing raw `absS(ctx.view)`.
  - Replaced unsafe `BigInt.asUintN(32, ring.seed)` with `seedLow32(seed)` handling both `bigint` and `number` seeds safely; normalized trimmed mixed-case `'wrecked'` + boolean `wrecked === true`.
  - Guarded non-finite `sPeakM`/`sTipM` in `isBannerCloudInOneillWindow` with `floorMod(..., 1)` on margin offsets, guarded non-finite `opts.*` and undersized `out` capacity (`maxInstances <= 0`), and added `lastUploadedBytes: number` to `BannerCloudsPassStats`.
- **`banner-clouds.wgsl`:**
  - Added `safeBannerUnit` (guarded `inverseSqrt(max(len2, 1e-8))`, eliminating bare `normalize(...)` calls) and Metal-3 ordered hue-preserving `clampBannerHdr(rgb, maxHdr)` (`cap / max(peak, 1e-6)`, zero self-equality / zero `discard;`).
  - Zero-initialized `VOut` with strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull on invalid `opacity`/`lengthM`/`halfHeightM` (no per-vertex cull) and sanitized colors/attributes before `f16` casts.
- **`pass.ts`:**
  - Added `#initToken`-guarded `shader-f16 -> f32` + async-to-sync pipeline compile fallbacks and post-`createBuffer` abort guard.
  - Moved `canCoalesce` (`hasDepth || hasReadOnlyDepth`) and `hasStandalone` checks before packing & `writeBuffer` (allowing coalesced draws without standalone views/encoder and eliminating wasted `writeBuffer` calls when standalone `beginRenderPass` is missing).
  - Switched `encode()` to `wrapBannerCloudsAbsS`, negative-safe `floorMod(rawAnimTimeS, 3600)` (`-0 -> 0`), finite `lightTimeS`/`lightSample` guards, and zero-alloc bit-exact `Uint32Array` upload dedup on both `#uniformBuffer` and `#instanceBuffer` (`lastUploadedBytes === 0` steady state).

### 2. `packages/render/src/lenticular-caps/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapLenticularCapsAbsS(pos, circumferenceM)` (finite at `ts0 = 1e305`, `-0 -> 0`) replacing raw `absS(view)`.
  - Replaced unsafe `BigInt.asUintN` with `seedLow32(seed)` (`bigint | number`), normalized trimmed mixed-case `'wrecked'` + `wrecked === true`, guarded non-finite `worldS`/`footprintM`/`circumferenceM`/`widthM`, wrapped `isOneillWindowStrip` margin offsets with `floorMod(..., 1)`, and replaced negative-prone `safeTime % 3600` with `floorMod(safeTime, 3600)` (`-0 -> 0`).
- **`lenticular-caps.wgsl`:**
  - Added `safeLenticularUnit` replacing bare `normalize(...)` and Metal-3 ordered hue-preserving `clampLenticularHdr(rgb, 1.45)` (`cap / max(peak, 1e-6)`).
  - Zero-initialized `VOut` with strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull on invalid `style.x`/`radiiYaw.xy` and sanitized colors/attributes before `lcf16` casts.
- **`pass.ts`:**
  - Exported `LENTICULAR_CAPS_SHADER_F16_WGSL`.
  - Added `#initToken`-guarded `shader-f16 -> f32` + async-to-sync compile fallbacks, `try/catch` teardown on compile failure, and post-`createBuffer` abort guard.
  - Moved `canCoalesce`/`hasStandalone`/`#layout` checks before packing & `writeBuffer`, guarded `setRing` against nullish/non-object inputs, and added zero-alloc bit-exact `Uint32Array` upload dedup on both `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/banner-clouds/ packages/render/src/lenticular-caps/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- Node Vitest (`src/banner-clouds/pass.test.ts src/lenticular-caps/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 15/15 PASS** (`banner-clouds` warm pack `0.02629 ms/frame` vs `0.05 ms` budget)
- Real Apple Metal 3 WebGPU (`--project chromium-isolated src/banner-clouds/pass.browser.test.ts src/lenticular-caps/pass.browser.test.ts`): **2/2 files, 3/3 PASS (`2.07 s`)**:
  - `[banner-clouds] 1080p high CPU encode: raw=0.0750 ms, norm=0.0750 ms, f16=true, cacheHit=true, probes=0, software=false`, `reducedMotion` `lastUploadedBytes === 0`
  - `[lenticular-caps 1080p high] warm frame CPU=0.080 ms (f16=true, peaks=24, tiers=72, cacheHit=true, sw=false)`, `reducedMotion` `lastUploadedBytes === 0`
