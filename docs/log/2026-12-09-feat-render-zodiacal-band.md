# 2026-12-09 — Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein (`?flags=zodiacal-band`, `feat-render-zodiacal-band`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-zodiacal-band`

## Summary

Implemented the auto-discovered `ZodiacalBandPass` (`packages/render/src/zodiacal-band/**`, gated behind `?flags=zodiacal-band`) rendering all three interplanetary zodiacal-dust optical phenomena on open Ringworld night skies:

- **Orthonormal Ecliptic Basis (`model.ts`):** Precomputes `(sunDir, eclipticRight, eclipticPole)` on the CPU (tilted by orbital `tiltRad` or a natural `0.42 rad ≈ 24°` slant) alongside the exact left-handed Arcward camera basis matching `frame/camera.ts`.
- **Three Interplanetary Optical Components (`zodiacal-band.wgsl`):**
  1. **Tilted Pearly Zodiacal Light Pyramid:** Warm pearly-ivory cone (`elongDeg ∈ [15°, 85°]`) tapering smoothly from `±24°` near the post-sunset/pre-dawn horizon to `±9°` high along the ecliptic.
  2. **Gossamer Full-Sky Ecliptic Dust Band:** Faint silver-ivory interplanetary dust bridge arcing continuously along `betaDeg ≈ 0°` with seamless integer-harmonic filaments (`0`-byte frozen under `reducedMotion`).
  3. **Gegenschein Counterglow:** Soft pale silver-blue oval backscatter patch centered at the anti-solar point (`elongDeg ≈ 180°`).
- **Open-World Atmosphere Handling, Fast-Skips & GPU Safety (`pass.ts`):**
  - Remains active on both atmospheric AND airless/vacuum open rings (crispest on airless rings, subtly softened by dense atmospheric haze via `atmosClarity ∈ [0.72, 1.0]`), and supports shadow-square eclipse totality.
  - Auto-discovered at unused `ZODIACAL_BAND_PASS_ORDER = PASS_ORDER.clouds + 52` (`362`, strictly after `VolcanicEmbersPass` `361`, before `PASS_ORDER.post` `400`).
  - Strict `0`-draw fast-skips in daylight (`sunElev > 0.04 rad`), closed O'Neill cylinders (`ends === 'caps'`), `wrecked`, zero-viewport, and disabled overrides.
  - Automatic `shader-f16` (`zb_f`/`zb_vec3`) + `f32` fallback, fast horizon early-out (`dir.z <= -0.015`) BEFORE reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> exact `0` bleed onto terrain silhouettes), coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.18` additive HDR cap, stale async init cancellation, and clean `destroy()`.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/zodiacal-band/` — 5 files checked, 0 errors, 0 warnings.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 16/16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- **Node unit & contract tests (`vitest --project node src/zodiacal-band/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packZodiacalBandInto` normalised CPU cost: **`1,022.9 ns/frame` (`0.00102 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/zodiacal-band/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `162 ms`:
  - Verified tilted pearly-ivory zodiacal light cone (`R > B`), anti-solar gegenschein counterglow (`> 1.6×` brighter than off-ecliptic corner, pale silver-blue `B >= R`), airless open ring active & crisper than dense atmosphere, exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`daylight`, `cylinder`), and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0100 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
