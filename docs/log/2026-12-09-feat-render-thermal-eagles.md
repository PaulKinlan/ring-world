# 2026-12-09 — Thermal-Circling Broad-Winged Raptors (`?flags=thermal-eagles`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-thermal-eagles`
- **Pass order:** `389` (`PASS_ORDER.clouds + 79`, strictly after cloud-level spectacles and well before `post` `400`)

## What Was Built
Added an auto-discovered, zero-HUD gliding/flying-altitude wildlife pass behind `?flags=thermal-eagles`, placing majestic broad-winged eagles and ridge condors banking smoothly in wide `35–95 m` helical updraft spirals along sunlit mountain ridges, mesas, tepuis, fjords, and coastal cliffs (`40–280 m` AGL — visible right alongside explorers when flying and gliding):

1. **`packages/render/src/thermal-eagles/placement.ts`**
   - Wrap-safe concentric `110 m` thermal updraft cell grid (`±7` cells = `~760 m` radius, `low: 40` / `high: 96` cap) with warm-frame **`0`-probe cell cache**, zero per-frame heap allocations, and injectable `ThermalEaglesHeightSampler`.
   - Sunlit ridge/mesa/tepui/fjord/cliff thermal predicate (`h >= 18.0 m`, `slope >= 0.22`) forming small kettles of `1–3` raptors spiraling `40–280 m` above terrain with `35–95 m` orbit radii and `24–60 m` helical climb spans (capped cleanly below `0.78 R` on closed O'Neill cylinders).
   - Strict O'Neill Option B glass window-strip exclusion (`windowBandPairCount` + `isOneillWindowStrip`, normalizing even `6` & odd `3` bands, `1.5%` margin checked at cell center, orbit center & `±orbitRadiusM`), and strict `0`-draw / `0`-`writeBuffer` skip reasons: `'inactive'`, `'night'` (`sunElevRad < 0.08`), `'barren-biome'` (`glacial-icecap-v1`, `salt-flats-v1`, or `luminositySun < 0.25`), `'airless'` (`<= 0.02`), `'wrecked'`, `'no-thermals'`, `'zero-viewport'`.

2. **`packages/render/src/thermal-eagles/thermal-eagles.wgsl`**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`tef16`/`tevec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)`.
   - Wide helical banking trajectory with steady inward turn roll + grazing-angle camera pitch (never collapses edge-on when seen side-on during flight) + broad dihedral V wing silhouette featuring 5 algebraic slotted primary feather finger-notches, fanned wedge tail, warm umber/slate plumage with ochre nape & covert bars, and sunlit leading-edge wing rim highlight (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm `<= 0.46` HDR cap, and exact `0`-px `prefers-reduced-motion` freeze (`THERMAL_EAGLES_FROZEN_TIME_S = 24.8`).

3. **`packages/render/src/thermal-eagles/pass.ts`**
   - Coalesced directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, never sampling writable depth) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` guard, and clean `destroy()`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`)**
   - Deterministic Node placement, `35–95 m` orbit radius invariants, warm-frame `0`-probe cache, O'Neill even/odd band `±orbitRadiusM` exclusion, all skip gates, HiFi-TAA `640×360` coalesced viewport, standalone fallback, exact `reducedMotion` freeze, and CPU warm-pack budget.
   - Real WebGPU Chromium verification (`isSoftwareWebGpuAdapter`-guarded): live helical banking motion, exact `0`-px `reducedMotion` freeze across `+20 s`, O'Neill Option B glass window `0`-draw skip, night `0`-draw skip, reversed-Z occlusion `0`-px leak, `f32` + `shader-f16` compilation (`0` GPU validation errors), and `1080p high` GPU timestamp benchmark.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/render/src/thermal-eagles`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/thermal-eagles/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.thermal-eagles warm pack`: **`0.0317 ms` raw (`0.0317 ms` norm, factor=`1.00`)** vs `0.15 ms` budget
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/thermal-eagles/pass.browser.test.ts` (real Apple Metal 3): **PASS (1/1 file, 3/3 tests, `189 ms`, `0` GPU validation errors)**
  - `gpu.thermal-eagles 1080p high (f16=true, sw=false, drawn=96, calls=1)`: **`p50 = 0.0245 ms`, `p95 = 0.0356 ms` (`n=16`)** (over 3× under `<= 0.08 ms` real hardware budget)
