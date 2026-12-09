# Session Log — 2026-12-09 — Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift (`?flags=galactic-rift`)

**Agent:** `terrain-fix` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-render-galactic-rift`
**Flag:** `?flags=galactic-rift` (off by default; zero impact on default path)
**Pass order:** `GALACTIC_RIFT_PASS_ORDER = PASS_ORDER.clouds + 72` (`382`, unused)
**Refs:** `#2219` (O'Neill Option B dual-habitat support)

## What Was Built

Added an opt-in, auto-discovered fullscreen HDR nocturnal sky pass (`packages/render/src/galactic-rift/**`) that projects a mottled silvery-indigo and warm-core galactic star-cloud band bisected by an organic dark interstellar dust rift (Great Rift) across deep night and shadow-square eclipse skies on BOTH **open Ringworlds** and **O'Neill Option B glass window strips** (`ends === 'caps'` with `bands >= 2`, normalizing even `6` and odd `3` bands via `windowBandPairCount`).

### Files Created
1. `packages/render/src/galactic-rift/types.ts` — Flag (`galactic-rift`), pass order (`382 = PASS_ORDER.clouds + 72`), uniform layout (`40` floats / `160 B`), `GALACTIC_RIFT_MAX_DAYLIGHT = 0.35`, `GALACTIC_RIFT_ECLIPSE_SUN_VIS = 0.05`, `GALACTIC_RIFT_NIGHT_SUN_ELEV_RAD = -0.02`, and `GALACTIC_RIFT_MAX_HDR = 0.20`.
2. `packages/render/src/galactic-rift/model.ts` — Pure CPU fast-skip classifier (`option-a`, `wrecked`, `daylight`, `zero-viewport`, `invalid-view`, `disabled`), dual-habitat mode dispatch (`open-ring` vs `oneill-option-b`), `galacticRiftWindowMask(sNorm, bandPairs)` (even `6` & odd `3` normalized to `3L+3W`), airless-crisp / dense-attenuated `atmoClarity`, orthonormal tilted galactic plane basis `(galFwd, galRight, galPole)`, exact left-handed Arcward camera basis, and exact `0`-byte `reducedMotion` freeze (`animPhase = 0`).
3. `packages/render/src/galactic-rift/galactic-rift.wgsl` — Fast galactic-latitude (`|galLat| > 0.34`) and habitat sky-mask early-outs (open-ring horizon `ray.z < -0.02` OR analytic `O(1)` Option B cylinder-barrel window mask returning exact `0` on end-caps and land strips) BEFORE reading `depthTex`; strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0`) for exact `0` bleed onto foreground terrain; periodic galactic-longitude fBM star clouds, warm champagne-gold galactic core bulge, meandering dark interstellar dust rift absorption trough, faint rose nebula wisps; `shader-f16` (`gr_f`/`gr_vec3`) + `f32`, zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in every `smoothstep`, `0.20` HDR cap.
4. `packages/render/src/galactic-rift/pass.ts` — Auto-discovered `GalacticRiftPass` (`order = 382`), automatic `shader-f16` + `f32`, `createSharedColorPipelines`/`resolveSharedColorPipeline` + HiFi-TAA dynres-safe `applySharedColorViewport`, `ctx?.ring ?? this.#ring`, stale `#initToken` guard, clean `destroy()`.
5. `packages/render/src/galactic-rift/pass.test.ts` — Node unit & contract tests (discovery at `382`, airless > dense clarity, shadow-square eclipse activation, Option B even `6` & odd `3` band normalization, Option A / daylight / wrecked / disabled skips, window-strip mask, orthonormal galactic basis, `reducedMotion` `0`-byte freeze, WGSL safety + early-out ordering, coalescing + dynres + stale init + destroy, Rule-9 `measureBudget`).
6. `packages/render/src/galactic-rift/pass.browser.test.ts` — Real WebGPU Chromium tests verifying open-ring airless > dense brightness, off-plane exact `0`, Option B Window Strip 0 active & byte-identical (`bands = 6` vs odd `3`), Option B opposite Land Strip 1 exact `0`, Option B End-Cap disc exact `0`, `reducedMotion` `0`-byte freeze across `+600 s`, Option A & daylight `0`-draw skips, reversed-Z opaque terrain (`depth = 0.25`) exact `0` bleed, and `1080p high` warm CPU encode `< 0.05 ms` (`isSoftwareWebGpuAdapter`-guarded).

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/galactic-rift/` — **PASS (`5` files, `0` errors, `0` warnings)**
- **TypeScript:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` rules incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- **Node Vitest (`src/galactic-rift/pass.test.ts`, `src/frame/passes.test.ts`):** **2/2 files, 8/8 PASS**
  - `packGalacticRiftInto`: `0.07038 ms` normalised (vs `0.5 ms` CI `10x` cap)
- **Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/galactic-rift/pass.browser.test.ts`):** **1/1 file, 2/2 PASS (`90 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0100 ms`**, **`p95 = 0.0300 ms`**, **`f16 = true`**, **`software = false`** (strictly `< 0.05 ms` real budget)

## Notes
- Strictly scoped inside `packages/render/src/galactic-rift/**` + this log file. Zero edits to `packages/core`, `sky/`, `zodiacal-band/`, `airglow-limb/`, other render passes, or `pnpm-lock.yaml`.
