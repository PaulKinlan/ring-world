# 2026-12-09 — Daytime Lowland Meadow & Cloud-Forest Fluttering Butterfly Swarms (`?flags=meadow-butterflies`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-meadow-butterflies`
- **Pass order:** `383` (`PASS_ORDER.clouds + 73`, strictly after `galactic-rift` `382` and well before `post` `400`)

## What Was Built
Added an auto-discovered, zero-HUD daytime walking-altitude companion to nocturnal `meadow-fireflies` (`308`) behind `?flags=meadow-butterflies`, celebrating `terraced-garden-v1`, `cloud-forest-v1`, `ring-v1`, `oneill-banded-v1`, and lush meadows:

1. **`packages/render/src/meadow-butterflies/placement.ts`**
   - Wrap-safe `14 m` meadow grid (`±7` cells = `~95 m` radius, `low: 64` / `high: 144` cap) with warm-frame **`0`-probe cell cache** & **`0`-probe AGL cache**, zero per-frame heap allocations, and injectable `MeadowButterfliesHeightSampler`.
   - Gentle sunlit meadow predicate (`h in [4.0 m, 240.0 m]`, `slope <= 0.35`) hovering `0.8–9.0 m` above grass & flowers with 3 vivid species palettes (`0 = saffron-gold`, `1 = azure-morpho`, `2 = monarch-amber`).
   - Strict exclusion of ocean, steep cliffs, snow/ice (`glacial-icecap-v1`), arid/volcanic flats (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`), frigid stars (`luminositySun < 0.25`), night / low sun (`sunElevRad < 0.08`), airless worlds (`density <= 0.02`), wrecked worlds, high altitude (`AGL > 45 m`), and O'Neill Option B glass window strips (`windowBandPairCount` + `isOneillWindowStrip`, even `6` & odd `3` bands, `1.5%` margin checked at cell center, butterfly anchor & wander excursion).
   - Strict `0`-draw / `0`-`writeBuffer` skip reasons: `'inactive'`, `'night'`, `'barren-biome'`, `'airless'`, `'wrecked'`, `'high-altitude'`, `'no-meadow'`, `'zero-viewport'`.

2. **`packages/render/src/meadow-butterflies/meadow-butterflies.wgsl`**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`mbf16`/`mbvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)`.
   - Lazy figure-8 epicycle wander + bobbing lift synchronized to paired-wing flutter oscillation (`wingOpen` foreshortening), pure algebraic 4-lobe forewing + hindwing silhouette with dark outer rim borders & sunlit translucent wing sheen across saffron-gold, azure-morpho, and monarch-amber palettes (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm `<= 0.55` HDR cap, and exact `0`-px `prefers-reduced-motion` freeze (`MEADOW_BUTTERFLIES_FROZEN_TIME_S = 18.2`).

3. **`packages/render/src/meadow-butterflies/pass.ts`**
   - Coalesced directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, never sampling writable depth) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` guard, and clean `destroy()`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`)**
   - Deterministic Node placement, 3-species coverage, warm-frame `0`-probe cache, O'Neill even/odd band exclusion, all barren/night/altitude/ocean/cliff skip gates, HiFi-TAA `640×360` coalesced viewport, standalone fallback, exact `reducedMotion` freeze, and CPU warm-pack budget.
   - Real WebGPU Chromium verification (`isSoftwareWebGpuAdapter`-guarded): live fluttering motion, exact `0`-px `reducedMotion` freeze across `+20 s`, O'Neill Option B glass window `0`-draw skip, high AGL (`> 45 m`) & night `0`-draw skips, reversed-Z occlusion `0`-px leak, `f32` + `shader-f16` compilation (`0` GPU validation errors), and `1080p high` GPU timestamp benchmark.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/render/src/meadow-butterflies`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/meadow-butterflies/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.meadow-butterflies warm pack`: **`0.0541 ms` raw (`0.0541 ms` norm, factor=`1.00`)** vs `0.15 ms` budget
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/meadow-butterflies/pass.browser.test.ts` (real Apple Metal 3): **PASS (1/1 file, 3/3 tests, `213 ms`, `0` GPU validation errors)**
  - `gpu.meadow-butterflies 1080p high (f16=true, sw=false, drawn=144, calls=1)`: **`p50 = 0.0271 ms`, `p95 = 0.0294 ms` (`n=16`)** (nearly 2× under `< 0.05 ms` real hardware budget)
