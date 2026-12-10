# Session Log: 2026-12-10 — Render Hardening Bundle (`ocean-spouts`, `shore-glow`, `meadow-fireflies`)

- **Agent:** `[antigravity gemini-4-neon]` (`bank-lip`)
- **Branch:** `antigravity/feat-render-ocean-shore-fireflies-polish`
- **Scope:** Strictly `packages/render/src/ocean-spouts/**`, `packages/render/src/shore-glow/**`, and `packages/render/src/meadow-fireflies/**`.

## Summary of Fixes & Hardening

1. **`packages/render/src/ocean-spouts/` (`ocean-spouts.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced Metal-3 fast-math-broken `capIn == capIn` / `rgb.x == rgb.x` NaN guards and unguarded `cap / peak` in `clampOceanSpoutHdr` with ordered finite `>= 0.0 && <= 1e20` checks and `cap / max(peak, 1e-6)`.
   - Replaced bare `normalize(topPos - basePos)` and manual `sunDir` / `rightAxis` lengths with ordered finite `osSafeNorm3` (`inverseSqrt`), added strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull (`osCulledVOut`) + ordered `clipPos` finiteness check, and sanitized `osParams.sunTint.xyz` with `osSafeF16Vec3`.
   - Exported overflow-safe `wrapOceanSpoutsAbsS` (`TILE_BASE_M`, exact at `ts0 = 5 * 2 ** 1018`, `-0 -> 0`), delegated `oceanSpoutsOneillBandPairCount` to canonical `windowBandPairCount`, normalized trimmed lowercase `'wrecked'`, and guarded non-finite `camAbsS`/`camU`.
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback, negative-safe `floorMod` shader time wrap, and zero-alloc bit-exact `Uint32Array` upload dedup on both `#paramsBuffer` and `#instanceBuffer` (`stats.lastUploadedBytes === 0` on steady frames).
2. **`packages/render/src/shore-glow/` (`shore-glow.wgsl`, `model.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced offscreen VS cull `vec4<f32>(0.0, 0.0, 2.0, 1.0)` with `vec4<f32>(2.0, 2.0, 0.0, 1.0)`, added ordered upper bounds on `fwdLen` / `clipFar.w`, and upgraded `sgClampHdr` & `sgSafeF16Vec3` to ordered finite `f32` hue-preserving clamping (`safeCap / max(peak, 1e-6)`).
   - Exported overflow-safe `wrapShoreGlowAbsS`, fixed `shoreGlowOneillBandPairCount` so explicit `bands: 0` / `bands: 1` on `oneill-banded-v1` returns `0` instead of `3` (delegating to `windowBandPairCount`), removed per-call `{ ends, bands }` allocation in `isShoreGlowOnOneillWindow`, hardened `shoreGlowSeedUnit` for `bigint | number | undefined`, and added trimmed lowercase `'wrecked'` fast-skip.
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback + post-`createBuffer` abort rollback, checked `sharedColorPass` & standalone targets (`beginRenderPass`, viewport, `#layout`) BEFORE `writeBuffer`, and added zero-alloc bit-exact `Uint32Array` upload dedup (`lastUploadedBytes === 0` on steady frames).
3. **`packages/render/src/meadow-fireflies/` (`meadow-fireflies.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced NaN-propagating `clamp(max(rgb, 0.0), ...)` in `mfClampHdr` with ordered finite `>= 0.0 && <= 1e20` sanitization and `MF_HDR_CAP / max(peak, 1e-6)`.
   - Replaced `vec4<f32>(2.0, 2.0, 2.0, 1.0)` VS cull with `mfCulledVOut()` (`vec4<f32>(2.0, 2.0, 0.0, 1.0)` + zeroed varyings), added ordered `clipPos` finiteness check, and replaced `rawRight / rightLen` / `rawUp / upLen` with ordered finite `mfSafeNorm3`.
   - Exported overflow-safe `wrapMeadowFirefliesAbsS`, delegated `meadowFirefliesOneillBandPairCount` to `windowBandPairCount`, normalized trimmed lowercase `'wrecked'`, and guarded non-finite `camAbsS`/`camU`.
   - Fixed negative-unsafe `safeTimeS % 2048` -> `floorMod(safeTimeS, 2048)`, added `#initToken`-guarded `shader-f16 -> f32` compile fallback, and added zero-alloc bit-exact `Uint32Array` upload dedup on both `#paramsBuffer` and `#instanceBuffer` (`stats.lastUploadedBytes === 0` on steady frames).

## Verification

- `./node_modules/.bin/biome check packages/render/src/ocean-spouts packages/render/src/shore-glow packages/render/src/meadow-fireflies`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/ocean-spouts/ src/shore-glow/ src/meadow-fireflies/ src/frame/passes.test.ts`): **4/4 files, 25/25 PASS (`1.40 s`)**
  - `ocean-spouts` CPU warm pack: `0.0199 ms`
  - `shore-glow` CPU pack: `125 ns/frame`
  - `meadow-fireflies` CPU warm pack: `0.0205 ms`
- **Real Apple Metal 3 Chromium WebGPU** (`--project chromium-isolated src/ocean-spouts/pass.browser.test.ts src/shore-glow/pass.browser.test.ts src/meadow-fireflies/pass.browser.test.ts`): **3/3 files, 8/8 PASS (`2.27 s`, `f16=true`, `sw=false`, `0` GPU validation errors)**
  - `ocean-spouts` 1080p high: `p50=0.1910 ms`, `p95=0.1993 ms` (`pods=14`, `drawn=28`, `calls=1`)
  - `shore-glow` 1080p high: `frameMs=0.680 ms`, night coastal `litPixels=10668`, `0`-byte `reducedMotion` freeze
  - `meadow-fireflies` 1080p high: `p50=0.1454 ms`, `p95=0.1623 ms` (`drawn=81`, `calls=1`)
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.20 s`)**
