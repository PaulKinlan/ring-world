# 2026-12-10 — M2/M3/M6 Waterfalls, Rapids & Rim Cascades Render Pass Polish (`packages/render/src/waterfalls/**`)

- **Agent:** Antigravity (`gemini-4-neon`), `bank-lip`
- **Branch:** `antigravity/feat-render-waterfalls-polish`

## What changed

1. **100% `pow()`-free WGSL + hue-preserving finite HDR clamp (`packages/render/src/waterfalls/waterfalls.wgsl`):**
   - Replaced `pow(max(v, 1e-6), 1.85)` in `ribbonProfilePoint` with `exp2(log2(max(v, 1e-6)) * 1.85)` and `pow(max(backDot, 1e-6), 2.5)` in `fsRibbon` with exact algebraic `backDot * backDot * sqrt(backDot)`.
   - Added `WATERFALLS_HDR_CAP = 16.0` and `wfClampHdr(rawCol)` across all 4 fragment exits (`fsRibbon` dry + wet, `fsVolume`, `fsBillboard`) so `NaN`/`+Inf` fireflies never poison `rgba16float` premultiplied-alpha HDR blending or Bloom while staying bit-identical on physical `[0, 16.0]` radiance.
2. **Prebuilt `WATERFALLS_SHADER_F16_WGSL`, race-free `usingF16`, tracked async pipelines, and safe numeric WebGPU bitflags (`packages/render/src/waterfalls/pass.ts`):**
   - Exported `WATERFALLS_HDR_CAP = 16` and prebuilt `WATERFALLS_SHADER_F16_WGSL = buildWaterfallsShaderWgsl(true)`.
   - Exposed `get usingF16(): boolean` committed strictly after `#initToken !== token` and reset in `destroy()`.
   - Fixed `#specPending` / `#roDepthPending` clearing on settle and added `#specPromises`, `#roDepthPromises`, `get pendingSpecializedPipelineCount(): number`, and `async waitForPendingPipelines(): Promise<void>`.
   - Added safe numeric WebGPU bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`).
3. **Zero-allocation multi-tile O'Neill Option B (`3L+3W`) glass-bay exclusion (`packages/render/src/waterfalls/pass.ts`):**
   - Exported `waterfallsOneillBandPairCount(ring)` (even `bands: 6`, odd `bands: 3`, and defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings & Option A) and `isWaterfallOnOneillWindow(ring, pos)` (`absS(pos)` + `floorMod`, module-level `DEFAULT_BANDED_STRIP`).
   - Wired zero-allocation in-place compaction into `WaterfallsPass.encode()` and exposed `excludedOptionB` in `WaterfallsPassStats`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/waterfalls/`: **20 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/waterfalls/` — all 7 suites incl. WASM): **7/7 files, 41/41 PASS (`3.69 s`)**
- `@arcward/render` real Apple Metal 3 WebGPU (`--project chromium-isolated src/waterfalls/pass.browser.test.ts`): **1/1 file, 7/7 PASS (`6.53 s`, `0` GPU validation errors, `golden waterfalls-128x72.json: 0.88% pixels differ`, `42° rainbow chromaDelta=58`, `0`-byte `reducedMotion` freeze, Option B glass-bay exclusion + land-strip draw, `wfClampHdr` finite under `star.colorRGB = [1e6, 2e5, 5e3]`, `usingF16 === true`, `waitForPendingPipelines() -> 0`)**
