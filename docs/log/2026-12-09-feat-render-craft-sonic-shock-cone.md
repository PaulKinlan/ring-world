# 2026-12-09 — Procedural 3D Mach Vapor Cone & Afterburner Shock Diamonds (`?flags=craft-sonic-cone`, `Refs #736`)

- **Tool / Model:** Antigravity (`@render-trees`, `auto`)
- **Branch:** `antigravity/feat-render-craft-sonic-shock-cone`
- **Flag / Order:** `?flags=craft-sonic-cone`, `PASS_ORDER.clouds + 37` (`347`)
- **Refs:** `#736`

## What I Did

1. **Procedural 3D Mesh (`packages/render/src/craft-sonic-cone/mesh.ts`):**
   - Pure deterministic indexed triangle-list mesh (`0` `Math.random`, `855` vertices x `32 B` = `27,360 B`, `4,104` `uint16` indices = `8,208 B` / `1,368` triangles, 4-byte aligned, closed seams):
     - **Part 0:** Outer Prandtl-Glauert Mach vapor condensation cone (`36` radial x `8` axial segments) with blunt condensation collar curving into a swept Mach skirt.
     - **Part 1:** Inner high-density condensation core cone (`36` radial x `5` axial segments) nested inside the outer cone for volumetric layering.
     - **Part 2:** 3 cascading biconic afterburner shock-diamond rings (`24` radial segments each) anchored along the exhaust axis.
2. **Physical Mach Math & Zero-Alloc Uniform Packer (`packages/render/src/craft-sonic-cone/model.ts`):**
   - `computeMachSinAlpha`: physical Mach half-angle narrowing `sin(alpha) = clamp(340 / speed, 0.22, 0.82)` monotonically from transonic (`120 m/s`) into hypersonic boost.
   - `packSonicConeUniformsInto`: zero-allocation `112 B` (`7 x vec4f`, 16B-aligned) uniform packer with wrap-safe `deltaPosS` across open ring & O'Neill cylinder seams, atmospheric density condensation scaling (`vacuum` `0`-draw fast-skip below `density <= 0.005`), tier gating (`flycycle` & `ship` only), low-speed skip (`speedMps < 120 && boostIntensity <= 0.01`), and exact `reducedMotion` freeze (`animTime = 0, motionScale = 0`).
3. **WGSL Shader (`packages/render/src/craft-sonic-cone/sonic-cone.wgsl`):**
   - Composed with conditional `shader-f16` (`buildSonicConeShaderWgsl(useF16)` via `scf16`/`scvec*` aliases + `FRAME_UNIFORMS_WGSL` + `CYLINDER_MATH_WGSL`, keeping geometry/projection/`cylinderCamRelPos`/`cylinderRotateNormal` strictly `f32`).
   - Analytic speed-dependent outward cone normal for grazing Fresnel rim glow, subtle Prandtl-Glauert helical vapor swirl (frozen bit-exact when `motionScale == 0`), and WCAG-safe (`0.22 Hz <= 0.25 Hz`) pulsed plasma afterburner shock diamonds with distinct `flycycle` (cyan-gold) and `ship` (blue-white to amber-violet) palettes.
   - `0` `pow()`, `0` `dpdx`/`dpdy`/`fwidth`, `0` barriers, strictly ascending `smoothstep` bounds, guarded roots/divisions, additive premultiplied HDR output matching pipeline blend (`one` / `one`).
4. **Render Pass (`packages/render/src/craft-sonic-cone/pass.ts`):**
   - Auto-discovered via `export const flag = CRAFT_SONIC_CONE_FLAG` and default `RenderPassFactory`.
   - `#initToken` overlap preemption, OOM `catch` buffer cleanup, `device.features?.has('shader-f16')` detection, dirty-checked uniform upload, safe depth coalescing into any `sharedColorPass` with `shared?.hasDepth` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`), standalone `depthReadOnly: true` fallback inside nested `try/finally { rp?.end(); }` view clear, idempotent `destroy()`, and `0` per-frame `encode()` heap allocations.
5. **Unit & Metal 3 Browser Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Node unit suite (`5/5` tests): auto-discovery, WGSL `f32`/`f16` hygiene, mesh determinism & seam closure, Mach angle monotonicity, vacuum/tier/low-speed/seam/reducedMotion parity, `#initToken`/OOM/coalescing/`try-finally`/`destroy` guards, and Rule-9 `measureBudget` CPU cap.
   - Real WebGPU Metal 3 browser suite (`2/2` tests, `0` `isSoftwareWebGpuAdapter` skips): verifies `f32` + `shader-f16` WGSL compilation (`0` errors), low-speed/suit/vacuum `0`-draw skips, active Mach cone + diamond rendering, hypersonic narrowing, `0`-byte `prefers-reduced-motion` freeze, reversed-Z near occlusion, depth-attached `sharedColorPass` coalescing, and `1920x1080` `timestamp-query` GPU timing.

## Measurements

- **CPU (`@arcward/perfkit` `measureBudget`, `packSonicConeUniformsInto` x 64 frames):**
  - `norm = 0.0624 ms` (`raw = 0.0624 ms`, `factor = 1.00`, real budget `<= 0.20 ms`, Rule-9 CI 10x cap `2.0 ms`).
- **Real Metal 3 GPU (`pass.browser.test.ts`, `chromium-isolated`, `1920x1080`, `shader-f16 = true`):**
  - **`p50 = 0.1855 ms`**, **`p95 = 0.6875 ms`** (cap `0.8 ms` hardware / `25.0 ms` software), **`0` WebGPU validation errors**.

## Verification

- `pnpm exec biome check packages/render/src/craft-sonic-cone/` — passed (`5` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — passed.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/craft-sonic-cone/` — passed (`1/1` file, `5/5` tests).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-sonic-cone/pass.browser.test.ts` — passed (`1/1` file, `2/2` Metal 3 tests).
- `node tools/check/src/cli.ts` — passed (all 15 repo checks).
- `pnpm --filter @arcward/web build` — passed (`1,532` modules).

## Left Unfinished

- None (ready for coordinator audit and PR landing).
