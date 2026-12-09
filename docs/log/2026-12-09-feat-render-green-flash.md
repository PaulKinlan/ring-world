# Session Log — 2026-12-09 — Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash (`?flags=green-flash`)

**Agent:** `terrain-fix` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-render-green-flash`
**Flag:** `?flags=green-flash` (off by default; zero impact on default path)
**Pass order:** `GREEN_FLASH_PASS_ORDER = PASS_ORDER.clouds + 69` (`379`, unused)

## What Was Built

Added an opt-in, auto-discovered fullscreen HDR sky pass (`packages/render/src/green-flash/**`) that renders the real atmospheric refractive-dispersion emerald-jade & cyan-gold Green Flash right as the rising or setting star kisses the Ringworld horizon (`sunElevRad ∈ [-0.018, +0.028]`, `sunVisible > 0.05`).

### Files Created
1. `packages/render/src/green-flash/types.ts` — Flag (`green-flash`), pass order (`379 = PASS_ORDER.clouds + 69`), uniform layout (`24` floats / `96 B`), `GREEN_FLASH_VACUUM_DENSITY = 0.02`, `GREEN_FLASH_MIN_SUN_ELEV_RAD = -0.018`, `GREEN_FLASH_MAX_SUN_ELEV_RAD = 0.028`, `GREEN_FLASH_MIN_SUN_VISIBLE = 0.05`, and `GREEN_FLASH_MAX_HDR = 0.42`.
2. `packages/render/src/green-flash/model.ts` — Pure CPU fast-skip classifier (`cylinder`, `wrecked`, `vacuum <= 0.02`, `out-of-window`, `away-from-sun`, `zero-viewport`, `invalid-view`, `disabled`), conservative horizon-sun frustum check (`isGreenFlashInFrustum`), exact left-handed Arcward camera basis, smooth grazing-window envelope peaking near `+0.004 rad`, and exact `0`-byte `reducedMotion` freeze (`animPhase = 0`).
3. `packages/render/src/green-flash/green-flash.wgsl` — Fast horizon (`|ray.z| > 0.09`) and solar-azimuth (`azDot < 0.965`, `~15.2°`) early-outs BEFORE reading `depthTex`; strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0`) for exact `0` bleed onto foreground terrain; three vertically stratified atmospheric refraction bands (emerald-jade core flash at the upper solar limb, upper turquoise-cyan refractive fringe, lower warm amber-gold horizon kiss) with subtle mirage shimmer (frozen under `reducedMotion`); `shader-f16` (`gf_f`/`gf_vec3`) + `f32`, zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in every `smoothstep`, `0.42` HDR cap.
4. `packages/render/src/green-flash/pass.ts` — Auto-discovered `GreenFlashPass` (`order = 379`), automatic `shader-f16` + `f32`, `createSharedColorPipelines`/`resolveSharedColorPipeline` + HiFi-TAA dynres-safe `applySharedColorViewport`, `ctx?.ring ?? this.#ring`, stale `#initToken` guard, clean `destroy()`.
5. `packages/render/src/green-flash/pass.test.ts` — Node unit & contract tests (discovery at `379`, all skip gates, conservative frustum check, `reducedMotion` `0`-byte freeze, WGSL safety + early-out ordering, coalescing + dynres + stale init + destroy, Rule-9 `measureBudget`).
6. `packages/render/src/green-flash/pass.browser.test.ts` — Real WebGPU Chromium tests verifying emerald-jade core (`G > R * 1.4` & `G > B`) strictly at the solar horizon with exact `0` in upper zenith sky, `reducedMotion` `0`-byte freeze across `+300 s`, out-of-window / away-from-sun / cylinder / vacuum `0`-draw skips, reversed-Z opaque terrain (`depth = 0.25`) exact `0` bleed, and `1080p high` warm CPU encode `< 0.05 ms` (`isSoftwareWebGpuAdapter`-guarded).

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/green-flash/` — **PASS (`5` files, `0` errors, `0` warnings)**
- **TypeScript:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` rules incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- **Node Vitest (`src/green-flash/pass.test.ts`, `src/frame/passes.test.ts`):** **2/2 files, 8/8 PASS**
  - `packGreenFlashInto`: `0.04608 ms` normalised (vs `0.05 ms` real budget, `0.5 ms` CI `10x` cap)
- **Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/green-flash/pass.browser.test.ts`):** **1/1 file, 2/2 PASS (`165 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0100 ms`**, **`p95 = 0.0400 ms`**, **`f16 = true`**, **`software = false`** (strictly `< 0.05 ms` real budget)

## Notes
- Strictly scoped inside `packages/render/src/green-flash/**` + this log file. Zero edits to `packages/core`, `sky/`, `sun-pillars/`, `twilight-arch/`, other render passes, or `pnpm-lock.yaml`.
