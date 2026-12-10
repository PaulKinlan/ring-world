# 2026-12-10 — M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow (`?flags=shelter-hearth`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-shelter-hearth`
- **Flag & Order:** `?flags=shelter-hearth`, verified-unused `SHELTER_HEARTH_PASS_ORDER = PASS_ORDER.clouds + 1 = 311`
- **Owns:** `packages/render/src/shelter-hearth/**` + this log file

## What Changed
1. **Pure Types, Option B Exclusion & Vacuum Honesty (`packages/render/src/shelter-hearth/types.ts`):**
   - Defined `SHELTER_HEARTH_FLAG = 'shelter-hearth'`, `SHELTER_HEARTH_PASS_ORDER = 311`, `SHELTER_HEARTH_HDR_CAP = 0.85`, `SHELTER_HEARTH_VACUUM_DENSITY = 0.02`, zero-GC `createShelterHearthScratch()` & `createShelterHearthPackResult()`.
   - Exported `isShelterHearthInOneillWindow(ring, absS, radiusM)` normalizing even `6` & odd `3` O'Neill Option B bands (`3L+3W`, `1.5% + radiusM / circ` margin) and `isShelterHearthVacuum(ring, airDensityOverride)` (`density <= 0.02`).
2. **Placement, Fallback & CPU Frustum Culling (`packages/render/src/shelter-hearth/model.ts`):**
   - Implemented zero-allocation `packShelterHearthsInto(...)` supporting live M5 shelter hearths (`setHearths`) plus deterministic ring-seeded standalone preview hearths on safe ground (`fallbackEnabled !== false`).
   - Enforced Option B glass-bay exclusion, strict vacuum honesty (combustion warmth & smoke density forced to `0`, beacon-less campfires skipped cleanly, electric induction beacon glow preserved), CPU frustum + distance culling (`1,200 m`), and high-altitude (`> 1,400 m` AGL) & wrecked fast-skips.
3. **Hardened Metal 3 Shader (`packages/render/src/shelter-hearth/shelter-hearth.wgsl`):**
   - Dual `shader-f16` (`shf16`/`shvec3`/`shvec4`) + `f32` fallback keeping cylinder/clip/hash coordinates in `f32`.
   - Warm hearth dome & glowing ember bed, slow rising multi-layer embers (`shEmberLayer`), wind-bent rising woodsmoke plume underlit by hearth warmth and starlight, and night-boosted shelter beacon glow (clean electric induction glow only when `vacuumMode > 0.5`).
   - Power-free math (zero `pow()`, zero derivatives), strictly ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP = 0.85`, and exact `0`-byte `reducedMotion` freeze when `animTimeS == 0`.
4. **Auto-Discovered Pass (`packages/render/src/shelter-hearth/pass.ts`):**
   - Coalesces into depth-attached `ctx.sharedColorPass` with `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, and standalone `beginRenderPass` inside nested `try / finally` clearing `#colorAttachment.view` and `#depthAttachment.view` on encode and in `destroy()`.
   - Zero per-frame allocations in `encode()`, `const ring = ctx.ring ?? this.#ring`, and `usingF16` telemetry flag.
5. **Unit & Real Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned pass discovery (`order = 311`), WGSL hygiene (`pow`/derivatives/`smoothstep(lo < hi)`), Option B even `6` & odd `3` exclusion, strict vacuum honesty, frustum culling, `shader-f16` & `f32` compilation, scaled viewport, `reducedMotion` exact `0`-byte freeze across `+60 s`, reversed-Z occlusion, and `isSoftwareWebGpuAdapter`-guarded GPU timestamps.

## Measurements & Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/shelter-hearth`: **5 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/shelter-hearth/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`885 ms`)**
  - `packShelterHearthsInto(48)` (`measureBudget`): **`raw = 0.0043 ms`, `norm = 0.0043 ms` (`factor = 1.00`, real budget `< 0.05 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/shelter-hearth/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`189 ms`, `0` GPU validation errors)**
  - `gpu.shelter-hearth 1080p high (f16=true, sw=false, drawn=12, calls=1)`: **`p50 = 0.3354 ms`, `p95 = 0.3488 ms`**
  - Exact `0`-byte `reducedMotion` pixel freeze across `+60 s`, exact `0` upper-plume pixels in vacuum, exact `0`-draw Option B even `6` & odd `3` exclusion, exact `0`-pixel reversed-Z occlusion.
