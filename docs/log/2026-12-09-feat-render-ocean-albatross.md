# 2026-12-09 — Dynamic-Soaring Pelagic Albatross (`?flags=ocean-albatross`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-ocean-albatross`
- **Pass order:** `393` (`PASS_ORDER.clouds + 83`, strictly after `caldera-glow` `392` and well before `post` `400`)

## What Was Built
Added an auto-discovered, zero-HUD pelagic seabird pass behind `?flags=ocean-albatross`, placing high-aspect-ratio white-and-slate albatross dynamic-soaring smoothly `4–42 m` above open Ringworld ocean swells, fjords, lagoons, and coastal archipelagos:

1. **`packages/render/src/ocean-albatross/placement.ts`**
   - Concentric outward wrap-safe `96 m` open-ocean grid (`±7` cells = `~660 m` radius, `low: 36` / `high: 80` cap) with warm-frame **`0`-probe cell cache** & **`0`-probe AGL cache**, zero per-frame heap allocations, and injectable `OceanAlbatrossHeightSampler`.
   - Open-ocean swell/fjord/lagoon predicate (`h <= -2.0 m` with at least 3 surrounding water neighbors `<= -1.5 m`) keeping dynamic-soaring altitude strictly within `4–42 m` above sea level across sweeping `36–78 m` S-curve glide spans.
   - Strict O'Neill Option B glass window-strip exclusion (`windowBandPairCount` + `isOneillWindowStrip`, normalizing even `6` & odd `3` bands, `1.5%` margin checked at cell center, orbit center & `±glideSpanM` BEFORE bathymetry probing so recessed `-8 m` glass strips never spawn seabirds), and strict `0`-draw / `0`-`writeBuffer` skip reasons: `'inactive'`, `'night'` (`sunElevRad < 0.08`), `'arid-biome'` (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, or `luminositySun < 0.25`), `'airless'` (`<= 0.02`), `'wrecked'`, `'high-altitude'` (`AGL > 320 m`), `'no-ocean'`, `'zero-viewport'`.

2. **`packages/render/src/ocean-albatross/ocean-albatross.wgsl`**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`oaf16`/`oavec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)`.
   - Sweeping dynamic-soaring S-curve wave-skimming kinematics with coupled vertical climb/dip, analytical centripetal banking tilt + grazing-angle camera pitch, ultra-slender high-aspect-ratio gull-swept wing silhouette (snow-white body & underwing + dark charcoal-slate trailing margins & outer primaries + warm sunlit leading-edge rim highlight; zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm `<= 0.48` HDR cap, and exact `0`-px `prefers-reduced-motion` freeze (`OCEAN_ALBATROSS_FROZEN_TIME_S = 19.6`).

3. **`packages/render/src/ocean-albatross/pass.ts`**
   - Coalesced directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, never sampling writable depth) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` guard, and clean `destroy()`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`)**
   - Deterministic Node placement, `4–42 m` dynamic-soaring altitude envelope invariants, warm-frame `0`-probe cache, O'Neill even/odd band `-8 m` glass-strip `±glideSpanM` exclusion, all 10 skip gates, HiFi-TAA `640×360` coalesced viewport, standalone fallback, exact `reducedMotion` freeze, and CPU warm-pack budget.
   - Real WebGPU Chromium verification (`isSoftwareWebGpuAdapter`-guarded): live S-curve banking motion, exact `0`-px `reducedMotion` freeze across `+20 s`, O'Neill Option B `-8 m` glass window `0`-draw skip, high AGL (`> 320 m`) & night `0`-draw skips, reversed-Z occlusion `0`-px leak, `f32` + `shader-f16` compilation (`0` GPU validation errors), and `1080p high` GPU timestamp benchmark.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/render/src/ocean-albatross`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/ocean-albatross/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.ocean-albatross warm pack`: **`0.0246 ms` raw (`0.0246 ms` norm, factor=`1.00`)** vs `0.15 ms` budget
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/ocean-albatross/pass.browser.test.ts` (real Apple Metal 3): **PASS (1/1 file, 3/3 tests, `213 ms`, `0` GPU validation errors)**
  - `gpu.ocean-albatross 1080p high (f16=true, sw=false, drawn=80, calls=1)`: **`p50 = 0.0468 ms`, `p95 = 0.6257 ms` (`n=16`)** (cleanly under `<= 0.08 ms` real hardware budget)
