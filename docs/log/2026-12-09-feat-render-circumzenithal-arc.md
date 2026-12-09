# 2026-12-09 — High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc (`?flags=circumzenithal-arc`, `feat-render-circumzenithal-arc`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-circumzenithal-arc`

## Summary

Implemented the auto-discovered `CircumzenithalArcPass` (`packages/render/src/circumzenithal-arc/**`, gated behind `?flags=circumzenithal-arc`) rendering the iconic upside-down prismatic overhead "sky smile" caused by 90° plate hexagonal ice-crystal refraction:

- **Exact Snell's-Law Brewster Refraction Window (`model.ts`, `circumzenithal-arc.wgsl`):**
  - Precomputes exact Snell's-law center elevation `sin(elev) = sqrt(n^2 - cos^2(sunElev))` (`n = 1.312` mid-green) across `sunElevRad ∈ [0.08, 0.56]` (`~4.6°..32.1°`, peaking near `~22°`, physically vanishing above `~32.2°` due to total internal reflection).
  - Pure 4-band inverted spectral dispersion encircling the zenith on the solar side (`±52°` azimuth): outer/sunward lower edge = **pure vivid red** -> **gold** -> **emerald-green** -> **crisp blue-violet** toward zenith, softly modulated by subtle cirrus ice-veil shimmer (**exact `0`-byte frozen** under `reducedMotion`).
- **Pass Ordering, Fast-Skips & GPU Safety (`pass.ts`):**
  - Auto-discovered at unused `CIRCUMZENITHAL_ARC_PASS_ORDER = PASS_ORDER.clouds + 54` (`364`, strictly after `CloudLightningPass` `363`, before `PASS_ORDER.post` `400`).
  - Strict `0`-draw fast-skips outside `sunElevRad ∈ [0.08, 0.56]`, closed O'Neill cylinders (`ends === 'caps'`), airless/vacuum (`density <= 0.02`), `wrecked`, conservative frustum `away-from-zenith` (`pitch + halfDiagFov < 0.82`), zero-viewport, and disabled overrides.
  - Automatic `shader-f16` (`cza_f`/`cza_vec3`) + `f32` fallback, fast upper-vault (`dir.z < 0.76`) & solar-side (`fwdDot <= 0`) early-out BEFORE reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> exact `0` bleed onto terrain silhouettes), coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, left-handed Arcward camera basis matching `frame/camera.ts`, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.28` additive HDR cap, stale async init cancellation, and clean `destroy()`.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/circumzenithal-arc/` — 5 files checked, 0 errors, 0 warnings.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 16/16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- **Node unit & contract tests (`vitest --project node src/circumzenithal-arc/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packCircumzenithalArcInto` normalised CPU cost: **`936.2 ns/frame` (`0.00094 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/circumzenithal-arc/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `141 ms`:
  - Verified exact inverted prismatic dispersion (zenithward upper rows `B > R * 1.4`, mid rows `G > R & G > B`, sunward lower rows `R > B * 1.8`), exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`low-sun`, `high-sun`, `away-from-zenith`, `cylinder`, `vacuum`), and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0100 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
