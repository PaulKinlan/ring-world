# 2026-12-10 — M3 High-Altitude Ice-Cloud Subsun & Plate-Crystal Mirror Pillar (`?flags=subsun-glitter`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-subsun-glitter`
- **Flag & Order:** `?flags=subsun-glitter`, verified-unused `SUBSUN_GLITTER_PASS_ORDER = PASS_ORDER.clouds + 5 = 315`
- **Owns:** `packages/render/src/subsun-glitter/**` + this log file

## What Changed
1. **Pure Types, Vacuum Honesty & Option B Land-Strip Moisture (`packages/render/src/subsun-glitter/types.ts`):**
   - Defined `SUBSUN_GLITTER_FLAG = 'subsun-glitter'`, `SUBSUN_GLITTER_PASS_ORDER = 315`, `SUBSUN_GLITTER_HDR_CAP = 0.65`, `SUBSUN_GLITTER_VACUUM_DENSITY = 0.05`, `SUBSUN_GLITTER_MIN_SUN_ELEV = 0.03`, `SUBSUN_GLITTER_CONE_RAD = 0.44`, zero-GC `createSubsunGlitterScratch()` & `createSubsunGlitterPackResult()`.
   - Exported `resolveSubsunGlitterHabitatMode(ring)`, `isSubsunGlitterInOneillWindow(ring, absS)` (normalizing even `6` & odd `3` Option B bands -> `3L+3W`), and `isSubsunGlitterVacuum(ring, override)` (`atmosphere.density <= 0.05`).
2. **Specular Subsun Physics & Zero-Alloc Packer (`packages/render/src/subsun-glitter/model.ts`):**
   - Implemented zero-allocation `packSubsunGlitterInto(...)` computing the specular horizontal-plate subsun mirror vector `(sunX, sunY, -abs(sunZ))`, frustum cone intersection (`halfDiagRad + 0.44 + 0.10`), high-altitude weighting (`30 m -> 18 km`), O'Neill Option B Land-Strip moisture awareness (`absS(view)` + `floorMod`), and strict `0`-draw skips for night (`sunElev <= 0.03` or `sunVis <= 0.02`), vacuum (`density <= 0.05`), underground (`< -2 m`), space (`> 18 km`), looking away from subsun hemisphere, and wrecked rings.
3. **Hardened Metal 3 Shader (`packages/render/src/subsun-glitter/subsun-glitter.wgsl`):**
   - Full-screen single triangle (`draw(3, 1)`) with 3 fast early-outs strictly BEFORE `textureLoad(depthTex)`: downward-hemisphere (`ray.z > 0.04`), tight subsun cone (`cosSub < 0.84`), and analytic O(1) O'Neill Option B Land-Strip moisture mask (`sgOneillLandMask`).
   - Reversed-Z scene depth gate (`sceneDepth <= 1e-6` discarded): appears strictly over sunlit ice-cloud decks & terrain, NEVER over empty open sky.
   - Power-free stretched vertical elliptical subsun core + vertical plate-crystal mirror pillar + deterministic horizontal crystal micro-glitter (`sgCrystalHash`, frozen exact `0`-byte when `animTimeS == 0`), dual `shader-f16` (`sgf16`/`sgvec3`) + `f32` fallback, zero `pow()`/derivatives, strictly ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP = 0.65`.
4. **Auto-Discovered Pass (`packages/render/src/subsun-glitter/pass.ts`):**
   - Coalesces into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with 5-arg `applySharedColorViewport`, standalone `beginRenderPass` inside nested `try / finally` clearing `#colorAttachment.view` on encode & `destroy()`, zero per-frame allocations, `const ring = ctx?.ring ?? this.#ring`, and `usingF16` telemetry flag.
5. **Unit & Real Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned pass discovery (`order = 315`), WGSL hygiene (`pow`/derivatives/`smoothstep(lo < hi)`), Option B even `6` & odd `3` moisture zones, strict night/vacuum/underground/space/wrecked/looking-away skips, exact `0`-pixel open-sky depth gate, `shader-f16` & `f32` compilation, scaled viewport, exact `0`-byte `reducedMotion` freeze across `+60 s`, and `isSoftwareWebGpuAdapter`-guarded Metal 3 GPU timestamps.

## Measurements & Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/subsun-glitter`: **5 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/subsun-glitter/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`1.14 s`)**
  - `packSubsunGlitterInto` (`measureBudget`): **`raw = 0.0009 ms`, `norm = 0.0009 ms` (`factor = 1.00`, real budget `< 0.05 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/subsun-glitter/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`229 ms`, `0` GPU validation errors)**
  - `gpu.subsun-glitter 1080p high (f16=true, sw=false, calls=1)`: **`p50 = 0.4486 ms`, `p95 = 0.4486 ms`**
  - Exact `0` pixels over empty open sky (`depth = 0.0`), vivid stretched subsun + mirror pillar + glitter over sunlit cloud deck (`depth = 0.02`), exact `0`-byte `reducedMotion` freeze across `+60 s`, Option B Land vs Glass moisture suppression, exact `0`-draw night/vacuum/wrecked/looking-away skips.
