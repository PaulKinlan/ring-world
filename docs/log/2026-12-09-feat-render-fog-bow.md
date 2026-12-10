# 2026-12-09 — High-Altitude Pearlescent Cloudbow / White Fogbow (`?flags=fog-bow`, `feat-render-fog-bow`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-fog-bow`

## Summary

Implemented the auto-discovered `FogBowPass` (`packages/render/src/fog-bow/**`, gated behind `?flags=fog-bow`) rendering a high-altitude aviation pearlescent-white cloudbow / white fogbow (`34–41°` diffraction arch) projected strictly onto distant misty valleys and cloud decks:

- **Pearlescent `34–41°` Diffraction Optics (`fog-bow.wgsl`):**
  - Broad ghostly pearlescent-white primary fogbow band centered at `37.6°` around the anti-solar point (`-sunDir`), framed by a whisper-warm pale-gold outer diffraction rim (`40.4°`) and a subtle pale-cyan inner supernumerary ring (`33.2°`), gently modulated by seamless integer-harmonic mist veils (`0`-byte frozen under `reducedMotion`).
  - Fast anti-solar cone early-out (`cosAnti < 0.69 || cosAnti > 0.90`) BEFORE reading `depthTex`.
- **Strict Distant Cloud-Deck / Valley Depth Projection:**
  - Emits **exact `0` RGB** on empty open sky (`sceneDepth <= 1e-6`) AND **exact `0` RGB** on near foreground geometry (`distM <= 80 m`, computed from reversed-Z `nearM / (sceneDepth * cosView)`), ramping smoothly across `80..220 m`.
- **Pass Ordering, Fast-Skips & GPU Safety (`model.ts`, `pass.ts`):**
  - Auto-discovered at unused `FOG_BOW_PASS_ORDER = PASS_ORDER.clouds + 47` (`357`, strictly after `StarwellBeamsPass` `356`, before `PASS_ORDER.post` `400`).
  - Strict `0`-draw fast-skips on airless/vacuum (`density <= 0.02`), `wrecked`, night (`sunElev <= 0.02 rad` or `sunVisible <= 0.05`), low-altitude (`view.h < 120 m`), conservative frustum `away-from-antisolar`, and disabled overrides.
  - Automatic `shader-f16` (`fb_f`/`fb_vec3`) + `f32` fallback, coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, left-handed Arcward camera basis matching `frame/camera.ts`, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.24` additive HDR cap, stale async init cancellation, and clean `destroy()`.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/fog-bow/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 16/16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- **Node unit & contract tests (`vitest --project node src/fog-bow/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packFogBowInto` normalised CPU cost: **`1,137.9 ns/frame` (`0.00114 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/fog-bow/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `208 ms`:
  - Verified distant depth (`depth = 0.0004` ~ `625 m`) bright pearlescent-white primary arch (`R,G,B > 45`), warm pale-gold outer rim vs pale-cyan inner supernumerary ring (`outer R/B > inner R/B * 1.18`), exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`low-altitude`, `night`, `away-from-antisolar`, `vacuum`), exact `0` lit px on empty open sky (`sceneDepth == 0`), and exact `0` lit px on near foreground (`depth = 0.5`).
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0100 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
