# Session Log — 2026-12-09 — Summit Lee-Side Orographic Banner Cloud Plumes (`?flags=banner-clouds`)

**Agent:** `terrain-fix` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-render-banner-clouds`
**Flag:** `?flags=banner-clouds` (off by default; zero impact on default path)
**Pass order:** `BANNER_CLOUDS_PASS_ORDER = PASS_ORDER.clouds + 77` (`387`, unused)

## What Was Built

Added an opt-in, auto-discovered instanced volumetric render pass (`packages/render/src/banner-clouds/**`) that streams iconic lee-side orographic snow/cloud **banner plumes** horizontally downwind from prominent high peaks (`h >= 360 m`, prominence `>= 14 m`) across alpine, glacial, caldera, canyon, and Ringworld rim winds.

### Files Created
1. `packages/render/src/banner-clouds/types.ts` — Flag (`banner-clouds`), pass order (`387 = PASS_ORDER.clouds + 77`), instance/uniform layouts (`48 B` / `64 B`), `BANNER_CLOUDS_MAX_INSTANCES = 48` (`low: 24`), `BANNER_CLOUDS_VACUUM_DENSITY = 0.02`, `BANNER_CLOUDS_MIN_WIND_MPS = 2.5`, `BANNER_CLOUDS_MIN_SUMMIT_M = 360`, `BANNER_CLOUDS_MIN_PROMINENCE_M = 14`, and `BANNER_CLOUDS_HDR_CAP = 0.36`.
2. `packages/render/src/banner-clouds/placement.ts` — Concentric outward `128 m` summit probe grid (`±10` shells = `±1,280 m`) with bounded warm-frame `0`-probe per-cell cache (`BannerCloudsCellCache`), zero per-frame heap allocations, 4-point cross peak-snap + prominence filter (rejecting flat plateaus), wrap-safe `shortestDeltaS` across `s = 0 / C`, deterministic high-altitude wind alignment (`resolveBannerWind`), O'Neill Option B glass window-strip exclusion (`isBannerCloudInOneillWindow`, normalizing even `6` & odd `3` bands via `windowBandPairCount`, checking both summit anchor & downwind plume tip with `1.5%` margin), and strict `0`-draw skips (`uninitialized`, `disabled`, `wrecked`, `vacuum <= 0.02`, `calm-wind < 2.5 m/s`, `no-summits`, `zero-viewport`, `invalid-view`).
3. `packages/render/src/banner-clouds/banner-clouds.wgsl` — Single instanced draw (`draw(6, visibleCount)`), exact `cylinderCamRelPos`, hybrid camera-facing horizontal streamline ribbon that never collapses edge-on, lee-wave droop + tapering wispy filament curl, sunlit silver-lining Mie rim & twilight rose-gold tint, premultiplied alpha WCAG-calm `0.36` HDR cap, `shader-f16` (`bcf16`/`bcvec3`/`bcvec4`) + `f32`, zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in every `smoothstep`, exact `0`-px `reducedMotion` freeze.
4. `packages/render/src/banner-clouds/pass.ts` — Auto-discovered `BannerCloudsPass` (`order = 387`), automatic `shader-f16` + `f32`, coalesces into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`) with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), `ctx?.ring ?? this.#ring`, stale `#initToken` guard, clean `destroy()`.
5. `packages/render/src/banner-clouds/pass.test.ts` — Node unit & contract tests (discovery at `387`, prominent summit detection + warm `0`-probe cache hit, flat-plateau rejection, all skip gates, Option B even `6` & odd `3` exclusion + tip crossing check, wrap-safe `s = 0 / C` delta, WGSL safety, coalescing + dynres + stale init + destroy, Rule-9 `measureBudget`).
6. `packages/render/src/banner-clouds/pass.browser.test.ts` — Real WebGPU Chromium tests verifying sunlit lee-side banner plumes, warm `0`-probe cache hit, twilight peach-gold warmth (`R/B` increase), live downwind drift vs exact `0`-byte `reducedMotion` freeze (`+25 s`), calm-wind & vacuum `0`-draw skips, Option B Window Strip peak exclusion (`0` draws), reversed-Z foreground occlusion (`depth = 0.5`, exact `0` leak), and `1080p high` warm CPU encode (`isSoftwareWebGpuAdapter`-guarded).

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/banner-clouds/` — **PASS (`5` files, `0` errors, `0` warnings)**
- **TypeScript:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` rules incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- **Node Vitest (`src/banner-clouds/pass.test.ts`, `src/frame/passes.test.ts`):** **2/2 files, 8/8 PASS**
  - Warm `packBannerCloudsInto`: `0.03671–0.04271 ms` normalised (strictly `< 0.05 ms` real budget, `0.5 ms` CI cap)
- **Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/banner-clouds/pass.browser.test.ts`):** **1/1 file, 2/2 PASS (`60 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0300 ms`**, **`p95 = 0.0600 ms`**, **`f16 = true`**, **`cacheHit = true`**, **`probes = 0`**, **`software = false`** (`5x` under `<= 0.15 ms` real budget)

## Notes
- Strictly scoped inside `packages/render/src/banner-clouds/**` + this log file. Zero edits to `packages/core`, `clouds/`, `lenticular-caps/`, `summit-alpenglow/`, `alpine-spindrift/`, other render passes, or `pnpm-lock.yaml`.
