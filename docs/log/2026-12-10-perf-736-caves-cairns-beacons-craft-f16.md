# 2026-12-10 — `perf-736-caves-cairns-beacons-craft-f16` (`Refs #736`)

- **Tool / Model:** Antigravity (`render-post`, `gemini-4-neon-high`)
- **Issue:** Refs `#736` (final 5-pass 3D-scene Apple Metal 3 `shader-f16` sweep: `underground-caves`, `signal-cairns`, `landing-beacons`, `craft-ghost`, and `craft-slipstream`)
- **Branch:** `antigravity/perf-736-caves-cairns-beacons-craft-f16` (off `origin/main` `d54b3a0c8`)

## What Changed

1. **`packages/render/src/underground-caves/{pass.ts,underground-caves.wgsl,pass.test.ts}`:**
   - Extended `UC_F32_ALIASES` / `UC_F16_ALIASES` with `uc_v2` and `uc_v4`.
   - Upgraded `ucSafeF16Vec3(v, maxVal)` to ordered hue-preserving scalar cap (`<= 64.0`) and `clampUndergroundCaveHdr` to ordered `[0, 1e20]` + `+Inf -> UC_HDR_CAP` (zero `x == x`).
   - Packed `VOut` (`uv: uc_v2`, `@interpolate(flat) color: uc_v3`, `@interpolate(flat) shape: uc_f`), moved vertex fungal/mineral/ember tint & breathing modulation (`gain <= 16.0`, worst-case `<= 1690 << 65504`) and fragment diamond-facet + polynomial halo falloff/core into `uc_f`/`uc_v2`/`uc_v3` while keeping drift/wrap/culling/billboarding/depth reads in `f32`/`i32`.

2. **`packages/render/src/signal-cairns/{pass.ts,cairns.wgsl,pass.test.ts}`:**
   - Extended `SC_F32_ALIASES` / `SC_F16_ALIASES` with `sc_v2` and `sc_v4`; upgraded `cairnSafeF16Vec3` to ordered hue-preserving `<= 64.0`.
   - Packed `VOut` (`uv: sc_v2`, `@interpolate(flat) metaGlowFade: sc_v4`, `@interpolate(flat) stoneLitFade: sc_v3`), converted `stoneBoxEdge` + all 4-tier cobble/beacon SDF edges, basalt facet shading, bevel catchlight, resonant mineral veins, and lantern inverse-quadratic HDR glow into `sc_f`/`sc_v2`/`sc_v3` while keeping `basePos`, distance fade, center depth-cull, billboard alignment, fragment depth reads, and ordered `clampCairnHdr` in `f32`/`i32`.

3. **`packages/render/src/landing-beacons/{pass.ts,beacons.wgsl,pass.test.ts}`:**
   - Added `lb_vec2`/`lb_vec4` aliases, exported `buildLandingBeaconsShaderWgsl(useF16)`, and added `#initToken`-fenced `f16 -> f32` pipeline compile fallback in `init()`.
   - Packed `BeaconVOut` (`uv: lb_vec2`, `tintHdr: lb_vec3`, `isPillar`/`alphaScale`/`phase: lb_f` with `phase` wrapped into `[0, 2*pi)`), upgraded `clampBeaconHdr` to ordered `[0, 1e20]` + `+Inf -> cap`, and moved pillar chevron + ground ring/cross SDF shading into `lb_f`/`lb_vec2`/`lb_vec3` while keeping world projection, depth reads, and `clampBeaconHdr` in `f32`/`i32`.

4. **`packages/render/src/craft-ghost/{pass.ts,ghost.wgsl,pass.test.ts}`:**
   - Extended `GG_F32_HEADER` / `GG_F16_HEADER` with `gg_vec2` and `gg_vec4`; upgraded `clampGhostHdr` to ordered `[0, 1e20]` + `+Inf -> maxHdr`.
   - Packed `GhostVOut` (`uv: gg_vec2`, flat `kind`/`ageBoost`/`mode`/`distFade: gg_f`) and moved both holographic craft diamond+beacon spire and trail wake chevron shading into `gg_f`/`gg_vec2`/`gg_vec3` while keeping world billboarding, depth reads, and `clampGhostHdr` in `f32`/`i32`.

5. **`packages/render/src/craft-slipstream/{pass.ts,slipstream.wgsl,pass.test.ts}`:**
   - Extended `CS_F32_ALIASES` / `CS_F16_ALIASES` with `cs_vec2` and `cs_vec4`; added hue-preserving `csSafeF16Vec3(rgb, 64.0)`.
   - Packed `VOut` (`uv: cs_vec2`, smoothly interpolated `color: cs_vec3` for axial ribbon gradients, flat `mode: cs_f`), converted `csPalette` + vertex tint modulation + fragment Mach shock ring & wingtip ribbon falloff ALU into `cs_f`/`cs_vec2`/`cs_vec3` while keeping `cylinderCamRelPos`, ribbon geometry, depth reads, and ordered `clampCraftSlipstreamHdr` in `f32`/`i32`.

## Verification

### Off-GPU Checks (draft push / Part-1 audit)
- `./node_modules/.bin/biome check packages/render/src/{underground-caves,signal-cairns,landing-beacons,craft-ghost,craft-slipstream}/`: **25 files, 0 fixes**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `--repeats 10` Node tests (`underground-caves`, `signal-cairns`, `landing-beacons`, `craft-ghost`, `craft-slipstream`): **`5/5` files, `30/30` tests x10 PASS in `361 ms`** (`[render-signal-cairns] encode(80->64): best=0.0098–0.0260 ms`, real budget `0.30 ms`)
- `pnpm check --browser=none`: **PASS in `16 s`** (`17/17` repo checks incl. `wgsl`; `@arcward/render:lint` clean; `@arcward/render:test:node` **`294/294` files / `2,071/2,071` tests**; `@arcward/web:test:node` **`264/264` files / `1,505/1,505` tests**; `@arcward/web:build` PASS); **`0` `#8544` IP hits**

### Real Apple Metal 3 GPU Verification (`[gpu-lock]` pending)
- Pending `[gpu-lock]` turn for real Apple Metal 3 browser tests across all 5 passes + full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
