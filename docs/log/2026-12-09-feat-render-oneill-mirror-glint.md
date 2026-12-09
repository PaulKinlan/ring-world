# Session Log — 2026-12-09 — O'Neill Cylinder 45° External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands (`?flags=oneill-mirror-glint`)

**Agent:** `terrain-fix` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-render-oneill-mirror-glint`
**Flag:** `?flags=oneill-mirror-glint` (off by default; zero impact on default path)
**Pass order:** `ONEILL_MIRROR_GLINT_PASS_ORDER = PASS_ORDER.clouds + 61` (`371`, unused)
**Refs:** `#2219` (O'Neill habitat architecture)

## What Was Built

Added an opt-in, auto-discovered fullscreen HDR sky pass (`packages/render/src/oneill-mirror-glint/**`) that renders the signature 45° external solar mirror specular reflection sheen and parallel structural glazing truss-bay mullion & transverse purlin light bands exclusively through O'Neill Cylinder **Option B glass window strips** (`ends: 'caps'` and `bands > 0`).

### Files Created
1. `packages/render/src/oneill-mirror-glint/types.ts` — Flag, pass order (`371`), uniform float/byte layout (`32` floats / `128 B`), `ONEILL_MIRROR_GLINT_MIN_SUN_ELEV_RAD = 0.02`, `ONEILL_MIRROR_GLINT_MAX_HDR = 0.24`, and `OneillMirrorGlintPassStats`.
2. `packages/render/src/oneill-mirror-glint/model.ts` — Pure CPU uniform packing (`packOneillMirrorGlintInto`) and `oneillMirrorWindowMask(sNorm, bandPairs)` reusing `isCappedCylinder` & `windowBandPairCount` from `../sky/oneill.ts` (normalizing both even `bands = 6` and odd `bands = 3` to `3` alternating land + window pairs), strict `0`-draw skips (`open-ring`, `option-a`, `wrecked`, `night`, `zero-viewport`, `invalid-view`, `disabled`), exact left-handed Arcward camera basis, and `0`-byte `reducedMotion` freeze.
3. `packages/render/src/oneill-mirror-glint/oneill-mirror-glint.wgsl` — Analytic `O(1)` cylinder-barrel vs end-cap ray intersection (`mgCylinderHit`), exact `0` on end-caps (`!hit.valid`), exact `0` on land strips (`mgWindowMask`, `ph ∈ (0.515, 0.985)`), strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> `0`), warm 45° external mirror specular reflection sheen (`#fff0d1` / `#ffd89b`) + structural truss-bay mullions & glazing purlins with subtle prism diffraction tint, `shader-f16` (`mg_f`/`mg_vec3`) + `f32` fallback, zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in `smoothstep`, `0.24` HDR cap.
4. `packages/render/src/oneill-mirror-glint/pass.ts` — Auto-discovered `OneillMirrorGlintPass` (`order = 371`), automatic `shader-f16` + `f32` pipeline selection, `createSharedColorPipelines` / `resolveSharedColorPipeline` + dynres-safe `applySharedColorViewport`, `ctx?.ring ?? this.#ring` live-ring binding, stale `#initToken` cancellation, and clean `destroy()`.
5. `packages/render/src/oneill-mirror-glint/pass.test.ts` — Node unit & contract tests covering discovery at `371`, all skip gates, even `6` vs odd `3` normalization, `oneillMirrorWindowMask`, WGSL safety (`pow`, derivatives, `smoothstep` bounds, `f16`/`f32`), coalescing + dynres + stale init + destroy, and Rule-9 `measureBudget`.
6. `packages/render/src/oneill-mirror-glint/pass.browser.test.ts` — Real WebGPU Chromium tests proving inscribed-angle cylinder barrel geometry (Window Strip 0 active warm mirror sheen + mullion bands, odd `bands = 3` 0-byte identical to `bands = 6`, opposite Land Strip 1 exact `0` lit px, End-Cap disc exact `0` lit px), `reducedMotion` exact `0`-byte freeze, `night`/`option-a`/`open-ring` `0`-draw skips, opaque terrain `depth = 0.25` exact `0` bleed, and `1080p high` warm CPU encode `< 0.05 ms` (`isSoftwareWebGpuAdapter`-guarded).

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/oneill-mirror-glint/` — **PASS (`5` files, `0` errors, `0` warnings)**
- **TypeScript:** `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS (`0` errors)**
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS (`16/16` rules incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- **Node Vitest (`src/oneill-mirror-glint/pass.test.ts`, `src/frame/passes.test.ts`):** **2/2 files, 8/8 PASS**
  - `packOneillMirrorGlintInto`: `2,016.9 ns/frame` (`0.00202 ms` vs `0.05 ms` real budget, CI `10x` cap `0.5 ms`)
- **Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/oneill-mirror-glint/pass.browser.test.ts`):** **1/1 file, 2/2 PASS (`157 ms`, `0` GPU validation errors)**
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, **`p95 = 0.0100 ms`**, **`f16 = true`**, **`software = false`** (strictly `< 0.05 ms` budget)
  - Inscribed-angle pixel proofs: Window Strip 0 active warm sheen, odd `bands = 3` byte-identical to `bands = 6`, opposite Land Strip 1 `0` lit px, End-Cap disc `0` lit px, `reducedMotion` `0`-byte freeze, `night` / `option-a` / `open-ring` `0`-draw skips, `depth = 0.25` opaque terrain `0` bleed.

## Notes
- Strictly scoped inside `packages/render/src/oneill-mirror-glint/**` + this log file. Zero edits to `packages/core`, `sky/`, `axial-beams/`, `cylinder-cityglow/`, other render passes, or `pnpm-lock.yaml`.
