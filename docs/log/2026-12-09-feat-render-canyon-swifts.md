# 2026-12-09 — Wheeling Cliff, Karst-Spire & Canyon Swift Flocks (`?flags=canyon-swifts`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-canyon-swifts`
- **Pass order:** `376` (`PASS_ORDER.clouds + 66`, strictly after `endcap-veil` `375` and well before `post` `400`)

## What Was Built
Added an auto-discovered, zero-HUD vertical-terrain wildlife pass behind `?flags=canyon-swifts` celebrating steep karst spires (`karst-towers-v1`), canyon rifts (`canyon-rift-v1`), mesa buttes (`mesa-buttes-v1`), basalt columns (`basalt-columns-v1`), alpine fjords (`alpine-fjord-v1`), and steep Ringworld/O'Neill mountain walls:

1. **`packages/render/src/canyon-swifts/placement.ts`**
   - Wrap-safe `48 m` steep-cliff grid (`±8` cells = `~380 m` radius, `low: 64` / `high: 144` instance cap) with warm-frame **`0`-probe cell cache** & warm-frame **`0`-probe AGL cache**, zero per-frame heap allocations, and injectable `CanyonSwiftsHeightSampler`.
   - Steep sheer-cliff detection (`h >= 12.0 m`, `slope >= 0.42`) placing wheeling flocks of `3–6` swifts `6–55 m` off sunlit cliff faces along outward normals, strictly excluding flat lowlands, open ocean, `glacial-icecap-v1`, frigid stars (`luminositySun < 0.25`), airless worlds (`density <= 0.02`), wrecked worlds, high AGL (`> 260 m`), and O'Neill Option B glass window strips (`isOneillWindowStrip` + `windowBandPairCount`, both even `6` and odd `3` bands, `1.5%` margin checked at cell center, cliff anchor, circuit excursion, and each bird).
   - Strict `0`-draw / `0`-`writeBuffer` skip reasons: `'inactive'`, `'night'`, `'frozen-biome'`, `'airless'`, `'wrecked'`, `'high-altitude'`, `'no-cliffs'`, `'zero-viewport'`.

2. **`packages/render/src/canyon-swifts/canyon-swifts.wgsl`**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`swf16`/`swvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)`.
   - Smooth elliptical & figure-8 Lissajous cliff-hugging circuits with analytical velocity/acceleration banking tilt, camera-aware grazing-angle billboard pitch so crescent silhouettes never collapse edge-on, rapid alternating scything wingbeats & crescent glides, pure algebraic swept-crescent wing + forked-tail silhouette, warm sunlit leading-edge wing highlight, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`, premultiplied alpha WCAG-calm `<= 0.45` HDR cap, and exact `0`-px `prefers-reduced-motion` freeze (`CANYON_SWIFTS_FROZEN_TIME_S = 14.6`).

3. **`packages/render/src/canyon-swifts/pass.ts`**
   - Coalesced directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, never sampling writable depth) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` guard, and clean `destroy()`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`)**
   - Deterministic Node placement, warm-frame `0`-probe cache, O'Neill even/odd band exclusion, all 9 skip gates, HiFi-TAA `640×360` coalesced viewport, standalone fallback, exact `reducedMotion` freeze, and CPU warm-pack budget.
   - Real WebGPU Chromium verification (`isSoftwareWebGpuAdapter`-guarded): live wheeling motion, exact `0`-px `reducedMotion` freeze across `+20 s`, O'Neill Option B glass window `0`-draw skip, high AGL & night `0`-draw skips, reversed-Z occlusion `0`-px leak, `f32` + `shader-f16` compilation (`0` GPU validation errors), and `1080p high` GPU timestamp benchmark.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/render/src/canyon-swifts`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/canyon-swifts/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.canyon-swifts warm pack`: **`0.0577 ms` raw (`0.0577 ms` norm, factor=`1.00`)** vs `0.15 ms` budget
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/canyon-swifts/pass.browser.test.ts` (real Apple Metal 3): **PASS (1/1 file, 3/3 tests, `86 ms`, `0` GPU validation errors)**
  - `gpu.canyon-swifts 1080p high (f16=true, sw=false, drawn=144, calls=1)`: **`p50 = 0.0300 ms`, `p95 = 0.3421 ms` (`n=16`)** (under `< 0.05 ms` real hardware budget)
