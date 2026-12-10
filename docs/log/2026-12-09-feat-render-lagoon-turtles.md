# Session Log: Sunlit Turquoise Reef & Atoll Gliding Sea Turtles (`?flags=lagoon-turtles`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-lagoon-turtles`
- **Scope:** Strictly inside `packages/render/src/lagoon-turtles/**` + this log (zero edits to `packages/core`, `lagoon-manta/`, `reef-jellyfish/`, `reef-shoals/`, `ocean-dolphins/`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, opt-in WebGPU render pass (`?flags=lagoon-turtles`, unused `order = PASS_ORDER.clouds + 16 = 326`) rendering graceful mosaic-carapace sea turtles gliding steadily with calm rhythmic fore-flipper strokes `0.5–4.0 m` beneath sunlit turquoise reefs, coral atolls, archipelago coves, and O'Neill Option B water bays.

### Slot Verification

Verified `PASS_ORDER.clouds + 14` (`324`) was already occupied by `caves-lighting` and `325` by `ecology` / `weather-terminator` on `origin/main`; selected confirmed-unused slot **`326 = PASS_ORDER.clouds + 16`** (strictly before `signal-cairns` `328` and `PASS_ORDER.resolve` `800`).

### Files added

1. `packages/render/src/lagoon-turtles/placement.ts`
   - Concentric outward wrap-safe `36 m` shallow-reef grid (`-12.0 m <= h <= -1.2 m` with `>= 3` orthogonal `8 m` water neighbors `<= -0.8 m`, `252 m` radius, quality caps `low: 32` / `high: 64`).
   - Deterministic 64-bit `mix64` hashed cell seeds, `48 B` (`12 × f32`, `3 × vec4<f32>`) packed instance layout, zero per-frame allocations via reusable `LagoonTurtlesScratch`, warm-frame `0`-probe shallow-reef cell cache AND dedicated `cacheCamGroundKey` AGL cache (ensuring steady high-altitude `AGL > 160 m` frames on a fresh scratch or after a ring change perform exact `0` probes).
   - Subsurface glide elevation strictly `0.5–4.0 m` below sea level (`>= 0.35 m` clear above local seabed), calm WCAG 2.3.1 fore-flipper stroke frequency (`0.24..0.44 Hz`), smooth `5.0–11.0 m` figure-8 / elliptical cruise orbits.
   - Strict pre-probe O'Neill Option B glass window-strip exclusion (`isLagoonTurtlesInOneillWindow`, normalizing even `6` & odd `3` bands via `windowBandPairCount` + `isOneillWindowStrip`, `1.5%` + `±(swimSpanM + shellLenM)` margin checked strictly before bathymetry probing so recessed `-8 m` glass strips never spawn turtles).
   - Strict `0`-draw / `0`-`writeBuffer` skip reasons: `inactive`, `excluded-biome` (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, `glacial-icecap-v1`, `badlands-hoodoos-v1`), `wrecked`, `night` (`sunElevRad < 0.08` or `sunVisible <= 0.02`, evaluated before bathymetry probing), `high-altitude` (`AGL > 160 m`), `no-shallows`, `zero-viewport`.
2. `packages/render/src/lagoon-turtles/lagoon-turtles.wgsl`
   - Single instanced draw (`draw(6, visibleCount)`), dual `shader-f16` (`ltf16` / `ltvec2` / `ltvec4`) + `f32` fallback, exact curved-ring `cylinderCamRelPos`.
   - Orthonormal grazing-angle dorsal quad tilt (`quadNormal = normalize(mix(upWorld, camBias, tiltBlend))` with zenith `dot(rawRight, rawRight) >= 1e-6` NaN guard) keeping silhouettes crisp from low shorelines to straight-down zenith cameras.
   - Procedural sea-turtle silhouette: heart-tapered oval domed mosaic-scute amber-olive carapace with vertebral keel & marginal rim, synchronized sweeping paddle fore-flippers, trailing hind steering flippers, oval head & neck, sunlit turquoise underwater caustic shimmer, and **hue-preserving WCAG-calm HDR cap (`<= 0.44`)**.
   - Premultiplied alpha composite, zero exponential `pow()` calls / zero screen-space derivatives, strictly ordered `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze (`LAGOON_TURTLES_FROZEN_TIME_S = 22.8 s`).
3. `packages/render/src/lagoon-turtles/pass.ts`
   - Coalesces into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback inside `try/finally`, stale `#initToken` async cancellation guard, and clean `destroy()`.
4. `packages/render/src/lagoon-turtles/pass.test.ts` & `packages/render/src/lagoon-turtles/pass.browser.test.ts`
   - Unit tests covering auto-discovery at `order = 326`, dual `f32`/`shader-f16` WGSL hygiene, determinism, wrap safety, O'Neill Option B even `6` & odd `3` `-8 m` glass exclusion, dedicated `cacheCamGroundKey` high-altitude `0`-probe caching, all skip reasons, `reducedMotion` freeze, coalescing & standalone fallback, stale `#initToken`, `destroy()`, and warm CPU pack budget.
   - Real WebGPU Chromium browser tests (`isSoftwareWebGpuAdapter`-guarded) verifying disabled `0` draws, coalesced `1`-draw sunlit amber-olive turtles over turquoise lagoon backdrop, live gliding/flipper motion, exact `0`-px `reducedMotion` freeze across `+20 s`, `0`-draw/`0`-px night skip, Option B `-8 m` glass exclusion, `AGL > 160 m` skip, reversed-Z occlusion with `0` leak, dual `f32`/`shader-f16` compilation with `0` GPU validation errors, and `1080p high` hardware GPU budget.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `./node_modules/.bin/biome check packages/render/src/lagoon-turtles`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/lagoon-turtles/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.lagoon-turtles warm pack`: **`0.0720 ms`** raw / **`0.0720 ms`** normalized (`< 0.15 ms` target, `2.1×` under budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/lagoon-turtles/pass.browser.test.ts`: **PASS (1/1 file, 3/3 tests, `131 ms`, `0` GPU validation errors)**
  - Hardware GPU: Apple Metal 3 (`f16=true`, `sw=false`, `1080p high`, `drawn=64`, `calls=1`): **`p50 = 0.0612 ms`**, **`p95 = 0.1076 ms`** (`n = 16`, strictly under `<= 0.08 ms` median target)
