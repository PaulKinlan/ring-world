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

### Real Apple Metal 3 GPU Verification (`[gpu-lock]` on `082762eaa`, merged `origin/main` `6bb8ef90d`)
- **Targeted Apple Metal 3 WebGPU browser tests (`chromium-isolated`):** **`5/5` files, `9/9` tests PASS in `2.34 s`** (`0` WebGPU/console errors):
  - `src/landing-beacons/pass.browser.test.ts` (`2/2`): **`gpu.landing-beacons 1080p high (f16=true, sw=false, beacons=16): p50 = 0.0270 ms, p95 = 0.0333 ms (n=6)`**; `f32`/`f16` compile + `reducedMotion` 0-byte upload freeze PASS.
  - `src/signal-cairns/pass.browser.test.ts` (`2/2`): **`[render-signal-cairns] frame CPU+submit: best=0.070 ms (0.070 ms norm, f16=true, factor 1.00)`**; reversed-Z occlusion & coalescing PASS.
  - `src/underground-caves/pass.browser.test.ts` (`3/3`): **`[underground-caves] warm frame CPU best=0.040 ms, 0.040 ms after runner factor 1.00 (budget 0.5 ms)`**; subterranean glow & reversed-Z occlusion PASS.
  - `src/craft-ghost/pass.browser.test.ts` (`1/1`): holographic ghost silhouette & wake trail on Metal 3 PASS.
  - `src/craft-slipstream/pass.browser.test.ts` (`1/1`): wingtip slipstream ribbons & Mach shock rings on Metal 3, dormancy/occlusion/coalescing PASS.
- **Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached on `082762eaa`, identical code to final commit):**
  - **`pnpm check passed on 082762eaa in 42 s`**: `17/17` repo checks (`2.9 s`), `7/7` affected tasks (`18.5 s`: `@arcward/render:lint` `1,136` files clean, `@arcward/render:typecheck` clean, `@arcward/render:test:node` **`294/294` files / `2,080/2,080` tests**, `@arcward/web:lint` clean, `@arcward/web:typecheck` clean, `@arcward/web:test:node` **`265/265` files / `1,510/1,510` tests**, `@arcward/web:build` PASS), and uncached `@arcward/render:test:browser` **`177 passed | 1 skipped (178)` files / `528 passed | 1 skipped (529)` tests in `16.87 s`**.
