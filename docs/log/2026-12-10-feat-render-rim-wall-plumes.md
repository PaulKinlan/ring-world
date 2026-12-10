# 2026-12-10 — M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades (`?flags=rim-wall-plumes`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-rim-wall-plumes`
- **Flag & Order:** `?flags=rim-wall-plumes`, verified-unused `RIM_WALL_PLUMES_PASS_ORDER = PASS_ORDER.clouds + 3 = 313`
- **Owns:** `packages/render/src/rim-wall-plumes/**` + this log file

## What Changed
1. **Pure Types, Habitat Classification & Option B Condensation Zones (`packages/render/src/rim-wall-plumes/types.ts`):**
   - Defined `RIM_WALL_PLUMES_FLAG = 'rim-wall-plumes'`, `RIM_WALL_PLUMES_PASS_ORDER = 313`, `RIM_WALL_PLUMES_HDR_CAP = 0.75`, `RIM_WALL_PLUMES_VACUUM_DENSITY = 0.05`, `RIM_WALL_PLUMES_ONEILL_CEIL_FRAC = 0.85`, zero-GC `createRimWallPlumesScratch()` & `createRimWallPlumesPackResult()`.
   - Exported `resolveRimWallPlumesHabitatMode(ring)` (`open-ring | oneill-option-a | oneill-option-b`), `isRimWallPlumeInOneillWindow(ring, absS, halfSpanM)` (normalizing even `6` & odd `3` Option B bands -> `3L+3W`, `1.5% + halfSpanM / circ` margin), and `isRimWallPlumesVacuum(ring, override)` (`atmosphere.density <= 0.05`).
2. **Placement & CPU Frustum Culling (`packages/render/src/rim-wall-plumes/model.ts`):**
   - Implemented zero-allocation `packRimWallPlumesInto(...)` clinging towering sunlit orographic mist curtains to both Rim Walls (`u = ±(widthM/2 - inset)`) on open Ringworlds and to lower end-cap rim shoulders (`<= 0.85 * R`, skipping Option B glass window bays so vapor condenses strictly over Land Strips) on atmospheric O'Neill Cylinders.
   - Enforced strict 0-draw fast-skips for vacuum (`density <= 0.05`), underground (`< -2 m`), space (`> 12,000 m`), wrecked rings, far-from-rim views, and bounding-sphere CPU frustum culling.
3. **Hardened Metal 3 Shader (`packages/render/src/rim-wall-plumes/rim-wall-plumes.wgsl`):**
   - Single instanced rim-wall-clinging orographic condensation curtain (`draw(6, visible)`) with inward rollover curl (`-wallSign * rollDepthM * vy^2`), exact `cylinderCamRelPos`, upward-drifting vapor waves & cascade ribs, power-free forward-scattered silver-lining sheen (`fwd^4`), warm low-sun sunset alpenglow, aerial perspective haze blend, dual `shader-f16` (`rwpf16`/`rwpvec3`/`rwpvec4`) + `f32` fallback, zero `pow()`/derivatives, strictly ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP = 0.75`, and exact `0`-byte `reducedMotion` freeze.
4. **Auto-Discovered Pass (`packages/render/src/rim-wall-plumes/pass.ts`):**
   - Coalesces into depth-attached `ctx.sharedColorPass` with `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, and standalone `beginRenderPass` inside nested `try / finally` clearing `#colorAttachment.view` & `#depthAttachment.view` on encode and in `destroy()`.
   - Zero per-frame allocations in `encode()`, `const ring = ctx.ring ?? this.#ring`, and `usingF16` telemetry flag.
5. **Unit & Real Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned pass discovery (`order = 313`), WGSL hygiene (`pow`/derivatives/`smoothstep(lo < hi)`), open-ring vs Option A vs Option B even `6` & odd `3` Land-Strip condensation gating & `<= 0.85 * R` ceiling, strict vacuum/underground/space/wrecked skips, `shader-f16` & `f32` compilation, scaled viewport, exact `0`-byte `reducedMotion` freeze across `+60 s`, reversed-Z occlusion, and `isSoftwareWebGpuAdapter`-guarded Metal 3 GPU timestamps.

## Measurements & Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/rim-wall-plumes`: **5 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/rim-wall-plumes/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`1.09 s`)**
  - `packRimWallPlumesInto` (`measureBudget`): **`raw = 0.0030 ms`, `norm = 0.0030 ms` (`14` curtains, `factor = 1.00`, real budget `< 0.08 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/rim-wall-plumes/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`176 ms`, `0` GPU validation errors)**
  - `gpu.rim-wall-plumes 1080p high (f16=true, sw=false, curtains=12, calls=1)`: **`p50 = 0.3915 ms`, `p95 = 0.4041 ms`**
  - Exact `0`-byte `reducedMotion` pixel freeze across `+60 s`, O'Neill Option B Land-Strip gating & `<= 0.85 * R` ceiling, exact `0`-draw vacuum/wrecked/underground/space skips, exact `0`-pixel reversed-Z occlusion.
