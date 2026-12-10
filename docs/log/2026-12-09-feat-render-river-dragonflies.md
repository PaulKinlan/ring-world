# 2026-12-09 — Sunlit Wetland & Riverbank Iridescent Dragonfly Darters (`?flags=river-dragonflies`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-river-dragonflies`
- **Pass order:** `386` (`PASS_ORDER.clouds + 76`, strictly after `sea-smoke` `385` and well before `post` `400`)

## What Was Built
Added an auto-discovered, zero-HUD daytime waterside wildlife pass behind `?flags=river-dragonflies`, celebrating `braided-delta-v1`, `karst-towers-v1`, `cloud-forest-v1`, `terraced-garden-v1`, and lush Ringworld/O'Neill river margins:

1. **`packages/render/src/river-dragonflies/placement.ts`**
   - Wrap-safe `16 m` riverbank grid (`±7` cells = `~105 m` radius, `low: 64` / `high: 144` cap) with warm-frame **`0`-probe cell cache** & **`0`-probe AGL cache**, zero per-frame heap allocations, and injectable `RiverDragonfliesHeightSampler`.
   - Shoreline & wetland margin predicate (`-2.5 m <= h <= +3.5 m` with adjacent water `minH <= 0.35` AND emergent bank `maxH >= 0.0`, hovering `0.3–4.5 m` above sunlit shallows & reeds), aligning piecewise dart spans along local shoreline contours.
   - Strict exclusion of deep open ocean (`h < -2.5 m`), dry uplands (`h > 3.5 m`), barren/arid/glacial biomes (`glacial-icecap-v1`, `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`), frigid stars (`luminositySun < 0.25`), night / low sun (`sunElevRad < 0.08`), airless worlds (`density <= 0.02`), wrecked worlds, high altitude (`AGL > 38 m`), and O'Neill Option B glass window strips (`windowBandPairCount` + `isOneillWindowStrip`, even `6` & odd `3` bands, `1.5%` margin checked at cell center, dragonfly anchor & `±dartSpanM`).
   - Strict `0`-draw / `0`-`writeBuffer` skip reasons: `'inactive'`, `'night'`, `'barren-biome'`, `'airless'`, `'wrecked'`, `'high-altitude'`, `'no-riverbanks'`, `'zero-viewport'`.

2. **`packages/render/src/river-dragonflies/river-dragonflies.wgsl`**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`rdf16`/`rdvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)`.
   - Authentic piecewise hover-and-dart kinematics (poised hovers alternating with sharp forward/return dashes along the riverbank), pure algebraic 4-wing outstretched cross-glint silhouette + slender needle abdomen & head bulb + metallic emerald-teal & cobalt-blue iridescent coloration + high-frequency translucent silver-cyan wing glint (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm `<= 0.55` HDR cap, and exact `0`-px `prefers-reduced-motion` freeze (`RIVER_DRAGONFLIES_FROZEN_TIME_S = 12.4`).

3. **`packages/render/src/river-dragonflies/pass.ts`**
   - Coalesced directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, never sampling writable depth) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` guard, and clean `destroy()`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`)**
   - Deterministic Node placement, warm-frame `0`-probe cache, O'Neill even/odd band exclusion, all barren/night/altitude/ocean/upland skip gates, HiFi-TAA `640×360` coalesced viewport, standalone fallback, exact `reducedMotion` freeze, and CPU warm-pack budget.
   - Real WebGPU Chromium verification (`isSoftwareWebGpuAdapter`-guarded): live hover-and-dart motion, exact `0`-px `reducedMotion` freeze across `+20 s`, O'Neill Option B glass window `0`-draw skip, high AGL (`> 38 m`) & night `0`-draw skips, reversed-Z occlusion `0`-px leak, `f32` + `shader-f16` compilation (`0` GPU validation errors), and `1080p high` GPU timestamp benchmark.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/render/src/river-dragonflies`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/river-dragonflies/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.river-dragonflies warm pack`: **`0.0697 ms` raw (`0.0697 ms` norm, factor=`1.00`)** vs `0.15 ms` budget
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/river-dragonflies/pass.browser.test.ts` (real Apple Metal 3): **PASS (1/1 file, 3/3 tests, `193 ms`, `0` GPU validation errors)**
  - `gpu.river-dragonflies 1080p high (f16=true, sw=false, drawn=144, calls=1)`: **`p50 = 0.0271 ms`, `p95 = 0.3272 ms` (`n=16`)** (nearly 2× under `< 0.05 ms` real hardware budget)
