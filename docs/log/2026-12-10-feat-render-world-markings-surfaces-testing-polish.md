# 2026-12-10 — Cohesive Core Render Polish: `world-markings/` + `surfaces/` + `testing/`

- **Agent / tool:** Antigravity (`bank-lip`, previous model)
- **Branch:** `antigravity/feat-render-world-markings-polish`
- **Scope:** `packages/render/src/world-markings/{decal.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/surfaces/{pass.ts,pass.test.ts}`, `packages/render/src/testing/{software-adapter.ts,software-adapter.test.ts}`

## What changed

1. **`packages/render/src/world-markings/{decal.wgsl,pass.ts,pass.test.ts}`:**
   - **Metal-3 fast-math ordered WGSL guards (`decal.wgsl`):** upgraded `depth` (`!(depth > 0.0) || !(depth <= 1.0)`), depth-gradient normal `lenSq` (`(1e-12, 1e30]`), and OBB bounds (`!(abs(lx) <= 1.0) || ...`) so `NaN`/`+Inf` cleanly skips; clamped `frame.sunColor.rgb`, `d.albedoRough.rgb`, and `d.emissiveShelter.rgb` before `wmvec3` (`f16`) casts; upgraded final HDR clamp to ordered range `[0.0, 1e20]` + `> 1e20 -> 3.0` + hue-preserving `3.0 / max(peak, 1e-6)` (zero self-equality checks).
   - **Headless WebGPU bitflags & `shader-f16 -> f32` fallback (`pass.ts`):** replaced all 11 bare `GPUShaderStage`, `GPUBufferUsage`, and `GPUTextureUsage` globals with call-time spec numeric bitflag fallbacks; added `#initToken`-guarded `shader-f16 -> f32` default pipeline compile fallback (`usingF16 = false`).
   - **Overflow-safe ring wrapping & steady-state upload dedup (`pass.ts`):** exported `wrapWorldMarkingAbsS` and `safeWorldMarkingDeltaS` (`TILE_BASE_M` modular wrap, finite at `ts0 = 5 * 2 ** 1018`) wired into `isWorldMarkingInOneillWindow` and `packVisibleMarkingsInto`; added zero-alloc bit-exact `Uint32Array` `#decalBuffer` deduplication exposing `lastUploadedBytes` (`112 -> 0` steady state, reset in `init()`/`destroy()`/`encode()`).
2. **`packages/render/src/surfaces/{pass.ts,pass.test.ts}`:**
   - Guarded `!Array.isArray(passes)` in `findTerrainSurfaceTarget` and isolated throwing `target.setSurfacesEnabled(true)` in `encode()`.
3. **`packages/render/src/testing/{software-adapter.ts,software-adapter.test.ts}`:**
   - Rejected array inputs and isolated throwing WebIDL/object getters in `isSoftwareWebGpuAdapterInfo`, `isSoftwareWebGpuAdapter`, and `tierForAdapter`, plus guarded nullish/array `opts`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/world-markings/ packages/render/src/surfaces/ packages/render/src/testing/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/world-markings/ src/surfaces/ src/testing/ src/frame/passes.test.ts`): **6/6 files, 24/24 PASS (`952 ms`, stamp atlas `0.84 ms` vs `4 ms` budget)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/world-markings/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`1.84 s`, `f16=true`, `1280x720 hifi 64 decals p50=0.122 ms`, `1920x1080 hifi 64 decals p50=0.188 ms p95=0.198 ms`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.18 s`)**
