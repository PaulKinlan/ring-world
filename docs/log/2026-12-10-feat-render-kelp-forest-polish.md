# 2026-12-10 — M3 Kelp Forest (`?flags=kelp-forest`) Render Pass Polish

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-kelp-forest-polish`
- **Scope:** Strictly `packages/render/src/kelp-forest/{placement.ts,kelp-forest.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other pass, or `pnpm-lock.yaml`.

## What Changed

1. **Defaulted O'Neill Option B (`3L+3W`) multi-tile `absS(pos)` window safety (`placement.ts`):**
   - Added `kelpForestOneillBandPairCount(ring)` normalizing even `bands: 6 -> 3`, odd `bands: 3 -> 3`, and omitted/non-finite `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3` pairs (while keeping Option A `bands: 1` and open rings at `0`), and multi-tile `isKelpPosInOneillWindow(ring, pos, canopyRadiusM)` using `absS(pos)`.
   - Wired `kelpForestOneillBandPairCount` into `isKelpInOneillWindow` and `KelpForestCellCache.bandPairs` so switching between Option A and defaulted Option B invalidates the bathymetry cache and excludes glass window bays cleanly.
2. **Hue-preserving finite HDR cap, unified `fs()` exit & `f16` pre-cast safety (`kelp-forest.wgsl`, `placement.ts`, `pass.ts`):**
   - Added `KELP_FOREST_HDR_CAP = 2.4` (`KF_HDR_CAP`) and `kfClampHdr(rgb)` with `[0.0, 64.0]` pre-cast clamp before `kff16`/`kfvec3`, plus bounded pre-cast clamps on vertex varying channels (`uvX`, `uvY`, `farFade`, `subDepth`, `amberTint`, `phase01`).
   - Kept `cylinderCamRelPos`, ribbon/canopy geometry, depth attenuation, and frond masks strictly `f32`, unifying both canopy mat and frond ribbon exits through `kfClampHdr` + bounded `kff16` premultiplied alpha.
   - Zero `pow()`, zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered numeric `smoothstep(lo < hi)` pinned by unit tests.
3. **Race-free `init()` & standardized `shader-f16` surface (`pass.ts`, `pass.test.ts`):**
   - Exported `KELP_FOREST_HDR_CAP`, `KELP_FOREST_SHADER_F16_WGSL`, `deviceHasShaderF16`, and race-free `usingF16` + `lastUsedF16` telemetry (committing `#device` and `#usedF16` strictly after `token === this.#initToken` and resetting both in `destroy()`).
   - Pinned nested `try/finally` view cleanup (`#colorAttachment.view` and `#depthAttachment.view` cleared even when `rp.end()` throws).

## Measurements & Verification

- `./node_modules/.bin/biome check packages/render/src/kelp-forest/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/render` Node Vitest (`src/kelp-forest/pass.test.ts`): `7/7 PASS` (`packKelpForestInto warm normalised = 0.0028 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/kelp-forest/pass.browser.test.ts`): `2/2 PASS` (`183 ms`, `0` GPU validation errors, `1080p high` GPU timestamps `p50 = 0.0599 ms`, `p95 = 0.1666 ms`, `96` clusters, `f16 = true`, `sw = false`, exact `0`-px `reducedMotion` freeze across `+60 s`, explicit + defaulted Option B glass skip `0 px` + land draw).
