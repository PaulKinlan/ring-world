# 2026-12-10 — M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks (`?flags=migration-flocks`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-migration-flocks`
- **Flag & Order:** `?flags=migration-flocks`, verified-unused `MIGRATION_FLOCKS_PASS_ORDER = PASS_ORDER.clouds + 2 = 312`
- **Owns:** `packages/render/src/migration-flocks/**` + this log file

## What Changed
1. **Pure Types, Vacuum Honesty & O'Neill Cylinder Containment (`packages/render/src/migration-flocks/types.ts`):**
   - Defined `MIGRATION_FLOCKS_FLAG = 'migration-flocks'`, `MIGRATION_FLOCKS_PASS_ORDER = 312`, `MIGRATION_FLOCKS_HDR_CAP = 0.70`, `MIGRATION_FLOCKS_VACUUM_DENSITY = 0.05`, `MIGRATION_FLOCKS_ONEILL_CEIL_FRAC = 0.85`, zero-GC `createMigrationFlocksScratch()` & `createMigrationFlocksPackResult()`.
   - Exported `resolveMigrationFlocksAltitudeCeiling(ring)` (strictly enforcing `<= 0.85 * R` cylinder containment on capped O'Neill habitats), `isMigrationFlockInOneillWindow(ring, absS, radiusM)` (normalizing even `6` & odd `3` Option B bands -> `3L+3W`), and `isMigrationFlocksVacuum(ring, override)` (`atmosphere.density <= 0.05`).
2. **Seasonal Corridor V-Formations & Thermal Kettles (`packages/render/src/migration-flocks/model.ts`):**
   - Implemented zero-allocation `packMigrationFlocksInto(...)` generating deterministic ring-seeded high-altitude migratory V-formation skeins (`kindId = 0`, aligned to `setMigrationState({ headingRad, intensity, seasonQuarter })`) and swirling high-altitude thermal glider kettles (`kindId = 1`, skipping Option B glass bays so warm updrafts form strictly over Land Strips).
   - Enforced strict 0-draw fast-skips for vacuum (`density <= 0.05`), underground (`h < -2 m`), space (`h > 6,000 m`), wrecked rings, zero intensity, and cluster-level CPU frustum culling.
3. **Hardened Metal 3 Shader (`packages/render/src/migration-flocks/migration-flocks.wgsl`):**
   - 12-vertex articulated avian silhouette (`draw(12, visible)`: left swept wing, right swept wing, forward body, forked tail — zero vertex buffers), exact `cylinderCamRelPos`, animated wingbeat normal shading + power-free warm grazing backlight rim, seasonal plumage palette (`seasonQuarter`), subtle distance-readable silhouette floor across `100 -> 2,400 m`, aerial haze blend, dual `shader-f16` (`mf16`/`mfvec3`/`mfvec4`) + `f32` fallback, zero `pow()`/derivatives, strictly ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP = 0.70`, and exact `0`-byte `reducedMotion` freeze.
4. **Auto-Discovered Pass (`packages/render/src/migration-flocks/pass.ts`):**
   - Coalesces into depth-attached `ctx.sharedColorPass` with `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, and standalone `beginRenderPass` inside nested `try / finally` clearing `#colorAttachment.view` and `#depthAttachment.view` on encode and in `destroy()`.
   - Zero per-frame allocations in `encode()`, `const ring = ctx.ring ?? this.#ring`, and `usingF16` telemetry flag.
5. **Unit & Real Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned pass discovery (`order = 312`), WGSL hygiene (`pow`/derivatives/`smoothstep(lo < hi)`), O'Neill Option B even `6` & odd `3` containment (`<= 0.85 * R`) and thermal glass-bay exclusion, strict vacuum/underground/space/wrecked skips, `shader-f16` & `f32` compilation, scaled viewport, exact `0`-byte `reducedMotion` freeze across `+60 s`, reversed-Z occlusion, and `isSoftwareWebGpuAdapter`-guarded Metal 3 GPU timestamps.

## Measurements & Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/migration-flocks`: **5 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/migration-flocks/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`1.29 s`)**
  - `packMigrationFlocksInto` (`measureBudget`): **`raw = 0.0081 ms`, `norm = 0.0081 ms` (`133` birds, `factor = 1.00`, real budget `< 0.10 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/migration-flocks/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`197 ms`, `0` GPU validation errors)**
  - `gpu.migration-flocks 1080p high (f16=true, sw=false, birds=98, skeins=5, thermals=3, calls=1)`: **`p50 = 0.0929 ms`, `p95 = 0.5523 ms`**
  - Exact `0`-byte `reducedMotion` pixel freeze across `+60 s`, O'Neill Option B `<= 0.85 * R` containment, exact `0`-draw vacuum/wrecked/underground/space skips, exact `0`-pixel reversed-Z occlusion.
