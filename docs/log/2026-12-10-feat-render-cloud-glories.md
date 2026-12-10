# 2026-12-10 — M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow (`?flags=cloud-glories`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-cloud-glories`
- **Flag & Order:** `?flags=cloud-glories`, verified-unused `CLOUD_GLORIES_PASS_ORDER = PASS_ORDER.clouds + 4 = 314`
- **Owns:** `packages/render/src/cloud-glories/**` + this log file

## What Changed
1. **Pure Types, Vacuum Honesty & Option B Land-Strip Moisture (`packages/render/src/cloud-glories/types.ts`):**
   - Defined `CLOUD_GLORIES_FLAG = 'cloud-glories'`, `CLOUD_GLORIES_PASS_ORDER = 314`, `CLOUD_GLORIES_HDR_CAP = 0.60`, `CLOUD_GLORIES_VACUUM_DENSITY = 0.05`, `CLOUD_GLORIES_PRIMARY_RAD = 0.077`, `CLOUD_GLORIES_FOGBOW_RAD = 0.672`, zero-GC `createCloudGloriesScratch()` & `createCloudGloriesPackResult()`.
   - Exported `resolveCloudGloriesHabitatMode(ring)`, `isCloudGloryInOneillWindow(ring, absS)` (normalizing even `6` & odd `3` Option B bands -> `3L+3W`), and `isCloudGloriesVacuum(ring, override)` (`atmosphere.density <= 0.05`).
2. **Optical Physics & Zero-Alloc Packer (`packages/render/src/cloud-glories/model.ts`):**
   - Implemented zero-allocation `packCloudGloriesInto(...)` evaluating anti-solar direction (`-sunDir`), frustum cone intersection (`halfDiagRad + 0.672 + 0.14`), high-altitude flight weighting (`25 m -> 18 km`), and strict 0-draw skips for night (`sunElev <= 0.02` or `sunVis <= 0.02`), vacuum (`density <= 0.05`), underground (`< -2 m`), space (`> 18 km`), looking away from anti-solar hemisphere, and wrecked rings.
3. **Hardened Metal 3 Shader (`packages/render/src/cloud-glories/cloud-glories.wgsl`):**
   - Full-screen single triangle (`draw(3, 1)`) with 3 fast early-outs strictly BEFORE `textureLoad(depthTex)`: downward-hemisphere (`ray.z > 0.04`), tight anti-solar cone (`cosAnti < 0.66`), and analytic O(1) O'Neill Option B Land-Strip moisture mask (`cgOneillLandMask`).
   - Reversed-Z scene depth gate (`sceneDepth <= 1e-6` discarded): appears strictly over sunlit terrain and cloud decks, NEVER over empty open sky.
   - Power-free Lorentzian-Gaussian Mie-diffraction primary & secondary spectral Pilot's Glory rings (`~4.4 deg` & `~8.4 deg`) + pale outer white cloud-top fogbow (`~38.5 deg`), dual `shader-f16` (`cgf16`/`cgvec3`) + `f32` fallback, zero `pow()`/derivatives, strictly ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP = 0.60`, and exact `0`-byte `reducedMotion` freeze.
4. **Auto-Discovered Pass (`packages/render/src/cloud-glories/pass.ts`):**
   - Coalesces into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with 5-arg `applySharedColorViewport`, standalone `beginRenderPass` inside nested `try / finally` clearing `#colorAttachment.view` on encode & `destroy()`, zero per-frame allocations, `const ring = ctx?.ring ?? this.#ring`, and `usingF16` telemetry flag.
5. **Unit & Real Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned pass discovery (`order = 314`), WGSL hygiene (`pow`/derivatives/`smoothstep(lo < hi)`), Option B even `6` & odd `3` moisture zones, strict night/vacuum/underground/space/wrecked/looking-away skips, exact `0`-pixel open-sky depth gate, `shader-f16` & `f32` compilation, scaled viewport, exact `0`-byte `reducedMotion` freeze across `+60 s`, and `isSoftwareWebGpuAdapter`-guarded Metal 3 GPU timestamps.

## Measurements & Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/cloud-glories`: **5 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/cloud-glories/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`992 ms`)**
  - `packCloudGloriesInto` (`measureBudget`): **`raw = 0.0007 ms`, `norm = 0.0007 ms` (`factor = 1.00`, real budget `< 0.05 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cloud-glories/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`191 ms`, `0` GPU validation errors)**
  - `gpu.cloud-glories 1080p high (f16=true, sw=false, calls=1)`: **`p50 = 0.1724 ms`, `p95 = 0.7442 ms`**
  - Exact `0` pixels over empty open sky (`depth = 0.0`), vivid glory + fogbow over sunlit cloud deck (`depth = 0.02`), exact `0`-byte `reducedMotion` freeze across `+60 s`, Option B Land vs Glass moisture suppression, exact `0`-draw night/vacuum/wrecked/looking-away skips.
