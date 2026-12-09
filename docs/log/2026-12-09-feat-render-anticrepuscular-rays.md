# 2026-12-09 — Converging Anti-Crepuscular Twilight Sky Rays (`?flags=anticrepuscular-rays`, `feat-render-anticrepuscular-rays`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-anticrepuscular-rays`

## Summary

Implemented the auto-discovered `AnticrepuscularRaysPass` (`packages/render/src/anticrepuscular-rays/**`, gated behind `?flags=anticrepuscular-rays`) — the twilight counterpart pairing directly with `?flags=twilight-arch` (Belt of Venus):

- **Exact Anti-Solar Perspective Convergence (`model.ts`, `anticrepuscular-rays.wgsl`):**
  - Precomputes an exact orthonormal anti-solar tangent basis `(antiSun, antiRight, antiUp)` on the CPU so fragment evaluation projects every open-sky ray into `fanAngle = atan2(dot(dir, antiUp), dot(dir, antiRight))`, guaranteeing every ray converges cleanly along great circles straight into the anti-solar point above the distant horizon.
  - Multi-harmonic deterministic per-seed cloud-gap spokes (`sin(7*a) + cos(11*a) + sin(17*a)`, strictly integer harmonics so zero wrap seam at `±π`) produce alternating **warm rose-apricot sunlit beams** and **cool slate-violet cloud-shadow lanes**, gently drifting with `animTimeS` and **exact `0`-byte frozen** under `reducedMotion`.
- **Pass Ordering, Fast-Skips & GPU Safety (`pass.ts`):**
  - Auto-discovered at unused `ANTICREPUSCULAR_RAYS_PASS_ORDER = PASS_ORDER.clouds + 49` (`359`, strictly after `DiamondDustPass` `358`, before `PASS_ORDER.post` `400`).
  - Strict `0`-draw fast-skips on closed O'Neill cylinders (`ends === 'caps'`), airless/vacuum (`density <= 0.02`), `wrecked`, deep night (`sunElev < -0.06 rad`), high sun (`sunElev > 0.20 rad`), conservative frustum `away-from-antisolar`, and disabled overrides.
  - Automatic `shader-f16` (`ar_f`/`ar_vec3`) + `f32` fallback, fast horizon & anti-solar hemisphere early-out (`dir.z <= -0.02 || cosAnti <= 0.20`) before reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> exact `0` bleed onto terrain silhouettes), coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, left-handed Arcward camera basis matching `frame/camera.ts`, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.20` additive HDR cap, stale async init cancellation, and clean `destroy()`.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/anticrepuscular-rays/` — 5 files checked, 0 errors, 0 warnings.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 16/16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- **Node unit & contract tests (`vitest --project node src/anticrepuscular-rays/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packAnticrepuscularRaysInto` normalised CPU cost: **`881.9 ns/frame` (`0.00088 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/anticrepuscular-rays/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `178 ms`:
  - Verified alternating warm rose-apricot beams (`warmShaftPx > 800`) and cool slate-violet shadow lanes (`coolLanePx > 800`), distinct per-seed cloud-gap angular harmonics (`maxByteDiff > 15`), exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`deep-night`, `high-sun`, `away-from-antisolar`, `cylinder`, `vacuum`), and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0100 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
